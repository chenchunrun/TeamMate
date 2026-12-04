import {
  createOperationProcessor,
  executeDockerInventory,
  runWebSocketLoop,
} from '../../../tools/workstation-agent.mjs';
import { normalizeAgentClientType } from '../../../tools/agent-protocol.mjs';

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
});
