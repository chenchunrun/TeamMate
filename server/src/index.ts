import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { randomBytes } from 'crypto';

// Import routes
import authRoutes from './routes/auth';
import userRoutes from './routes/users';
import environmentRoutes from './routes/environments';
import environmentPublicRoutes from './routes/environmentPublic';
import imageRoutes from './routes/images';
import deploymentRoutes from './routes/deployments';
import monitorRoutes from './routes/monitor';
import permissionRoutes from './routes/permissions';
import harborRoutes from './routes/harbor';
import k8sRoutes from './routes/k8s';
import platformRoutes from './routes/platform';
import { harborService } from './services/harbor';
import { k8sService } from './services/k8s';
import { monitorService } from './services/monitor';
import { imagePushService } from './services/imagePush';
import { store } from './services/store';
import { environmentBindingService } from './services/environmentBinding';
import { canAccessProject } from './services/accessControl';
import { validateSecurityConfiguration } from './services/securityConfig';
import { readinessCache } from './services/readinessCache';
import { requestMetricsService } from './services/requestMetrics';
import type { AuthUser } from './types';

// Import middleware
import { errorHandler } from './middleware/errorHandler';
import { authMiddleware, verifyAccessToken } from './middleware/auth';

const app = express();
validateSecurityConfiguration(process.env);
const server = createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 64 * 1024, perMessageDeflate: false });

const PORT = process.env.PORT || 3001;
const HOST = process.env.HOST || '0.0.0.0';
const ENVIRONMENT_STATUS_SWEEP_INTERVAL_MS = 60 * 1000;
let environmentStatusSweepTimer: NodeJS.Timeout | undefined;

function isAllowedCorsOrigin(origin: string | undefined) {
  const isProduction = process.env.NODE_ENV === 'production';

  // Allow requests without Origin header (e.g., CLI tools, curl) in development
  if (!origin) {
    return !isProduction;
  }

  const configuredOrigins = String(process.env.CORS_ORIGIN || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  // Production: strict whitelist match only
  if (isProduction) {
    return configuredOrigins.includes(origin);
  }

  // Development: allow localhost variations and configured origins
  try {
    const url = new URL(origin);
    if (!['http:', 'https:'].includes(url.protocol)) {
      return false;
    }
    const host = url.hostname;
    // Allow localhost and 127.0.0.1 for dev
    if (host === 'localhost' || host === '127.0.0.1') {
      return true;
    }
    return configuredOrigins.includes(origin);
  } catch {
    return false;
  }
}

// Security middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'"],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'https:'],
    },
  },
  referrerPolicy: { policy: 'no-referrer' },
}));

// Rate limiting (configurable, with safer defaults for dashboard polling /联调)
const rateLimitWindowMs = Number(process.env.API_RATE_LIMIT_WINDOW_MS || 15 * 60 * 1000);
const rateLimitMax = Number(process.env.API_RATE_LIMIT_MAX || 600);
const limiter = rateLimit({
  windowMs: Number.isFinite(rateLimitWindowMs) && rateLimitWindowMs > 0 ? rateLimitWindowMs : 15 * 60 * 1000,
  max: Number.isFinite(rateLimitMax) && rateLimitMax > 0 ? rateLimitMax : 600,
  message: { error: 'Too many requests, please try again later.' },
});
app.use('/api/', limiter);

// Auth endpoint specific rate limiting - stricter limits for sensitive endpoints
const loginLimiter = rateLimit({
  windowMs: Number(process.env.AUTH_LOGIN_RATE_LIMIT_WINDOW_MS || 60 * 1000),
  max: Number(process.env.AUTH_LOGIN_RATE_LIMIT_MAX || 5),
  message: { error: 'Too many login attempts, please try again later.' },
});

const registerLimiter = rateLimit({
  windowMs: Number(process.env.AUTH_REGISTER_RATE_LIMIT_WINDOW_MS || 60 * 1000),
  max: Number(process.env.AUTH_REGISTER_RATE_LIMIT_MAX || 10),
  message: { error: 'Too many registration attempts, please try again later.' },
});

const refreshLimiter = rateLimit({
  windowMs: Number(process.env.AUTH_REFRESH_RATE_LIMIT_WINDOW_MS || 60 * 1000),
  max: Number(process.env.AUTH_REFRESH_RATE_LIMIT_MAX || 3),
  message: { error: 'Too many token refresh attempts, please try again later.' },
});

