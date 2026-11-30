import {
  createOperationProcessor,
  executeDockerInventory,
  executeBuildOperation,
  runWebSocketLoop,
} from '../../../tools/workstation-agent.mjs';
import {
  normalizeAgentClientType,
  BUILD_CONTEXT_MAX_BYTES,
  BUILD_LOG_MAX_BYTES,
} from '../../../tools/agent-protocol.mjs';
import { tmpdir } from 'node:os';
import {
  mkdirSync,
  writeFileSync,
  symlinkSync,
  rmSync,
  truncateSync,
  realpathSync,
} from 'node:fs';
import { resolve } from 'node:path';

function operation(overrides: Record<string, unknown> = {}) {
  return {
    type: 'operation_assigned',
    operationId: 'operation-1',
    commandId: 'command-1',
    operationType: 'image.push',
    requestHash: 'hash-1',
    request: { sourceImage: 'app:v1', targetImage: 'harbor/app:v1' },
    maxAttempts: 1,
    ...overrides,
  };
}

describe('workstation Agent v1', () => {
  it('acknowledges, reports progress and deduplicates identical assignments', async () => {
    const execute = jest.fn().mockResolvedValue({ logs: ['pushed'] });
    const sent: Array<Record<string, unknown>> = [];
    const processor = createOperationProcessor({ execute, send: (message) => sent.push(message) });

    await processor.handle(operation());
    expect(sent.map((message) => message.type)).toEqual([
      'operation_ack', 'operation_progress', 'operation_result',
    ]);
    await processor.handle(operation());

    expect(execute).toHaveBeenCalledTimes(1);
    expect(sent[3]?.type).toBe('operation_result');
    expect(sent[0].accepted).toBe(true);
    expect(sent[2].ok).toBe(true);
  });

  it('rejects a different operation while one is running', async () => {
    let finish: ((value: { logs: string[] }) => void) | undefined;
    const execute = jest.fn(() => new Promise<{ logs: string[] }>((resolve) => { finish = resolve; }));
    const sent: Array<Record<string, unknown>> = [];
    const processor = createOperationProcessor({ execute, send: (message) => sent.push(message) });

    const first = processor.handle(operation());
    await processor.handle(operation({ operationId: 'operation-2', commandId: 'command-2' }));
    expect(sent.find((message) => message.operationId === 'operation-2')).toMatchObject({
      type: 'operation_ack', accepted: false,
    });
    finish?.({ logs: ['done'] });
    await first;
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('caches a finished result when disconnected and resends without executing again', async () => {
    const execute = jest.fn().mockResolvedValue({ logs: ['cached'] });
    const sent: Array<Record<string, unknown>> = [];
    let connected = false;
    const processor = createOperationProcessor({
      execute,
      send: (message) => {
        if (!connected && message.type === 'operation_result') throw new Error('disconnected');
        sent.push(message);
      },
    });

    await processor.handle(operation());
    connected = true;
    await processor.handle(operation());

    expect(execute).toHaveBeenCalledTimes(1);
    expect(sent.filter((message) => message.type === 'operation_result')).toHaveLength(1);
  });

  it('returns Docker inventory metadata without environment values', async () => {
    const runCommand = jest.fn(async (command: string, args: string[]) => {
      if (args[0] === 'ps') return '{"Id":"container-1","Names":"demo"}\n';
      if (args[0] === 'inspect') return JSON.stringify([{
        Id: 'container-1',
        Name: '/demo',
        Config: {
          Image: 'mysql:8.4',
          Env: ['MYSQL_PASSWORD=super-secret', 'NORMAL=value'],
          Labels: { 'com.docker.compose.project': 'demo' },
        },
        State: { Status: 'running' },
        Mounts: [{ Type: 'volume', Name: 'db-data', Destination: '/var/lib/mysql' }],
      }]);
      if (args[0] === 'compose' && args[1] === 'ls') {
        return JSON.stringify([{ Name: 'demo', ConfigFiles: '/tmp/docker-compose.yml' }]);
      }
      if (args[0] === 'compose' && args[1] === '-f') {
        return JSON.stringify({ services: { db: {
          image: 'mysql:8.4',
          environment: { MYSQL_PASSWORD: 'super-secret', NORMAL: 'value' },
        } } });
      }
      throw new Error(`${command} ${args.join(' ')} not expected`);
    });

    const inventory = await executeDockerInventory(runCommand);
    const serialized = JSON.stringify(inventory);
    expect(serialized).not.toContain('super-secret');
    expect(serialized).not.toContain('NORMAL=value');
    expect(inventory.containers[0].envKeys).toEqual(['MYSQL_PASSWORD', 'NORMAL']);
    expect(inventory.composeProjects[0].config.services.db.environment).toEqual(['MYSQL_PASSWORD', 'NORMAL']);
  });

  it('filters inventory to the requested Compose project or container', async () => {
    const runCommand = jest.fn(async (command: string, args: string[]) => {
      if (args[0] === 'ps') return '{"Id":"container-1","Names":"demo"}\n{"Id":"container-2","Names":"other"}\n';
      if (args[0] === 'inspect' && args[1] === 'container-1') return JSON.stringify([{ Id: 'container-1', Name: '/demo', Config: { Image: 'nginx', Env: [], Labels: { 'com.docker.compose.project': 'demo' } }, State: {}, Mounts: [] }]);
      if (args[0] === 'inspect' && args[1] === 'container-2') return JSON.stringify([{ Id: 'container-2', Name: '/other', Config: { Image: 'mysql', Env: [], Labels: { 'com.docker.compose.project': 'other' } }, State: {}, Mounts: [] }]);
      if (args[0] === 'compose' && args[1] === 'ls') return JSON.stringify([{ Name: 'demo', ConfigFiles: '/tmp/demo.yml' }, { Name: 'other', ConfigFiles: '/tmp/other.yml' }]);
      if (args[0] === 'compose' && args[1] === '-f') return JSON.stringify({ services: { demo: { image: 'nginx', environment: {} } } });
      throw new Error('unexpected command');
    });

    const inventory = await executeDockerInventory(runCommand, 'demo');
    expect(inventory.containers.map((container) => container.name)).toEqual(['demo']);
    expect(inventory.composeProjects.map((project) => project.name)).toEqual(['demo']);
  });

  it('supports codex, zcode and kimi-code identifiers', () => {
    expect(['codex', 'zcode', 'kimi', 'custom'].map(normalizeAgentClientType)).toEqual([
      'codex', 'zcode', 'kimi-code', 'generic',
    ]);
  });

  it('exits the WebSocket loop after the bounded auto fallback failure window', async () => {
    class FailingWebSocket {
      private listeners = new Map<string, () => void>();
      addEventListener(type: string, listener: () => void) {
        this.listeners.set(type, listener);
        if (type === 'error') queueMicrotask(listener);
      }
      removeEventListener(type: string) { this.listeners.delete(type); }
      close() {}
    }
    const sleep = jest.fn().mockResolvedValue(undefined);

    await runWebSocketLoop({
      wsEndpoint: 'ws://127.0.0.1:1',
      environmentId: 'env-offline',
      token: 'test-token',
      intervalMs: 1000,
      stoppedRef: { value: false },
      agentType: 'codex',
      maxFailures: 2,
      sleepFn: sleep,
      WebSocketImpl: FailingWebSocket,
    });

    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('builds a controlled image and returns context metadata', async () => {
    const workspaceRoot = resolve(tmpdir(), `agent-build-${Date.now()}`);
    mkdirSync(workspaceRoot, { recursive: true });
    const dockerfilePath = resolve(workspaceRoot, 'Dockerfile');
    writeFileSync(dockerfilePath, 'FROM alpine:3.20\n');
    writeFileSync(resolve(workspaceRoot, 'app.txt'), 'hello');
    const resolvedRoot = realpathSync(workspaceRoot);
    const resolvedDockerfile = realpathSync(dockerfilePath);

    try {
      let capturedArgs: string[] = [];
      const runCommand = jest.fn(async (_command: string, args: string[]) => {
        capturedArgs = args;
        return 'Successfully built app:v2';
      });

      const result = await executeBuildOperation({
        request: {
          workspaceRoot,
          dockerfile: 'Dockerfile',
          tag: 'app:v2',
          sourceRevision: 'abc123',
        },
      }, runCommand);

      expect(capturedArgs[0]).toBe('build');
      expect(capturedArgs).toContain('--file');
      expect(capturedArgs).toContain('--tag');
      expect(capturedArgs).toContain('app:v2');
      expect(capturedArgs).toContain(resolvedDockerfile);
      expect(capturedArgs).toContain(resolvedRoot);
      expect(capturedArgs).not.toContain('--target');
      expect(result.sourceImage).toBe('app:v2');
      expect(result.sourceRevision).toBe('abc123');
      expect(result.contextDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(result.dockerfile).toBe(resolvedDockerfile);
      expect(result.builtAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(result.logs).toContain('Successfully built app:v2');
      expect(runCommand).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('rejects dockerfile escapes symlinks and nonregistered roots', async () => {
    const workspaceRoot = resolve(tmpdir(), `agent-build-escape-${Date.now()}`);
    const outsideRoot = resolve(tmpdir(), `agent-build-outside-${Date.now()}`);
    mkdirSync(workspaceRoot, { recursive: true });
    mkdirSync(outsideRoot, { recursive: true });
    writeFileSync(resolve(outsideRoot, 'outside.txt'), 'FROM node\n');
    symlinkSync(resolve(outsideRoot, 'outside.txt'), resolve(workspaceRoot, 'escape-link'));

    try {
      await expect(executeBuildOperation({
        request: { workspaceRoot, dockerfile: '/etc/passwd', tag: 'x' },
      }, jest.fn())).rejects.toThrow('dockerfile');

      await expect(executeBuildOperation({
        request: { workspaceRoot, dockerfile: '../outside.txt', tag: 'x' },
      }, jest.fn())).rejects.toThrow();

      await expect(executeBuildOperation({
        request: { workspaceRoot, dockerfile: 'escape-link', tag: 'x' },
      }, jest.fn())).rejects.toThrow();
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
      rmSync(outsideRoot, { recursive: true, force: true });
    }
  });

  it('rejects oversized build contexts and redacts build logs', async () => {
    const workspaceRoot = resolve(tmpdir(), `agent-build-size-${Date.now()}`);
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(resolve(workspaceRoot, 'Dockerfile'), 'FROM alpine:3.20\n');
    const bigFile = resolve(workspaceRoot, 'big.bin');
    writeFileSync(bigFile, '');
    truncateSync(bigFile, BUILD_CONTEXT_MAX_BYTES + 1);

    try {
      await expect(executeBuildOperation({
        request: { workspaceRoot, dockerfile: 'Dockerfile', tag: 'x' },
      }, jest.fn())).rejects.toThrow('200 MiB');
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }

    const smallRoot = resolve(tmpdir(), `agent-build-redact-${Date.now()}`);
    mkdirSync(smallRoot, { recursive: true });
    writeFileSync(resolve(smallRoot, 'Dockerfile'), 'FROM alpine:3.20\n');

    try {
      const runCommand = jest.fn(async () => 'password=super-secret token=abc123 api_key=xyz');
      const result = await executeBuildOperation({
        request: { workspaceRoot: smallRoot, dockerfile: 'Dockerfile', tag: 'x' },
      }, runCommand);
      const logText = Array.isArray(result.logs) ? result.logs.join('\n') : String(result.logs);
      expect(logText).not.toContain('super-secret');
      expect(logText).not.toContain('abc123');
      expect(logText).not.toContain('xyz');
      expect(logText).toContain('[REDACTED]');
    } finally {
      rmSync(smallRoot, { recursive: true, force: true });
    }
  });

  it('does not execute a second build for an identical finished operation', async () => {
    const execute = jest.fn().mockResolvedValue({
      sourceImage: 'app:v3',
      contextDigest: 'digest',
      sourceRevision: 'rev',
      dockerfile: '/tmp/Dockerfile',
      builtAt: new Date().toISOString(),
      logs: ['built once'],
    });
    const sent: Array<Record<string, unknown>> = [];
    const processor = createOperationProcessor({ execute, send: (message) => sent.push(message) });
    const buildOp = operation({
      operationType: 'image.build',
      request: { workspaceRoot: '/tmp', dockerfile: 'Dockerfile', tag: 'app:v3' },
    });

    await processor.handle(buildOp);
    expect(sent.map((message) => message.type)).toEqual([
      'operation_ack', 'operation_progress', 'operation_result',
    ]);
    await processor.handle(buildOp);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(sent[3]?.type).toBe('operation_result');
  });

  it('truncates multibyte build logs to a true byte limit without replacement characters', async () => {
    const workspaceRoot = resolve(tmpdir(), `agent-build-multibyte-${Date.now()}`);
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(resolve(workspaceRoot, 'Dockerfile'), 'FROM alpine:3.20\n');

    try {
      const multibyteChar = '\u4e2d'; // 3 bytes in UTF-8
      const repeatCount = Math.ceil((BUILD_LOG_MAX_BYTES + 1024) / Buffer.byteLength(multibyteChar));
      const runCommand = jest.fn(async () => `${multibyteChar.repeat(repeatCount)}END_MARKER`);
      const result = await executeBuildOperation({
        request: { workspaceRoot, dockerfile: 'Dockerfile', tag: 'x' },
      }, runCommand);

      const logText = Array.isArray(result.logs) ? result.logs.join('\n') : String(result.logs);
      expect(Buffer.byteLength(logText)).toBeLessThanOrEqual(BUILD_LOG_MAX_BYTES);
      expect(logText).toContain('END_MARKER');
      expect(logText).not.toContain('\uFFFD');
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('redacts secrets in quoted assignments and JSON values', async () => {
    const workspaceRoot = resolve(tmpdir(), `agent-build-redact-quoted-${Date.now()}`);
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(resolve(workspaceRoot, 'Dockerfile'), 'FROM alpine:3.20\n');

    try {
      const runCommand = jest.fn(async () => [
        'password = "secret"',
        "token='abc'",
        '{"password":"secret"}',
        'api_key=xyz',
      ].join(' '));
      const result = await executeBuildOperation({
        request: { workspaceRoot, dockerfile: 'Dockerfile', tag: 'x' },
      }, runCommand);

      const logText = Array.isArray(result.logs) ? result.logs.join('\n') : String(result.logs);
      expect(logText).not.toContain('secret');
      expect(logText).not.toContain('abc');
      expect(logText).not.toContain('xyz');
      expect(logText).toContain('[REDACTED]');
      expect(logText).toContain('{"password": "[REDACTED]"}');
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('rejects filesystem-root workspace', async () => {
    await expect(executeBuildOperation({
      request: { workspaceRoot: '/', dockerfile: 'Dockerfile', tag: 'x' },
    }, jest.fn())).rejects.toThrow('filesystem root');
  });

  it('redacts unquoted secrets containing apostrophes', async () => {
    const workspaceRoot = resolve(tmpdir(), `agent-build-apostrophe-${Date.now()}`);
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(resolve(workspaceRoot, 'Dockerfile'), 'FROM alpine:3.20\n');

    try {
      const runCommand = jest.fn(async () => 'DB_PASSWORD=O\'Brien other=data');
      const result = await executeBuildOperation({
        request: { workspaceRoot, dockerfile: 'Dockerfile', tag: 'x' },
      }, runCommand);

      const logText = Array.isArray(result.logs) ? result.logs.join('\n') : String(result.logs);
      expect(logText).not.toContain("O'Brien");
      expect(logText).not.toContain("Brien");
      expect(logText).toContain('DB_PASSWORD=[REDACTED]');
      expect(logText).toContain('other=data');
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });
});
