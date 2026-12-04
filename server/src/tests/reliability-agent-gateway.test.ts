import request from 'supertest';
import WebSocket from 'ws';

process.env.IMAGE_PUSH_PROVIDER = 'workstation-agent';
process.env.LIGHTWEIGHT_DELIVERY_MODE = 'true';
process.env.IMAGE_PUSH_REQUEST_PERSIST = 'false';

import { app, server, shutdownServer } from '../index';
import { loopbackServer } from './loopbackServer';
import { store } from '../services/store';
import { agentRegistry, AGENT_PROTOCOL_VERSION } from '../services/agentRegistry';
import { operationOrchestrator } from '../services/operations/orchestrator';

// One server for this file, bound to the loopback address only.
const testServer = loopbackServer(app);

type Message = {
  type?: string;
  ok?: boolean;
  id?: string;
  operationId?: string;
  commandId?: string;
  requestHash?: string;
  error?: string;
};

function opened(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
}

function waitMessage(ws: WebSocket, predicate: (value: Message) => boolean): Promise<Message> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error('WebSocket message timeout'));
    }, 5000);
    const onMessage = (raw: WebSocket.RawData) => {
      try {
        const value = JSON.parse(raw.toString()) as Message;
        if (!predicate(value)) return;
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(value);
      } catch {
        return;
      }
    };
    ws.on('message', onMessage);
  });
}