// CORS configuration
app.use(cors({
  origin: (origin, callback) => {
    if (isAllowedCorsOrigin(origin)) {
      callback(null, true);
      return;
    }
    callback(new Error(`Not allowed by CORS: ${origin}`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));

// Body parsing middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());
app.use(compression());

// Logging middleware - avoid logging Authorization header to prevent JWT leakage
app.use(morgan(':method :url :status :res[content-length] - :response-time ms'));
app.use(requestMetricsService.middleware());

const emitHealth = (req: express.Request, res: express.Response) => {
  res.status(200).json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    version: process.env.npm_package_version || '1.0.0',
  });
};

const emitReady = async (req: express.Request, res: express.Response) => {
  const harborRuntime = harborService.getRuntimeStatus();
  const k8sRuntime = k8sService.getRuntimeStatus();
  const monitorRuntime = monitorService.getRuntimeStatus();
  const imagePushRuntime = imagePushService.getRuntimeStatus();
  const imagePushCheck = await readinessCache.getOrRefresh(
    'image-push-self-check',
    30_000,
    () => imagePushService.runSelfCheck()
  );

  const checks = [
    {
      name: 'harbor',
      status: harborRuntime.configured ? 'ready' : 'failed',
      detail: harborRuntime.configured
        ? `provider=${harborRuntime.provider}`
        : `missing=${harborRuntime.missingConfig.join(',') || '-'}`,
    },
    {
      name: 'k8s',
      status: k8sRuntime.configured ? 'ready' : 'failed',
      detail: k8sRuntime.configured
        ? `provider=${k8sRuntime.provider}, cluster=${k8sRuntime.clusterName}`
        : `missing=${k8sRuntime.missingConfig.join(',') || '-'}, initError=${k8sRuntime.initError || '-'}`,
    },
    {
      name: 'monitor',
      status: monitorRuntime.configured ? 'ready' : 'failed',
      detail: monitorRuntime.configured
        ? `provider=${monitorRuntime.provider}`
        : `missing=${monitorRuntime.missingConfig.join(',') || '-'}`,
    },
    {
      name: 'imagePush',
      status:
        imagePushRuntime.configured && imagePushCheck.status !== 'failed'
          ? 'ready'
          : imagePushCheck.status === 'skipped'
          ? 'warning'
          : 'failed',
      detail: imagePushCheck.details || `provider=${imagePushRuntime.provider}`,
    },
  ];

  const hasFailed = checks.some((item) => item.status === 'failed');
  const hasWarning = checks.some((item) => item.status === 'warning');

  res.status(hasFailed ? 503 : 200).json({
    status: hasFailed ? 'degraded' : hasWarning ? 'warning' : 'ready',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    version: process.env.npm_package_version || '1.0.0',
    checks,
  });
};

// Health check endpoint
app.get('/health', emitHealth);
app.get('/api/health', emitHealth);
app.get('/ready', emitReady);
app.get('/api/ready', emitReady);

// API routes
// Auth routes with specific rate limiting for sensitive endpoints
const authRouter = express.Router();
authRouter.use('/login', loginLimiter);
authRouter.use('/register', registerLimiter);
authRouter.use('/refresh', refreshLimiter);
authRouter.use(authRoutes);
app.use('/api/auth', authRouter);
app.use('/api/environments', environmentPublicRoutes);
app.use('/api/users', authMiddleware, userRoutes);
app.use('/api/environments', authMiddleware, environmentRoutes);
app.use('/api/images', authMiddleware, imageRoutes);
app.use('/api/deployments', authMiddleware, deploymentRoutes);
app.use('/api/monitor', authMiddleware, monitorRoutes);
app.use('/api/permissions', authMiddleware, permissionRoutes);
app.use('/api/harbor', authMiddleware, harborRoutes);
app.use('/api/k8s', authMiddleware, k8sRoutes);
app.use('/api/platform', authMiddleware, platformRoutes);

// WebSocket connection for real-time updates
interface WSClient {
  ws: WebSocket;
  user?: AuthUser;
  subscriptions: Set<string>;
  agentSession?: {
    environmentId: string;
    token: string;
    clientType?: string;
    userAgent?: string;
  };
  authTimer?: NodeJS.Timeout;
  messageWindowStartedAt: number;
  messageCount: number;
}

const clients = new Set<WSClient>();
const PROTECTED_WS_CHANNELS = new Set(['deployment', 'image', 'notification']);
const pendingAgentPushTasks = new Map<
  string,
  {
    resolve: (result: { logs: string[] }) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
    agentClient: WSClient;
    environmentId: string;
    userId: string;
  }
>();

function findAgentClientByEnvironmentId(environmentId: string) {
  for (const client of clients) {
    if (!client.agentSession) {
      continue;
    }
    if (client.agentSession.environmentId !== environmentId) {
      continue;
    }
    if (client.ws.readyState !== WebSocket.OPEN) {
      continue;
    }
    return client;
  }
  return null;
}

function findOnlineAgentClientByUserId(userId: string) {
  const environments = store.getDevEnvironments();
  for (const environment of environments) {
    if (environment.userId !== userId || environment.status !== 'online') {
      continue;
    }
    const client = findAgentClientByEnvironmentId(environment.id);
    if (client) {
      return {
        client,
        environment,
      };
    }
  }
  return null;
}

function parseCookieHeader(header: string | undefined) {
  const cookies = new Map<string, string>();
  if (!header) {
    return cookies;
  }
  header.split(';').forEach((entry) => {
    const [name, ...rest] = entry.trim().split('=');
    if (!name || rest.length === 0) {
      return;
    }
    cookies.set(name, decodeURIComponent(rest.join('=')));
  });
  return cookies;
}

function authenticateClientByCookie(cookieHeader: string | undefined) {
  const cookies = parseCookieHeader(cookieHeader);
  const accessToken = cookies.get('auth_token');
  if (!accessToken) {
    return null;
  }
  return verifyAccessToken(accessToken);
}

function canSubscribe(client: WSClient, channel: string) {
  if (!PROTECTED_WS_CHANNELS.has(channel) || client.agentSession) {
    return false;
  }
  return Boolean(client.user);
}

imagePushService.setAgentPushExecutor((request) => {
  const matched = findOnlineAgentClientByUserId(request.requestedByUserId);
  if (!matched) {
    return Promise.reject(new Error('未找到在线开发机代理，请先在开发机启动 workstation-agent'));
  }

  const commandId = `agent-push-${randomBytes(32).toString('hex')}`;
  const payload = {
    type: 'agent_push_task',
    commandId,
    taskId: request.taskId,
    sourceImage: request.sourceImage,
    targetImage: request.targetImage,
    maxAttempts: request.maxAttempts,
    requestedBy: {
      id: request.requestedByUserId,
      name: request.requestedByName,
    },
  };

  return new Promise<{ logs: string[] }>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingAgentPushTasks.delete(commandId);
      reject(new Error('开发机推送任务超时，请检查 agent 连接状态'));
    }, 15 * 60 * 1000);
    pendingAgentPushTasks.set(commandId, {
      resolve,
      reject,
      timer,
      agentClient: matched.client,
      environmentId: matched.environment.id,
      userId: request.requestedByUserId,
    });

    try {
      matched.client.ws.send(JSON.stringify(payload));
    } catch (error) {
      clearTimeout(timer);
      pendingAgentPushTasks.delete(commandId);
      reject(error instanceof Error ? error : new Error('开发机任务派发失败'));
    }
  });
});

