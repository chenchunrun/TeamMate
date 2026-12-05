import request from 'supertest';
import WebSocket from 'ws';

process.env.IMAGE_PUSH_PROVIDER = 'workstation-agent';
process.env.LIGHTWEIGHT_DELIVERY_MODE = 'true';
process.env.IMAGE_PUSH_REQUEST_PERSIST = 'false';
process.env.HARBOR_USERNAME = 'audit-dummy-user';
process.env.HARBOR_PASSWORD = 'audit-dummy-password';

let app: typeof import('../index').app;
let server: typeof import('../index').server;
let shutdownServer: typeof import('../index').shutdownServer;
let broadcast: typeof import('../index').broadcast;
let store: typeof import('../services/store').store;

type WSMessage = {
  type?: string;
  ok?: boolean;
  channel?: string;
  commandId?: string;
  operationId?: string;
  requestHash?: string;
  harborPassword?: string;
  data?: { task?: { id?: string }; marker?: string };
};

function opened(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
}

function waitMessage(ws: WebSocket, predicate: (value: WSMessage) => boolean, timeoutMs = 5000): Promise<WSMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('WebSocket message timeout'));
    }, timeoutMs);
    const onMessage = (raw: WebSocket.RawData) => {
      let value: WSMessage;
      try { value = JSON.parse(raw.toString()); } catch { return; }
      if (!predicate(value)) return;
      cleanup();
      resolve(value);
    };
    const cleanup = () => {
      clearTimeout(timer);
      ws.off('message', onMessage);
    };
    ws.on('message', onMessage);
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('WebSocket and Agent security', () => {
  const sockets: WebSocket[] = [];
  let url = '';
  let adminToken = '';
  let viewerToken = '';

  beforeAll(async () => {
    const indexModule = await import('../index');
    ({ app, server, shutdownServer, broadcast } = indexModule);
    ({ store } = await import('../services/store'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test server address');
    url = `ws://127.0.0.1:${address.port}`;

    for (const [email, assign] of [
      ['zhangsan@company.com', (value: string) => { adminToken = value; }],
      ['zhaoliu@company.com', (value: string) => { viewerToken = value; }],
    ] as const) {
      const login = await request(server).post('/api/auth/login').send({ email, password: 'demo123' });
      if (login.status !== 200) {
        throw new Error(`Login setup failed for ${email}: ${login.status} ${JSON.stringify(login.body)} users=${store.getUsers().map((user) => user.email).join(',')}`);
      }
      assign(login.body.data.token);
    }
  });

  afterAll(async () => {
    for (const socket of sockets) socket.close();
    await sleep(20);
    await shutdownServer();
  });

  it('binds task results to the original Agent and scopes broadcasts', async () => {
    const environment = store.createDevEnvironment({
      userId: '1', deviceName: 'ws-security-agent', ipAddress: '10.0.0.8', associatedTools: [],
    });
    const guide = await request(server)
      .get(`/api/environments/${environment.id}/heartbeat-guide`)
      .set('Authorization', `Bearer ${adminToken}`);

    const agent = new WebSocket(url);
    sockets.push(agent);
    await opened(agent);
    const agentAuth = waitMessage(agent, (value) => value.type === 'agent_auth_result');
    agent.send(JSON.stringify({
      type: 'agent_auth',
      environmentId: environment.id,
      token: guide.body.data.token,
      protocolVersion: 'teamwork.agent.v1',
      clientType: 'codex',
      capabilities: ['image.push'],
    }));
    expect((await agentAuth).ok).toBe(true);

    const agentSubscription = waitMessage(agent, (value) => value.type === 'subscription_error');
    agent.send(JSON.stringify({ type: 'subscribe', channels: ['image'] }));
    expect((await agentSubscription).channel).toBe('image');

    const viewer = new WebSocket(url);
    sockets.push(viewer);
    const viewerMessages: WSMessage[] = [];
    viewer.on('message', (raw) => {
      try { viewerMessages.push(JSON.parse(raw.toString())); } catch { /* ignore malformed test input */ }
    });
    await opened(viewer);
    const viewerAuth = waitMessage(viewer, (value) => value.type === 'auth_result');
    viewer.send(JSON.stringify({ type: 'auth', token: viewerToken }));
    expect((await viewerAuth).ok).toBe(true);
    viewer.send(JSON.stringify({ type: 'subscribe', channels: ['image'] }));
    await sleep(30);

    const taskPromise = waitMessage(agent, (value) => value.type === 'operation_assigned');
    const push = await request(server)
      .post('/api/images/push-requests')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        sourceImage: 'alpine:3.20', targetProject: '2', targetName: 'ws-security',
        targetTag: 'v1', reason: 'security test', environmentId: environment.id,
      });
    expect(push.status).toBe(201);
    const task = await taskPromise;
    const taskId = push.body.data.taskId;
    expect(task.harborPassword).toBeUndefined();

    const attacker = new WebSocket(url);
    sockets.push(attacker);
    await opened(attacker);
    attacker.send(JSON.stringify({
      type: 'operation_result',
      operationId: task.operationId,
      commandId: task.commandId,
      requestHash: task.requestHash,
      ok: true,
      result: { logs: ['forged'] },
    }));
    await sleep(100);

    let taskResponse = await request(server)
      .get(`/api/images/push-tasks/${taskId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(taskResponse.body.data.status).not.toBe('succeeded');
    expect(taskResponse.body.data.logs).not.toContain('forged');
    expect(viewerMessages.some((value) => value.data?.task?.id === taskId)).toBe(false);

    agent.send(JSON.stringify({
      type: 'operation_result',
      operationId: task.operationId,
      commandId: task.commandId,
      requestHash: task.requestHash,
      ok: true,
      result: { logs: ['legitimate'] },
    }));
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await sleep(30);
      taskResponse = await request(server)
        .get(`/api/images/push-tasks/${taskId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      if (taskResponse.body.data.status === 'succeeded') break;
    }
    expect(taskResponse.body.data.status).toBe('succeeded');
    expect(taskResponse.body.data.logs).toContain('legitimate');

    agent.send(JSON.stringify({
      type: 'operation_result',
      operationId: task.operationId,
      commandId: task.commandId,
      requestHash: task.requestHash,
      ok: false,
      error: 'duplicate',
    }));
    await sleep(30);
    taskResponse = await request(server)
      .get(`/api/images/push-tasks/${taskId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(taskResponse.body.data.status).toBe('succeeded');
  });

  it('revokes broadcast access when project membership changes', async () => {
    store.addUserToTeamProject('1', '4');
    const viewer = new WebSocket(url);
    sockets.push(viewer);
    const messages: WSMessage[] = [];
    viewer.on('message', (raw) => {
      try { messages.push(JSON.parse(raw.toString())); } catch { /* ignore malformed test input */ }
    });
    await opened(viewer);
    const authenticated = waitMessage(viewer, (value) => value.type === 'auth_result');
    viewer.send(JSON.stringify({ type: 'auth', token: viewerToken }));
    await authenticated;
    viewer.send(JSON.stringify({ type: 'subscribe', channels: ['image'] }));
    await sleep(30);

    const first = waitMessage(viewer, (value) => value.data?.marker === 'before-removal');
    broadcast('image', { marker: 'before-removal' }, { projectId: '1' });
    await first;

    store.removeUserFromTeamProject('1', '4');
    broadcast('image', { marker: 'after-removal' }, { projectId: '1' });
    await sleep(50);
    expect(messages.some((value) => value.data?.marker === 'after-removal')).toBe(false);
  });

  it('rejects payloads larger than 64 KiB', async () => {
    const socket = new WebSocket(url);
    sockets.push(socket);
    await opened(socket);
    const closed = new Promise<number>((resolve) => socket.once('close', resolve));
    socket.on('error', () => undefined);
    socket.send(JSON.stringify({ type: 'auth', token: 'x'.repeat(64 * 1024 + 1024) }));
    expect(await closed).toBe(1009);
  });
});