describe('reliable Agent gateway', () => {
  const sockets: WebSocket[] = [];
  let url = '';
  let adminToken = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test server address');
    url = `ws://127.0.0.1:${address.port}`;
    const login = await request(testServer).post('/api/auth/login').send({ email: 'zhangsan@company.com', password: 'demo123' });
    adminToken = login.body.data.token;
  });

  afterAll(async () => {
    for (const socket of sockets) socket.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await shutdownServer();
  });

  async function connectAgent(
    environmentId: string,
    clientType: 'codex' | 'zcode' | 'kimi-code',
    existingToken?: string,
    capabilities: string[] = ['image.push']
  ) {
    const credential = existingToken
      ? { token: existingToken }
      : agentRegistry.issueCredential(environmentId, {
          protocolVersion: AGENT_PROTOCOL_VERSION,
          clientType,
          capabilities,
        });
    const ws = new WebSocket(url);
    sockets.push(ws);
    await opened(ws);
    const resultPromise = waitMessage(ws, (value) => value.type === 'agent_auth_result');
    ws.send(JSON.stringify({
      type: 'agent_auth',
      environmentId,
      token: credential.token,
      protocolVersion: AGENT_PROTOCOL_VERSION,
      clientType,
      capabilities,
    }));
    expect((await resultPromise).ok).toBe(true);
    return { ws, token: credential.token };
  }

  it('routes a push only to the selected ZCode Agent and validates v1 results', async () => {
    const environments = ['codex', 'zcode', 'kimi-code'].map((clientType) => store.createDevEnvironment({
      userId: '1',
      deviceName: `reliable-${clientType}-${Date.now()}`,
      ipAddress: '10.0.0.20',
      associatedTools: [],
    }));
    const codex = await connectAgent(environments[0].id, 'codex');
    const zcode = await connectAgent(environments[1].id, 'zcode');
    const kimi = await connectAgent(environments[2].id, 'kimi-code');
    const codexTasks: Message[] = [];
    const kimiTasks: Message[] = [];
    codex.ws.on('message', (raw) => {
      const value = JSON.parse(raw.toString()) as Message;
      if (value.type === 'operation_assigned') codexTasks.push(value);
    });
    kimi.ws.on('message', (raw) => {
      const value = JSON.parse(raw.toString()) as Message;
      if (value.type === 'operation_assigned') kimiTasks.push(value);
    });

    const assignedPromise = waitMessage(zcode.ws, (value) => value.type === 'operation_assigned');
    const push = await request(testServer)
      .post('/api/images/push-requests')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        sourceImage: 'alpine:3.20',
        targetProject: '1',
        targetName: 'reliable-zcode',
        targetTag: 'v1',
        reason: 'v1 gateway test',
        environmentId: environments[1].id,
      });
    expect(push.status).toBe(201);
    const assigned = await assignedPromise;
    expect(assigned.operationId).toBeDefined();
    expect(assigned.commandId).toBeDefined();
    expect(assigned.requestHash).toBeDefined();

    const forgedError = waitMessage(codex.ws, (value) => value.type === 'operation_result_error');
    codex.ws.send(JSON.stringify({
      type: 'operation_result',
      operationId: assigned.operationId,
      commandId: assigned.commandId,
      requestHash: assigned.requestHash,
      ok: true,
      result: { logs: ['forged'] },
    }));
    expect((await forgedError).error).toContain('environment');

    const acknowledged = waitMessage(zcode.ws, (value) => value.type === 'operation_ack_result');
    zcode.ws.send(JSON.stringify({
      type: 'operation_ack', operationId: assigned.operationId, commandId: assigned.commandId, accepted: true,
    }));
    expect((await acknowledged).ok).toBe(true);
    zcode.ws.send(JSON.stringify({
      type: 'operation_progress', operationId: assigned.operationId, commandId: assigned.commandId, detail: 'pushing',
    }));
    zcode.ws.send(JSON.stringify({
      type: 'operation_result',
      operationId: assigned.operationId,
      commandId: assigned.commandId,
      requestHash: assigned.requestHash,
      ok: true,
      result: { logs: ['legitimate-v1'] },
    }));

    let task;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      task = await request(testServer)
        .get(`/api/images/push-tasks/${push.body.data.taskId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      if (task.body.data.status === 'succeeded') break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    expect(task?.body.data.status).toBe('succeeded');
    expect(task?.body.data.logs).toContain('legitimate-v1');
    expect(operationOrchestrator.getOperation(assigned.operationId!)?.status).toBe('succeeded');
    expect(codexTasks).toHaveLength(0);
    expect(kimiTasks).toHaveLength(0);

    const duplicate = waitMessage(zcode.ws, (value) => value.type === 'operation_result_ack');
    zcode.ws.send(JSON.stringify({
      type: 'operation_result',
      operationId: assigned.operationId,
      commandId: assigned.commandId,
      requestHash: assigned.requestHash,
      ok: true,
      result: { logs: ['legitimate-v1'] },
    }));
    expect((await duplicate).ok).toBe(true);
  });

  it('accepts a cached result after reconnecting with the same persistent credential', async () => {
    const environment = store.createDevEnvironment({
      userId: '1', deviceName: `reconnect-${Date.now()}`, ipAddress: '10.0.0.21', associatedTools: [],
    });
    let agent = await connectAgent(environment.id, 'codex');
    const assignedPromise = waitMessage(agent.ws, (value) => value.type === 'operation_assigned');
    const push = await request(testServer)
      .post('/api/images/push-requests')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        sourceImage: 'alpine:3.20', targetProject: '1', targetName: 'reconnect-push',
        targetTag: 'v1', environmentId: environment.id,
      });
    const assigned = await assignedPromise;
    agent.ws.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(operationOrchestrator.getOperation(assigned.operationId!)?.status).toBe('recovery_pending');

    agent = await connectAgent(environment.id, 'codex', agent.token);
    const resultAck = waitMessage(agent.ws, (value) => value.type === 'operation_result_ack');
    agent.ws.send(JSON.stringify({
      type: 'operation_result',
      operationId: assigned.operationId,
      commandId: assigned.commandId,
      requestHash: assigned.requestHash,
      ok: true,
      result: { logs: ['cached-after-reconnect'] },
    }));
    expect((await resultAck).ok).toBe(true);
    expect(operationOrchestrator.getOperation(assigned.operationId!)?.status).toBe('succeeded');

    let task;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      task = await request(testServer)
        .get(`/api/images/push-tasks/${push.body.data.taskId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      if (task.body.data.status === 'succeeded') break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    expect(task?.body.data.logs).toContain('cached-after-reconnect');
  });

  it('does not dispatch an operation when the selected Agent lacks its capability', async () => {
    const environment = store.createDevEnvironment({
      userId: '1', deviceName: `no-capability-${Date.now()}`, ipAddress: '10.0.0.22', associatedTools: [],
    });
    await connectAgent(environment.id, 'zcode', undefined, []);
    const push = await request(testServer)
      .post('/api/images/push-requests')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        sourceImage: 'alpine:3.20', targetProject: '1', targetName: 'missing-capability',
        targetTag: 'v1', environmentId: environment.id,
      });

    let task;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      task = await request(testServer)
        .get(`/api/images/push-tasks/${push.body.data.taskId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      if (task.body.data.status === 'failed') break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    expect(task?.body.data.status).toBe('failed');
    const operationId = task?.body.data.operationId;
    expect(operationOrchestrator.getOperation(operationId)?.status).toBe('waiting_for_agent');
    expect(operationOrchestrator.getOperation(operationId)?.error?.message).toContain('capability missing');
  });
});
