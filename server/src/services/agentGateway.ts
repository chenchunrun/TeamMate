import WebSocket from 'ws';
import { canAccessProject } from './accessControl';
import { environmentBindingService } from './environmentBinding';
import { operationOrchestrator } from './operations/orchestrator';
import type { Operation } from './operations/types';
import { store } from './store';
import { AGENT_PROTOCOL_VERSION } from './agentRegistry';

interface GatewayClient {
  ws: WebSocket;
  agentSession?: {
    environmentId: string;
    token: string;
    clientType?: string;
    userAgent?: string;
    protocolVersion?: string;
    capabilities?: string[];
  };
  authTimer?: NodeJS.Timeout;
}

export class AgentGateway {
  private readonly sessions = new Map<WebSocket, NonNullable<GatewayClient['agentSession']>>();
  private readonly assignments = new Map<WebSocket, Set<string>>();

  constructor() {
    operationOrchestrator.setDispatcher((operation) => this.dispatch(operation));
  }

  async authenticate(client: GatewayClient, data: Record<string, unknown>): Promise<void> {
    try {
      if (data.protocolVersion !== AGENT_PROTOCOL_VERSION) {
        throw new Error(`Unsupported agent protocol; expected ${AGENT_PROTOCOL_VERSION}`);
      }
      const environmentId = String(data.environmentId || '');
      const token = String(data.token || '');
      if (!environmentId || !token) throw new Error('environmentId and token are required');
      const environment = environmentBindingService.heartbeatViaSession({
        environmentId,
        token,
        ipAddress: typeof data.ipAddress === 'string' ? data.ipAddress : undefined,
        clientType: typeof data.clientType === 'string' ? data.clientType : undefined,
        userAgent: typeof data.userAgent === 'string' ? data.userAgent : undefined,
        protocolVersion: AGENT_PROTOCOL_VERSION,
        capabilities: Array.isArray(data.capabilities) ? data.capabilities.map(String) : undefined,
      });
      if (data.userId && environment.userId !== data.userId) throw new Error('userId mismatch');
      const session = {
        environmentId,
        token,
        clientType: environment.lastHeartbeatClientType,
        userAgent: environment.lastHeartbeatUserAgent,
        protocolVersion: environment.agentProtocolVersion,
        capabilities: environment.agentCapabilities || [],
      };
      client.agentSession = session;
      this.sessions.set(client.ws, session);
      if (client.authTimer) clearTimeout(client.authTimer);
      this.send(client.ws, {
        type: 'agent_auth_result',
        ok: true,
        data: {
          environmentId: environment.id,
          status: environment.status,
          deviceName: environment.deviceName,
          protocolVersion: session.protocolVersion,
          clientType: session.clientType,
          capabilities: session.capabilities,
        },
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      this.send(client.ws, {
        type: 'agent_auth_result',
        ok: false,
        error: error instanceof Error ? error.message : 'agent auth failed',
        timestamp: new Date().toISOString(),
      });
    }
  }

  async ping(client: GatewayClient, data: Record<string, unknown>): Promise<void> {
    const session = client.agentSession;
    if (!session) {
      this.send(client.ws, { type: 'agent_pong', ok: false, error: 'agent not authenticated' });
      return;
    }
    try {
      const environment = environmentBindingService.heartbeatViaSession({
        environmentId: session.environmentId,
        token: session.token,
        ipAddress: typeof data.ipAddress === 'string' ? data.ipAddress : undefined,
        clientType: session.clientType,
        userAgent: session.userAgent,
        protocolVersion: session.protocolVersion,
        capabilities: session.capabilities,
      });
      this.send(client.ws, {
        type: 'agent_pong',
        ok: true,
        data: { environmentId: environment.id, status: environment.status, at: environment.lastConnected },
      });
    } catch (error) {
      this.send(client.ws, {
        type: 'agent_pong', ok: false, error: error instanceof Error ? error.message : 'heartbeat failed',
      });
    }
  }

  async handleOperation(client: GatewayClient, data: Record<string, unknown>): Promise<void> {
    const type = String(data.type || '');
    const operationId = String(data.operationId || '');
    const commandId = String(data.commandId || '');
    try {
      const session = this.requireSession(client);
      const operation = operationOrchestrator.getOperation(operationId);
      if (!operation) throw new Error('Operation not found');
      if (operation.environmentId !== session.environmentId) {
        throw new Error('Operation environment mismatch');
      }
      if (type === 'operation_ack') {
        await operationOrchestrator.acknowledgeOperation({
          id: operationId,
          commandId,
          accepted: data.accepted === true,
          error: typeof data.error === 'string' ? data.error : undefined,
        });
        this.send(client.ws, { type: 'operation_ack_result', ok: true, operationId, commandId });
        return;
      }
      if (type === 'operation_progress') {
        await operationOrchestrator.progressOperation({
          id: operationId,
          commandId,
          detail: typeof data.detail === 'string' ? data.detail : undefined,
        });
        this.send(client.ws, { type: 'operation_progress_result', ok: true, operationId, commandId });
        return;
      }
      if (type !== 'operation_result') return;

      if (data.ok === true) {
        await operationOrchestrator.completeOperation({
          id: operationId,
          commandId,
          requestHash: String(data.requestHash || ''),
          result: data.result && typeof data.result === 'object'
            ? data.result as Record<string, unknown>
            : {},
        });
      } else {
        await operationOrchestrator.failOperation({
          id: operationId,
          commandId,
          error: {
            code: 'agent_execution_failed',
            message: typeof data.error === 'string' ? data.error : 'Agent execution failed',
            retryable: false,
          },
        });
      }
      this.send(client.ws, { type: 'operation_result_ack', ok: true, operationId, commandId });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Operation message failed';
      this.send(client.ws, {
        type: type === 'operation_result' ? 'operation_result_error' : 'operation_message_error',
        ok: false,
        operationId,
        commandId,
        error: message,
      });
    }
  }

  disconnect(client: GatewayClient): void {
    this.sessions.delete(client.ws);
    const operationIds = this.assignments.get(client.ws);
    if (operationIds) {
      for (const operationId of operationIds) operationOrchestrator.disconnectOperation(operationId);
      this.assignments.delete(client.ws);
    }
  }

  private async dispatch(operation: Operation): Promise<void> {
    if (operation.executionTarget !== 'agent') return;
    const environmentId = operation.environmentId;
    if (!environmentId) throw new Error('environmentId is required for Agent operations');
    const environment = store.getDevEnvironmentById(environmentId);
    if (!environment) throw new Error('Agent environment not found');
    const user = store.getUserById(environment.userId);
    if (!user || !canAccessProject(user, operation.projectId, 'write')) {
      throw new Error('Agent project access denied');
    }
    if (environment.status !== 'online') throw new Error('Agent environment is offline');
    if (!environment.agentCapabilities?.includes(operation.type)) {
      throw new Error(`Agent capability missing: ${operation.type}`);
    }
    const client = this.findOnlineClient(environmentId);
    if (!client) throw new Error('Agent environment is not connected');
    const assigned = this.assignments.get(client.ws) || new Set<string>();
    assigned.add(operation.id);
    this.assignments.set(client.ws, assigned);
    this.send(client.ws, {
      type: 'operation_assigned',
      operationId: operation.id,
      commandId: operation.commandId,
      operationType: operation.type,
      request: operation.request,
      requestHash: operation.requestHash,
      attempt: operation.attempt,
      maxAttempts: operation.maxAttempts,
      leaseExpiresAt: operation.leaseExpiresAt,
      protocolVersion: AGENT_PROTOCOL_VERSION,
    });
  }

  private findOnlineClient(environmentId: string): GatewayClient | undefined {
    for (const [ws, session] of this.sessions) {
      if (session.environmentId === environmentId && ws.readyState === WebSocket.OPEN) {
        return { ws, agentSession: session };
      }
    }
    return undefined;
  }

  private requireSession(client: GatewayClient) {
    const session = this.sessions.get(client.ws);
    if (!session || client.ws.readyState !== WebSocket.OPEN) throw new Error('Agent not authenticated');
    return session;
  }

  private send(ws: WebSocket, payload: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
  }
}

export const agentGateway = new AgentGateway();