store.setNotificationListener((event) => {
  const notification = 'notification' in event ? event.notification : undefined;
  broadcast('notification', event, {
    projectId: notification?.projectId,
    userId: notification?.userId,
    adminOnly: !notification?.projectId && !notification?.userId,
  });
});

const connectionCounts = new Map<string, number>();

wss.on('connection', (ws, req) => {
  const origin = req.headers.origin;
  const remoteAddress = req.socket.remoteAddress || 'unknown';
  const connectionCount = connectionCounts.get(remoteAddress) || 0;
  if ((origin && !isAllowedCorsOrigin(origin)) || clients.size >= 1000 || connectionCount >= 20) {
    ws.close(1008, 'WebSocket connection is not allowed');
    return;
  }

  const client: WSClient = {
    ws,
    subscriptions: new Set(),
    user: authenticateClientByCookie(req.headers.cookie) || undefined,
    messageWindowStartedAt: Date.now(),
    messageCount: 0,
  };
  clients.add(client);
  connectionCounts.set(remoteAddress, connectionCount + 1);
  client.authTimer = setTimeout(() => {
    if (!client.user && !client.agentSession) ws.close(1008, 'Authentication timeout');
  }, 10_000);

  console.log('WebSocket client connected');

  ws.on('error', () => undefined);

  ws.on('message', (message: string) => {
    const now = Date.now();
    if (now - client.messageWindowStartedAt >= 10_000) {
      client.messageWindowStartedAt = now;
      client.messageCount = 0;
    }
    client.messageCount += 1;
    if (client.messageCount > 60) {
      ws.close(1008, 'Message rate limit exceeded');
      return;
    }
    try {
      const data = JSON.parse(message);

      switch (data.type) {
        case 'subscribe':
          if (Array.isArray(data.channels)) {
            data.channels.forEach((channel: string) => {
              if (typeof channel !== 'string') {
                return;
              }
              if (!canSubscribe(client, channel)) {
                ws.send(JSON.stringify({
                  type: 'subscription_error',
                  channel,
                  error: 'authentication required or channel is not allowed',
                  timestamp: new Date().toISOString(),
                }));
                return;
              }
              client.subscriptions.add(channel);
            });
          }
          break;
        case 'unsubscribe':
          if (Array.isArray(data.channels)) {
            data.channels.forEach((channel: string) => client.subscriptions.delete(channel));
          }
          break;
        case 'auth':
          if (typeof data.token !== 'string' || !data.token.trim()) {
            ws.send(JSON.stringify({
              type: 'auth_result',
              ok: false,
              error: 'token is required',
              timestamp: new Date().toISOString(),
            }));
            break;
          }
          client.user = verifyAccessToken(data.token.trim()) || undefined;
          if (client.user) {
            clearTimeout(client.authTimer);
          } else {
            client.subscriptions.clear();
          }
          ws.send(JSON.stringify({
            type: 'auth_result',
            ok: Boolean(client.user),
            error: client.user ? undefined : 'invalid or expired token',
            data: client.user ? { id: client.user.id, role: client.user.role } : undefined,
            timestamp: new Date().toISOString(),
          }));
          break;
        case 'agent_auth': {
          const environmentId = typeof data.environmentId === 'string' ? data.environmentId : '';
          const token = typeof data.token === 'string' ? data.token : '';
          const userId = typeof data.userId === 'string' ? data.userId : '';
          const ipAddress = typeof data.ipAddress === 'string' ? data.ipAddress : undefined;
          const clientType = typeof data.clientType === 'string' ? data.clientType : undefined;
          const userAgent = typeof data.userAgent === 'string' ? data.userAgent : undefined;

          if (!environmentId || !token) {
            ws.send(
              JSON.stringify({
                type: 'agent_auth_result',
                ok: false,
                error: 'environmentId and token are required',
                timestamp: new Date().toISOString(),
              })
            );
            break;
          }

          try {
            const environment = environmentBindingService.heartbeatViaSession({
              environmentId,
              token,
              ipAddress,
              clientType,
              userAgent,
            });
            // Verify the userId matches the environment's owner
            if (userId && environment.userId !== userId) {
              ws.send(
                JSON.stringify({
                  type: 'agent_auth_result',
                  ok: false,
                  error: 'userId mismatch',
                  timestamp: new Date().toISOString(),
                })
              );
              break;
            }
            client.agentSession = {
              environmentId,
              token,
              clientType,
              userAgent,
            };
            clearTimeout(client.authTimer);
            ws.send(
              JSON.stringify({
                type: 'agent_auth_result',
                ok: true,
                data: {
                  environmentId: environment.id,
                  status: environment.status,
                  deviceName: environment.deviceName,
                },
                timestamp: new Date().toISOString(),
              })
            );
          } catch (error) {
            ws.send(
              JSON.stringify({
                type: 'agent_auth_result',
                ok: false,
                error: error instanceof Error ? error.message : 'agent auth failed',
                timestamp: new Date().toISOString(),
              })
            );
          }
          break;
        }
        case 'agent_ping': {
          if (!client.agentSession) {
            ws.send(
              JSON.stringify({
                type: 'agent_pong',
                ok: false,
                error: 'agent not authenticated',
                timestamp: new Date().toISOString(),
              })
            );
            break;
          }

          const ipAddress = typeof data.ipAddress === 'string' ? data.ipAddress : undefined;
          try {
            const environment = environmentBindingService.heartbeatViaSession({
              environmentId: client.agentSession.environmentId,
              token: client.agentSession.token,
              ipAddress,
              clientType: client.agentSession.clientType,
              userAgent: client.agentSession.userAgent,
            });
            ws.send(
              JSON.stringify({
                type: 'agent_pong',
                ok: true,
                data: {
                  environmentId: environment.id,
                  status: environment.status,
                  at: environment.lastConnected,
                },
                timestamp: new Date().toISOString(),
              })
            );
          } catch (error) {
            ws.send(
              JSON.stringify({
                type: 'agent_pong',
                ok: false,
                error: error instanceof Error ? error.message : 'heartbeat failed',
                timestamp: new Date().toISOString(),
              })
            );
          }
          break;
        }
        case 'agent_push_result': {
          const commandId = typeof data.commandId === 'string' ? data.commandId : '';
          const pending = pendingAgentPushTasks.get(commandId);
          if (!pending) {
            break;
          }
          if (
            pending.agentClient !== client
            || client.agentSession?.environmentId !== pending.environmentId
            || client.ws.readyState !== WebSocket.OPEN
          ) {
            ws.send(JSON.stringify({
              type: 'agent_push_result_error',
              error: 'unauthorized agent result',
              timestamp: new Date().toISOString(),
            }));
            break;
          }
          clearTimeout(pending.timer);
          pendingAgentPushTasks.delete(commandId);
          if (data.ok) {
            const logs = Array.isArray(data.logs)
              ? data.logs.map((item: unknown) => String(item))
              : [];
            pending.resolve({ logs });
          } else {
            const errorMessage =
              typeof data.error === 'string' && data.error.trim()
                ? data.error.trim()
                : '开发机推送失败';
            pending.reject(new Error(errorMessage));
          }
          break;
        }
      }
    } catch (error) {
      console.error('WebSocket message error:', error);
    }
  });

  ws.on('close', () => {
    clearTimeout(client.authTimer);
    clients.delete(client);
    const count = connectionCounts.get(remoteAddress) || 1;
    if (count <= 1) connectionCounts.delete(remoteAddress);
    else connectionCounts.set(remoteAddress, count - 1);
    for (const [commandId, pending] of pendingAgentPushTasks.entries()) {
      if (pending.agentClient === client) {
        clearTimeout(pending.timer);
        pendingAgentPushTasks.delete(commandId);
        pending.reject(new Error('开发机连接已断开'));
      }
    }
    console.log('WebSocket client disconnected');
  });

  // Send initial connection message
  ws.send(JSON.stringify({ type: 'connected', timestamp: new Date().toISOString() }));
});

