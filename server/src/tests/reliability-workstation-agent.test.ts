import {
  createOperationProcessor,
  executeDockerInventory,
  executeBuildOperation,
  executeGitBuildOperation,
  agentCapabilities,
  isGitBuildEnabled,
  parseAgentArgs,
  registeredAllowedRoots,
  runWebSocketLoop,
} from '../../../tools/workstation-agent.mjs';
import {
  normalizeAgentClientType,
  BUILD_CONTEXT_MAX_BYTES,
  BUILD_LOG_MAX_BYTES,
  BUILD_TIMEOUT_MS,
} from '../../../tools/agent-protocol.mjs';
import { tmpdir } from 'node:os';
import {
  mkdirSync,
  writeFileSync,
  symlinkSync,
  rmSync,
  truncateSync,
  realpathSync,
  mkdtempSync,
  readdirSync,
  existsSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const GIT_REPOSITORY = 'https://git.company.local/team/app.git';
const GIT_COMMIT_SHA = 'abcdef0123456789abcdef0123456789abcdef01';
// The tree the scripted `git clone` materialises and the parity test's workspace root mirrors.
const SCRIPTED_DOCKERFILE = 'FROM alpine:3.20\n';
const PARITY_BUILD_OUTPUT = 'token=parity-secret-value\nSuccessfully built app:parity';

interface CommandCall {
  command: string;
  args: string[];
  env: Record<string, string | undefined> | undefined;
  timeoutMs: number | undefined;
}

function gitBuildRequest(overrides: Record<string, unknown> = {}) {
  return {
    operationType: 'image.build.git',
    request: {
      repository: GIT_REPOSITORY,
      commitSha: GIT_COMMIT_SHA,
      dockerfile: 'Dockerfile',
      tag: 'app:pinned',
      ...overrides,
    },
  };
}

/** The message of a rejected operation; fails the test when the operation is accepted. */
async function rejectionMessage(operation: Promise<unknown>): Promise<string> {
  return operation.then(
    () => { throw new Error('expected the operation to be rejected'); },
    (error: Error) => error.message
  );
}

function scriptedGitRunCommand(calls: CommandCall[], options: {
  revParseSha?: string;
  dockerOutput?: string;
  dockerError?: string;
  /** Repository-relative path the scripted clone writes the Dockerfile to. */
  dockerfile?: string;
} = {}) {
  return jest.fn(async (
    command: string,
    args: string[],
    runOptions: { timeoutMs?: number; env?: Record<string, string | undefined> } = {}
  ) => {
    calls.push({ command, args, env: runOptions.env, timeoutMs: runOptions.timeoutMs });
    if (command === 'git' && args.includes('clone')) {
      const cloneDir = args[args.length - 1];
      mkdirSync(join(cloneDir, '.git'), { recursive: true });
      const dockerfilePath = join(cloneDir, options.dockerfile || 'Dockerfile');
      mkdirSync(dirname(dockerfilePath), { recursive: true });
      writeFileSync(dockerfilePath, SCRIPTED_DOCKERFILE);
      writeFileSync(join(cloneDir, 'app.txt'), 'hello');
      return 'Cloning into progress';
    }
    if (command === 'git' && args.includes('checkout')) return '';
    if (command === 'git' && args.includes('rev-parse')) return `${options.revParseSha || GIT_COMMIT_SHA}\n`;
    if (command === 'docker') {
      if (options.dockerError) throw new Error(options.dockerError);
      return options.dockerOutput || 'Successfully built app:pinned';
    }
    throw new Error(`unexpected command: ${command} ${args.join(' ')}`);
  });
}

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

  it('builds the exact request shape the agent-docker provider sends', async () => {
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
          workspaceId: 'ws-1',
          rootReference: workspaceRoot,
          dockerfile: 'Dockerfile',
          tag: 'app:v2',
          sourceImage: 'delivery-workspace:v2',
          contextDigestSeed: 'deadbeef',
        },
      }, runCommand, { allowedRoots: [workspaceRoot] });

      expect(capturedArgs[0]).toBe('build');
      expect(capturedArgs).toContain('--file');
      expect(capturedArgs).toContain('--tag');
      expect(capturedArgs).toContain('app:v2');
      expect(capturedArgs).toContain(resolvedDockerfile);
      expect(capturedArgs).toContain(resolvedRoot);
      expect(capturedArgs).not.toContain('--target');
      expect(result.sourceImage).toBe('app:v2');
      expect(result.contextDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(result.dockerfile).toBe(resolvedDockerfile);
      expect(result.builtAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(result.logs).toContain('Successfully built app:v2');
      expect(runCommand).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('builds only from roots the agent registered locally and never trusts raw server paths', async () => {
    const workspaceRoot = resolve(tmpdir(), `agent-build-reg-${Date.now()}`);
    const outsideRoot = resolve(tmpdir(), `agent-build-unreg-${Date.now()}`);
    mkdirSync(workspaceRoot, { recursive: true });
    mkdirSync(outsideRoot, { recursive: true });
    writeFileSync(resolve(workspaceRoot, 'Dockerfile'), 'FROM alpine:3.20\n');
    writeFileSync(resolve(outsideRoot, 'Dockerfile'), 'FROM alpine:3.20\n');

    try {
      // An existing path is still rejected when the agent did not register it,
      // and the rejection alone tells an operator how to register it.
      const unregistered = await executeBuildOperation({
        request: { rootReference: outsideRoot, dockerfile: 'Dockerfile', tag: 'x' },
      }, jest.fn(), { allowedRoots: [workspaceRoot] }).catch((error: Error) => error.message);
      expect(unregistered).toContain('not registered');
      expect(unregistered).toContain('--allowed-root');
      expect(unregistered).toContain('AGENT_ALLOWED_ROOTS');

      // Requests without a rootReference never fall back to a raw path.
      await expect(executeBuildOperation({
        request: { workspaceRoot: outsideRoot, dockerfile: 'Dockerfile', tag: 'x' },
      }, jest.fn(), { allowedRoots: [workspaceRoot] })).rejects.toThrow('rootReference');

      // Registered roots are matched exactly: only the identical entry matches,
      // a similar trailing-slash entry does not.
      const runCommand = jest.fn(async () => 'ok');
      await executeBuildOperation({
        request: { rootReference: workspaceRoot, dockerfile: 'Dockerfile', tag: 'x' },
      }, runCommand, { allowedRoots: [workspaceRoot, `${workspaceRoot}/`] });
      expect(runCommand).toHaveBeenCalledTimes(1);

      await expect(executeBuildOperation({
        request: { rootReference: `${workspaceRoot}/`, dockerfile: 'Dockerfile', tag: 'x' },
      }, jest.fn(), { allowedRoots: [workspaceRoot] })).rejects.toThrow('not registered');
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
      rmSync(outsideRoot, { recursive: true, force: true });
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
        request: { rootReference: workspaceRoot, dockerfile: '/etc/passwd', tag: 'x' },
      }, jest.fn(), { allowedRoots: [workspaceRoot] })).rejects.toThrow('dockerfile');

      await expect(executeBuildOperation({
        request: { rootReference: workspaceRoot, dockerfile: '../outside.txt', tag: 'x' },
      }, jest.fn(), { allowedRoots: [workspaceRoot] })).rejects.toThrow();

      await expect(executeBuildOperation({
        request: { rootReference: workspaceRoot, dockerfile: 'escape-link', tag: 'x' },
      }, jest.fn(), { allowedRoots: [workspaceRoot] })).rejects.toThrow();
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
        request: { rootReference: workspaceRoot, dockerfile: 'Dockerfile', tag: 'x' },
      }, jest.fn(), { allowedRoots: [workspaceRoot] })).rejects.toThrow('200 MiB');
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }

    const smallRoot = resolve(tmpdir(), `agent-build-redact-${Date.now()}`);
    mkdirSync(smallRoot, { recursive: true });
    writeFileSync(resolve(smallRoot, 'Dockerfile'), 'FROM alpine:3.20\n');

    try {
      const runCommand = jest.fn(async () => 'password=super-secret token=abc123 api_key=xyz');
      const result = await executeBuildOperation({
        request: { rootReference: smallRoot, dockerfile: 'Dockerfile', tag: 'x' },
      }, runCommand, { allowedRoots: [smallRoot] });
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
        request: { rootReference: workspaceRoot, dockerfile: 'Dockerfile', tag: 'x' },
      }, runCommand, { allowedRoots: [workspaceRoot] });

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
        request: { rootReference: workspaceRoot, dockerfile: 'Dockerfile', tag: 'x' },
      }, runCommand, { allowedRoots: [workspaceRoot] });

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
      request: { rootReference: '/', dockerfile: 'Dockerfile', tag: 'x' },
    }, jest.fn(), { allowedRoots: ['/'] })).rejects.toThrow('filesystem root');
  });

  it('redacts unquoted secrets containing apostrophes', async () => {
    const workspaceRoot = resolve(tmpdir(), `agent-build-apostrophe-${Date.now()}`);
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(resolve(workspaceRoot, 'Dockerfile'), 'FROM alpine:3.20\n');

    try {
      const runCommand = jest.fn(async () => 'DB_PASSWORD=O\'Brien other=data');
      const result = await executeBuildOperation({
        request: { rootReference: workspaceRoot, dockerfile: 'Dockerfile', tag: 'x' },
      }, runCommand, { allowedRoots: [workspaceRoot] });

      const logText = Array.isArray(result.logs) ? result.logs.join('\n') : String(result.logs);
      expect(logText).not.toContain("O'Brien");
      expect(logText).not.toContain("Brien");
      expect(logText).toContain('DB_PASSWORD=[REDACTED]');
      expect(logText).toContain('other=data');
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('does not pass git credentials to logs subprocess environments or operation results', async () => {
    const credentialDir = mkdtempSync(join(tmpdir(), 'git-runner-creds-'));
    writeFileSync(join(credentialDir, 'team-app'), 'https://builder:token123@git.company.local\n', { mode: 0o600 });
    const tmpBefore = readdirSync(tmpdir()).filter((entry) => entry.startsWith('git-build-'));
    const calls: CommandCall[] = [];
    const runCommand = scriptedGitRunCommand(calls, {
      dockerOutput: 'clone context https://builder:token123@git.company.local leaked into build output',
    });

    try {
      const result = await executeGitBuildOperation({
        operationType: 'image.build.git',
        request: {
          repository: GIT_REPOSITORY,
          commitSha: GIT_COMMIT_SHA,
          credentialRef: 'team-app',
          dockerfile: 'Dockerfile',
          tag: 'app:pinned',
        },
      }, runCommand, { gitBuildsEnabled: true, credentialDir });

      // The resolved credential never appears in process arguments; git receives a file transport.
      const argvText = JSON.stringify(calls.map((call) => call.args));
      expect(argvText).not.toContain('token123');
      expect(argvText).toContain('credential.helper=store --file=');

      // The resolved credential never appears in any subprocess environment.
      for (const call of calls) {
        const envText = JSON.stringify([Object.keys(call.env || {}), Object.values(call.env || {})]);
        expect(envText).not.toContain('token123');
      }

      // Git runs without the runner user's own config and without interactive prompts.
      for (const call of calls.filter((item) => item.command === 'git')) {
        expect(call.env?.GIT_TERMINAL_PROMPT).toBe('0');
        expect(call.env?.GIT_CONFIG_GLOBAL).toBe('/dev/null');
        expect(call.env?.GIT_CONFIG_SYSTEM).toBe('/dev/null');
      }

      // The resolved credential never appears in the operation result or its logs.
      const resultText = JSON.stringify(result);
      expect(resultText).not.toContain('token123');
      expect(result.logs.join('\n')).toContain('[REDACTED]');
      expect(result.sourceRevision).toBe(GIT_COMMIT_SHA);
      expect(Object.keys(result).sort()).toEqual([
        'builtAt', 'contextDigest', 'dockerfile', 'logs', 'sourceImage', 'sourceRevision',
      ]);

      // No git-build scratch directory survives the operation.
      const tmpAfter = readdirSync(tmpdir()).filter((entry) => entry.startsWith('git-build-'));
      expect(tmpAfter.filter((entry) => !tmpBefore.includes(entry))).toEqual([]);
    } finally {
      rmSync(credentialDir, { recursive: true, force: true });
    }
  });

  it('submodules remain disabled and build contexts are cleaned after completion', async () => {
    const calls: CommandCall[] = [];
    const runCommand = scriptedGitRunCommand(calls);
    let cloneDir = '';

    const result = await executeGitBuildOperation({
      operationType: 'image.build.git',
      request: {
        repository: GIT_REPOSITORY,
        commitSha: GIT_COMMIT_SHA,
        dockerfile: 'Dockerfile',
        tag: 'app:pinned',
      },
    }, runCommand, { gitBuildsEnabled: true });

    const cloneCall = calls.find((call) => call.args.includes('clone'))!;
    cloneDir = cloneCall.args[cloneCall.args.length - 1];
    const cloneCalls = calls.filter((call) => call.command === 'git');
    expect(cloneCalls.length).toBeGreaterThan(0);
    for (const call of cloneCalls) {
      expect(call.args).not.toContain('submodule');
      expect(call.args).not.toContain('submodule update');
    }
    expect(cloneCalls[0].args).toContain('submodule.recurse=false');
    expect(cloneCalls[0].args).toContain('--no-checkout');
    expect(cloneCalls[0].args).toContain('--no-recurse-submodules');

    expect(result.contextDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(existsSync(cloneDir)).toBe(false);

    // The scratch context is cleaned up even when the docker build fails.
    const failingCalls: CommandCall[] = [];
    const failingCommand = scriptedGitRunCommand(failingCalls, { dockerError: 'docker build failed' });
    await expect(executeGitBuildOperation({
      operationType: 'image.build.git',
      request: {
        repository: GIT_REPOSITORY,
        commitSha: GIT_COMMIT_SHA,
        dockerfile: 'Dockerfile',
        tag: 'app:pinned',
      },
    }, failingCommand, { gitBuildsEnabled: true })).rejects.toThrow('docker build failed');
    const failedCloneDir = failingCalls.find((call) => call.args.includes('clone'))!.args.slice(-1)[0];
    expect(existsSync(failedCloneDir)).toBe(false);
  });

  it('verifies the pinned commit before building and refuses unknown credentials', async () => {
    const calls: CommandCall[] = [];
    const wrongHead = scriptedGitRunCommand(calls, { revParseSha: '0123456789abcdef0123456789abcdef01234567' });
    await expect(executeGitBuildOperation({
      operationType: 'image.build.git',
      request: {
        repository: GIT_REPOSITORY,
        commitSha: GIT_COMMIT_SHA,
        dockerfile: 'Dockerfile',
        tag: 'app:pinned',
      },
    }, wrongHead, { gitBuildsEnabled: true })).rejects.toThrow('does not match');
    expect(calls.filter((call) => call.command === 'docker')).toHaveLength(0);

    const credentialDir = mkdtempSync(join(tmpdir(), 'git-runner-creds-'));
    try {
      const emptyDir = credentialDir;
      await expect(executeGitBuildOperation({
        operationType: 'image.build.git',
        request: {
          repository: GIT_REPOSITORY,
          commitSha: GIT_COMMIT_SHA,
          credentialRef: 'missing-credential',
          dockerfile: 'Dockerfile',
          tag: 'app:pinned',
        },
      }, jest.fn(), { gitBuildsEnabled: true, credentialDir: emptyDir })).rejects.toThrow('credentialRef');

      await expect(executeGitBuildOperation({
        operationType: 'image.build.git',
        request: {
          repository: GIT_REPOSITORY,
          commitSha: GIT_COMMIT_SHA,
          credentialRef: '../team-app',
          dockerfile: 'Dockerfile',
          tag: 'app:pinned',
        },
      }, jest.fn(), { gitBuildsEnabled: true, credentialDir })).rejects.toThrow('credentialRef');

      await expect(executeGitBuildOperation({
        operationType: 'image.build.git',
        request: {
          repository: GIT_REPOSITORY,
          commitSha: GIT_COMMIT_SHA,
          credentialRef: 'team-app',
          dockerfile: 'Dockerfile',
          tag: 'app:pinned',
        },
      }, jest.fn(), { gitBuildsEnabled: true })).rejects.toThrow('AGENT_GIT_CREDENTIAL_DIR');
    } finally {
      rmSync(credentialDir, { recursive: true, force: true });
    }
  });

  it('does not advertise or accept the git build capability unless enabled on the agent process', async () => {
    expect(agentCapabilities(false)).toEqual(['image.push', 'image.build', 'docker.inventory']);
    expect(agentCapabilities(true)).toContain('image.build.git');
    expect(agentCapabilities(isGitBuildEnabled())).toEqual(agentCapabilities(false));

    const rejected = await executeGitBuildOperation({
      operationType: 'image.build.git',
      request: {
        repository: GIT_REPOSITORY,
        commitSha: GIT_COMMIT_SHA,
        dockerfile: 'Dockerfile',
        tag: 'app:pinned',
      },
    }, jest.fn(), { gitBuildsEnabled: false }).catch((error: Error) => error.message);
    expect(rejected).toContain('git build capability is not enabled');
  });

  it('registers allowed roots from repeatable options and the environment list', () => {
    const argv = ['node', 'workstation-agent.mjs', '--allowed-root', ' /srv/work-a ', '--endpoint', 'http://x', '--allowed-root', '/srv/work-b'];
    const env = { AGENT_ALLOWED_ROOTS: '/srv/work-b, /srv/work-c ,' };
    expect(registeredAllowedRoots({ argv, env })).toEqual(['/srv/work-a', '/srv/work-b', '/srv/work-c']);
    expect(registeredAllowedRoots({ argv: [], env: {} })).toEqual([]);
    expect(() => registeredAllowedRoots({ argv: [], env: { AGENT_ALLOWED_ROOTS: 'relative/path' } })).toThrow('absolute');
  });

  it('treats --enable-git-builds as a bare flag instead of swallowing the next option', () => {
    const argv = [
      'node', 'workstation-agent.mjs',
      '--enable-git-builds',
      '--endpoint', 'http://127.0.0.1:3001/api',
      '--environment-id', 'env-1',
      '--token', 't0k',
      '--allowed-root', '/srv/work',
    ];
    expect(parseAgentArgs(argv)).toEqual({
      'enable-git-builds': 'true',
      endpoint: 'http://127.0.0.1:3001/api',
      'environment-id': 'env-1',
      token: 't0k',
      'allowed-root': '/srv/work',
    });
    expect(isGitBuildEnabled({ argv, env: {} })).toBe(true);
    expect(registeredAllowedRoots({ argv, env: {} })).toEqual(['/srv/work']);

    // Without the flag nothing is enabled, and a value that merely equals the
    // flag name (the token here) is still just that option's value.
    const disabled = ['node', 'workstation-agent.mjs', '--endpoint', 'http://x'];
    expect(parseAgentArgs(disabled)).toEqual({ endpoint: 'http://x' });
    expect(isGitBuildEnabled({ argv: disabled, env: {} })).toBe(false);
    expect(isGitBuildEnabled({ argv: ['node', 'workstation-agent.mjs', '--token', '--enable-git-builds'], env: {} })).toBe(false);
  });

  it('bounds every git subprocess with a timeout so a hung clone cannot block the runner', async () => {
    const credentialDir = mkdtempSync(join(tmpdir(), 'git-runner-creds-'));
    writeFileSync(join(credentialDir, 'team-app'), 'https://builder:token123@git.company.local\n', { mode: 0o600 });
    const calls: CommandCall[] = [];

    try {
      await executeGitBuildOperation(
        gitBuildRequest({ credentialRef: 'team-app' }),
        scriptedGitRunCommand(calls),
        { gitBuildsEnabled: true, credentialDir }
      );
    } finally {
      rmSync(credentialDir, { recursive: true, force: true });
    }

    const gitCalls = calls.filter((call) => call.command === 'git');
    expect(gitCalls.map((call) => call.args.find((arg) => ['clone', 'checkout', 'rev-parse'].includes(arg)))).toEqual([
      'clone', 'checkout', 'rev-parse',
    ]);
    for (const call of gitCalls) {
      expect(typeof call.timeoutMs).toBe('number');
      expect(call.timeoutMs).toBeGreaterThan(0);
      expect(call.timeoutMs).toBeLessThanOrEqual(BUILD_TIMEOUT_MS);
    }
    // The network clone gets the same ceiling as the build it precedes; local
    // git steps are short.
    expect(gitCalls[0].timeoutMs).toBe(BUILD_TIMEOUT_MS);
    expect(gitCalls[1].timeoutMs).toBeLessThan(BUILD_TIMEOUT_MS);
    expect(gitCalls[2].timeoutMs).toBeLessThan(BUILD_TIMEOUT_MS);
    // The docker build keeps its own documented limit.
    expect(calls.find((call) => call.command === 'docker')?.timeoutMs).toBe(BUILD_TIMEOUT_MS);
  });

  it('rejects a malformed credentialRef without echoing its value', async () => {
    // A credential pasted into the name field must be refused and never repeated.
    const pastedCredential = 'https://builder:token123@git.company.local';
    const credentialDir = mkdtempSync(join(tmpdir(), 'git-runner-creds-'));
    const calls: CommandCall[] = [];

    let rejection: string;
    try {
      rejection = await rejectionMessage(executeGitBuildOperation(
        gitBuildRequest({ credentialRef: pastedCredential }),
        scriptedGitRunCommand(calls),
        { gitBuildsEnabled: true, credentialDir }
      ));
    } finally {
      rmSync(credentialDir, { recursive: true, force: true });
    }

    expect(rejection).toContain('credentialRef');
    expect(rejection).not.toContain('token123');
    expect(rejection).not.toContain('builder');
    // Nothing ran: an invalid request never reaches git or the credential store.
    expect(calls).toHaveLength(0);
  });

  it('validates the git dockerfile and build target before running any command', async () => {
    const scratchDirs = () => readdirSync(tmpdir()).filter((name) => name.startsWith('git-build-')).length;
    const scratchBefore = scratchDirs();
    const run = async (request: Record<string, unknown>) => {
      const calls: CommandCall[] = [];
      const message = await rejectionMessage(executeGitBuildOperation(
        gitBuildRequest(request),
        scriptedGitRunCommand(calls),
        { gitBuildsEnabled: true }
      ));
      return { message, calls };
    };

    for (const dockerfile of ['/etc/passwd', '../Dockerfile', 'docker/../../Dockerfile', 'docker\\Dockerfile', 'C:/Dockerfile', '']) {
      const { message, calls } = await run({ dockerfile });
      expect(message).toContain('dockerfile');
      expect(calls).toHaveLength(0);
    }
    for (const target of ['--help', 'builder --no-cache', '', 42]) {
      const { message, calls } = await run({ target });
      expect(message).toContain('target');
      expect(calls).toHaveLength(0);
    }
    // An invalid request never even creates a scratch directory.
    expect(scratchDirs()).toBe(scratchBefore);

    // A plain stage name and a repository-relative path are accepted as-is.
    const accepted: CommandCall[] = [];
    const result = await executeGitBuildOperation(
      gitBuildRequest({ dockerfile: 'docker/app/Dockerfile', target: 'runtime' }),
      scriptedGitRunCommand(accepted, { dockerfile: 'docker/app/Dockerfile' }),
      { gitBuildsEnabled: true }
    );
    const dockerArgs = accepted.find((call) => call.command === 'docker')!.args;
    const contextRoot = dockerArgs[dockerArgs.length - 1];
    expect(dockerArgs[dockerArgs.indexOf('--target') + 1]).toBe('runtime');
    expect(relative(contextRoot, result.dockerfile)).toBe(join('docker', 'app', 'Dockerfile'));
  });

  it('git and workspace executors produce the same BuildResult for the same tree', async () => {
    const workspaceRoot = resolve(tmpdir(), `agent-parity-${Date.now()}`);
    mkdirSync(workspaceRoot, { recursive: true });
    // Byte-identical to what the scripted `git clone` materialises.
    writeFileSync(resolve(workspaceRoot, 'Dockerfile'), SCRIPTED_DOCKERFILE);
    writeFileSync(resolve(workspaceRoot, 'app.txt'), 'hello');

    const calls: CommandCall[] = [];
    const runCommand = scriptedGitRunCommand(calls, { dockerOutput: PARITY_BUILD_OUTPUT });

    try {
      const workspaceResult = await executeBuildOperation({
        request: { rootReference: workspaceRoot, dockerfile: 'Dockerfile', tag: 'app:parity', sourceRevision: GIT_COMMIT_SHA },
      }, runCommand, { allowedRoots: [workspaceRoot] });
      const workspaceCalls = calls.splice(0);

      const gitResult = await executeGitBuildOperation(gitBuildRequest({ tag: 'app:parity' }), runCommand, { gitBuildsEnabled: true });
      const gitCalls = calls.splice(0);

      // One BuildResult shape, compared field by field.
      expect(Object.keys(gitResult).sort()).toEqual(
        ['builtAt', 'contextDigest', 'dockerfile', 'logs', 'sourceImage', 'sourceRevision']
      );
      expect(Object.keys(workspaceResult).sort()).toEqual(Object.keys(gitResult).sort());
      expect(gitResult.sourceImage).toBe('app:parity');
      expect(workspaceResult.sourceImage).toBe(gitResult.sourceImage);
      expect(gitResult.contextDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(workspaceResult.contextDigest).toBe(gitResult.contextDigest);
      expect(gitResult.sourceRevision).toBe(GIT_COMMIT_SHA);
      expect(workspaceResult.sourceRevision).toBe(gitResult.sourceRevision);
      expect(gitResult.builtAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(workspaceResult.builtAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(gitResult.logs).toEqual(['token=[REDACTED]', 'Successfully built app:parity']);
      expect(workspaceResult.logs).toEqual(gitResult.logs);
      expect(JSON.stringify([gitResult, workspaceResult])).not.toContain('parity-secret-value');

      // Each executor made exactly one `docker build`, naming the Dockerfile
      // inside its own context and passing that context as the last argument.
      const buildArgsOf = (executorCalls: CommandCall[]) => {
        const docker = executorCalls.filter((call) => call.command === 'docker');
        expect(docker).toHaveLength(1);
        return docker[0].args;
      };
      const contextOf = (args: string[]) => args[args.length - 1];
      // The same invocation read relative to the tree it builds.
      const relativeBuild = (args: string[]) => {
        const contextRoot = contextOf(args);
        return args.map((arg, index) => {
          if (index === args.length - 1) return '<context>';
          if (index === args.indexOf('--file') + 1) return relative(contextRoot, arg);
          return arg;
        });
      };
      const workspaceBuild = buildArgsOf(workspaceCalls);
      const gitBuild = buildArgsOf(gitCalls);

      expect(realpathSync(contextOf(workspaceBuild))).toBe(realpathSync(workspaceRoot));
      expect(relativeBuild(workspaceBuild)).toEqual(['build', '--file', 'Dockerfile', '--tag', 'app:parity', '<context>']);
      expect(relativeBuild(gitBuild)).toEqual(relativeBuild(workspaceBuild));
      // Each reported Dockerfile is the one its own `docker build` was told to use.
      expect(workspaceResult.dockerfile).toBe(workspaceBuild[workspaceBuild.indexOf('--file') + 1]);
      expect(gitResult.dockerfile).toBe(gitBuild[gitBuild.indexOf('--file') + 1]);

      // The git tree is the checked-out working tree only: no object database.
      expect(existsSync(join(contextOf(gitBuild), '.git'))).toBe(false);
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });
});