export interface BroadcastAudience {
  projectId?: string;
  userId?: string;
  adminOnly?: boolean;
}

function canReceiveBroadcast(client: WSClient, audience: BroadcastAudience): boolean {
  if (!client.user || client.agentSession) return false;
  const current = store.getUserById(client.user.id);
  if (!current || current.sessionVersion !== client.user.sessionVersion) return false;
  client.user = {
    id: current.id,
    email: current.email,
    name: current.name,
    role: current.role,
    avatar: current.avatar,
    sessionVersion: current.sessionVersion,
  };
  if (current.role === 'admin') return true;
  if (audience.adminOnly) return false;
  if (audience.userId && current.id !== audience.userId) return false;
  if (audience.projectId && !canAccessProject(client.user, audience.projectId, 'read')) return false;
  return Boolean(audience.userId || audience.projectId);
}

// Broadcast function for real-time updates
export function broadcast(
  channel: string,
  data: any,
  audience: BroadcastAudience = { adminOnly: true }
) {
  const message = JSON.stringify({ channel, data, timestamp: new Date().toISOString() });
  clients.forEach((client) => {
    if (!client.subscriptions.has(channel) || client.ws.readyState !== WebSocket.OPEN) return;
    if (!canSubscribe(client, channel) || !canReceiveBroadcast(client, audience)) return;
    client.ws.send(message);
  });
}

export async function shutdownServer() {
  if (environmentStatusSweepTimer) {
    clearInterval(environmentStatusSweepTimer);
    environmentStatusSweepTimer = undefined;
  }

  clients.forEach((client) => {
    try {
      client.ws.close();
    } catch {
      // Ignore close errors during test teardown.
    }
  });
  clients.clear();
  pendingAgentPushTasks.forEach((pending) => {
    clearTimeout(pending.timer);
    pending.reject(new Error('Server is shutting down'));
  });
  pendingAgentPushTasks.clear();

  await new Promise<void>((resolve) => {
    wss.close(() => {
      server.close(() => resolve());
    });
  });
}

// Error handling middleware
app.use(errorHandler);

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Not Found', path: req.path });
});

// Start server only if not in test mode
if (process.env.NODE_ENV !== 'test') {
  environmentStatusSweepTimer = setInterval(() => {
    const transitions = store.sweepDevEnvironmentStatuses();
    if (transitions.length > 0) {
      console.log(`[environment] status transitions: ${transitions.length}`);
    }
  }, ENVIRONMENT_STATUS_SWEEP_INTERVAL_MS);

  server.listen(Number(PORT), HOST, () => {
    console.log(`🚀 Server running on port ${PORT}`);
    console.log(`📡 WebSocket server ready`);
    console.log(`🏥 Health check: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}/health`);
    console.log(
      `⚙️ Providers: harbor=${harborService.getRuntimeStatus().provider}, k8s=${k8sService.getRuntimeStatus().provider}, monitor=${monitorService.getRuntimeStatus().provider}`
    );
  });
}

export { app, server, wss };
