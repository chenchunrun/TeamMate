import { v4 as uuidv4 } from 'uuid';
import { platformNodes, runtimeConfig } from '../config/platform';
import bcrypt from 'bcryptjs';
import { existsSync } from 'fs';
import { join } from 'path';
import crypto from 'crypto';
import { loadDocument, saveDocument } from './persistence/documentStore';
import { validatePassword } from './passwordPolicy';

const ALLOWED_AVATAR_DOMAIN = 'api.dicebear.com';

function sanitizeAvatarUrl(url: string | undefined): string {
  // If no avatar provided, use default DiceBear URL
  if (!url) {
    return `https://${ALLOWED_AVATAR_DOMAIN}/7.x/avataaars/svg?seed=default`;
  }
  // Reject data: URLs
  if (url.startsWith('data:')) {
    return `https://${ALLOWED_AVATAR_DOMAIN}/7.x/avataaars/svg?seed=default`;
  }
  try {
    const parsed = new URL(url);
    // Only allow api.dicebear.com domain
    if (parsed.hostname !== ALLOWED_AVATAR_DOMAIN) {
      return `https://${ALLOWED_AVATAR_DOMAIN}/7.x/avataaars/svg?seed=default`;
    }
    return url;
  } catch {
    // Invalid URL, use default
    return `https://${ALLOWED_AVATAR_DOMAIN}/7.x/avataaars/svg?seed=default`;
  }
}

// Local type definitions
interface User {
  id: string;
  name: string;
  email: string;
  password?: string;
  avatar?: string;
  role: 'admin' | 'developer' | 'viewer';
  sessionVersion: number;
  source?: string;
  createdAt: string;
  updatedAt: string;
}

interface TeamProject {
  id: string;
  name: string;
  description: string;
  members: string[];
  namespaces: string[];
  harborProjectId: string;
  createdAt: string;
}

interface DevTool {
  id: string;
  name: string;
  icon: string;
  version?: string;
  configured: boolean;
  configGuide?: string;
}

interface DevEnvironment {
  id: string;
  userId: string;
  deviceName: string;
  ipAddress: string;
  dockerConfigured: boolean;
  harborTrusted: boolean;
  associatedTools: DevTool[];
  lastConnected: string;
  lastHeartbeatTransport?: 'http' | 'ws';
  lastHeartbeatClientType?: string;
  lastHeartbeatUserAgent?: string;
  agentProtocolVersion?: string;
  agentCapabilities?: string[];
  status: 'online' | 'offline';
  createdAt: string;
}

interface Vulnerability {
  critical: number;
  high: number;
  medium: number;
  low: number;
}

interface Image {
  id: string;
  name: string;
  tag: string;
  fullName: string;
  size: number;
  digest: string;
  pushedAt: string;
  pushedBy: string;
  projectId: string;
  vulnerabilities: Vulnerability;
}

interface PortMapping {
  containerPort: number;
  servicePort: number;
  protocol: 'TCP' | 'UDP';
}

interface Deployment {
  id: string;
  name: string;
  namespace: string;
  projectId?: string;
  image: string;
  replicas: number;
  availableReplicas: number;
  ports: PortMapping[];
  ingressEnabled: boolean;
  ingressHost?: string;
  status: 'running' | 'pending' | 'failed' | 'stopped';
  createdAt: string;
  updatedAt: string;
  labels: Record<string, string>;
  env: Record<string, string>;
  envSecrets?: Array<{
    envName: string;
    secretName: string;
    secretKey: string;
  }>;
  createdBy: string;
  persistence?: {
    enabled: boolean;
    pvcName: string;
    mountPath: string;
    size: string;
    storageClassName?: string;
    accessMode?: 'ReadWriteOnce' | 'ReadWriteMany' | 'ReadOnlyMany';
  };
}

interface ActivityLog {
  id: string;
  userId: string;
  userName: string;
  action: string;
  resource: string;
  resourceId: string;
  details: string;
  timestamp: string;
  type: 'info' | 'success' | 'warning' | 'error';
}

interface ActivityLogFilters {
  resource?: string;
  resourceId?: string;
  type?: ActivityLog['type'];
  from?: string;
  to?: string;
  userId?: string;
}

interface Notification {
  id: string;
  title: string;
  message: string;
  hint?: string;
  type: 'info' | 'success' | 'warning' | 'error';
  timestamp: string;
  read: boolean;
  projectId?: string;
  userId?: string;
  targetModule?: string;
  targetResourceId?: string;
}

type NotificationEvent =
  | { type: 'created'; notification: Notification }
  | { type: 'updated'; notification: Notification }
  | { type: 'cleared' };

interface HarborProject {
  id: string;
  name: string;
  public: boolean;
  repoCount: number;
  creationTime: string;
}

interface MetricValue {
  current: number;
  total: number;
  unit: string;
}

interface K8sNode {
  name: string;
  role: 'master' | 'worker';
  status: 'Ready' | 'NotReady';
  cpu: MetricValue;
  memory: MetricValue;
  pods: number;
  version: string;
}

interface K8sCluster {
  name: string;
  version: string;
  nodes: K8sNode[];
  totalPods: number;
  totalServices: number;
  totalIngresses: number;
}

interface PodStatus {
  name: string;
  status: 'Running' | 'Pending' | 'Failed' | 'Succeeded' | 'Unknown';
  restarts: number;
  age: string;
  node: string;
  cpu: MetricValue;
  memory: MetricValue;
}

interface DataPoint {
  timestamp: string;
  value: number;
}

interface AppMetrics {
  deploymentId: string;
  timestamp: string;
  cpu: {
    usage: number;
    limit: number;
    history: DataPoint[];
  };
  memory: {
    usage: number;
    limit: number;
    history: DataPoint[];
  };
  network: {
    ingress: number;
    egress: number;
    history: DataPoint[];
  };
  pods: PodStatus[];
}

interface EnvironmentStatusTransition {
  id: string;
  deviceName: string;
  userId: string;
  previousStatus: 'online' | 'offline';
  status: 'online' | 'offline';
  lastConnected: string;
}

interface AuditDigestAlertState {
  alertId: string;
  fingerprint: string;
  handledAt: string;
  handledBy: {
    id: string;
    name: string;
  };
}

type DataStoreSnapshot = {
  version: 1;
  users: User[];
  teamProjects: TeamProject[];
  devEnvironments: DevEnvironment[];
  images: Image[];
  deployments: Deployment[];
  activityLogs: ActivityLog[];
  notifications: Notification[];
  harborProjects: HarborProject[];
  auditDigestAlertStates: AuditDigestAlertState[];
};

const storePersistenceEnabled =
  process.env.STORE_PERSISTENCE !== 'false' && process.env.NODE_ENV !== 'test';

const resolveDefaultStoreStateFile = () => {
  if (process.env.STORE_STATE_FILE) {
    return process.env.STORE_STATE_FILE;
  }

  const cwd = process.cwd();
  const cwdState = join(cwd, '.runtime', 'store-state.json');
  const parentState = join(cwd, '..', '.runtime', 'store-state.json');

  // Keep using existing state file if one already exists to avoid accidental split state.
  if (existsSync(cwdState)) {
    return cwdState;
  }
  if (existsSync(parentState)) {
    return parentState;
  }

  // Default to workspace-root runtime path when backend is started from ./server.
  const fromServerDir = /(?:^|[\\/])server$/.test(cwd);
  return fromServerDir ? parentState : cwdState;
};

const storePersistenceFile = resolveDefaultStoreStateFile();

export function assertDemoUsersAllowed(nodeEnv: string | undefined, enableDemoUsers: string | undefined): void {
  if (nodeEnv === 'production' && enableDemoUsers === 'true') {
    throw new Error('Demo users must not be enabled in production');
  }
}

function shouldSeedDemoUsers() {
  assertDemoUsersAllowed(process.env.NODE_ENV, process.env.ENABLE_DEMO_USERS);
  if (process.env.NODE_ENV === 'test') {
    return true;
  }
  return process.env.ENABLE_DEMO_USERS === 'true';
}

function buildBootstrapUsers() {
  if (shouldSeedDemoUsers()) {
    const demoPassword = process.env.DEMO_USER_PASSWORD || 'demo123';
    const demoPasswordHash = bcrypt.hashSync(demoPassword, 10);
    return [
      { id: '1', name: '张三', email: 'zhangsan@company.com', password: demoPasswordHash, avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=zhangsan', role: 'admin', sessionVersion: 0, createdAt: '2024-01-15T08:00:00Z', updatedAt: '2024-01-15T08:00:00Z' },
      { id: '2', name: '李四', email: 'lisi@company.com', password: demoPasswordHash, avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=lisi', role: 'developer', sessionVersion: 0, createdAt: '2024-02-20T10:30:00Z', updatedAt: '2024-02-20T10:30:00Z' },
      { id: '3', name: '王五', email: 'wangwu@company.com', password: demoPasswordHash, avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=wangwu', role: 'developer', sessionVersion: 0, createdAt: '2024-03-10T14:15:00Z', updatedAt: '2024-03-10T14:15:00Z' },
      { id: '4', name: '赵六', email: 'zhaoliu@company.com', password: demoPasswordHash, avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=zhaoliu', role: 'viewer', sessionVersion: 0, createdAt: '2024-04-05T09:45:00Z', updatedAt: '2024-04-05T09:45:00Z' },
    ] satisfies User[];
  }

  const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!email || !password) {
    return [];
  }

  const name = process.env.BOOTSTRAP_ADMIN_NAME?.trim() || 'Platform Admin';
  const now = new Date().toISOString();
  return [
    {
      id: '1',
      name,
      email,
      password: bcrypt.hashSync(validatePassword(password), 10),
      avatar: `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(email)}`,
      role: 'admin',
      sessionVersion: 0,
      createdAt: now,
      updatedAt: now,
    },
  ] satisfies User[];
}

const SENSITIVE_DEPLOYMENT_ENV_KEYS = new Set([
  'DB_PASSWORD',
  'MYSQL_PASSWORD',
  'MYSQL_ROOT_PASSWORD',
  'POSTGRES_PASSWORD',
  'REDIS_PASSWORD',
]);

function inferSecretKeyFromEnvName(envName: string) {
  switch (envName) {
    case 'DB_PASSWORD':
      return 'db-password';
    case 'MYSQL_ROOT_PASSWORD':
      return 'root-password';
    case 'REDIS_PASSWORD':
      return 'redis-password';
    default:
      return 'password';
  }
}

function sanitizeDeploymentSecrets(deployment: Deployment) {
  const env = { ...(deployment.env || {}) };
  const envSecrets = [...(deployment.envSecrets || [])];
  const knownSecretKeys = new Set(envSecrets.map((item) => item.envName));
  let changed = false;

  for (const [key, value] of Object.entries(env)) {
    if (!SENSITIVE_DEPLOYMENT_ENV_KEYS.has(key) || typeof value !== 'string' || !value.length) {
      continue;
    }
    if (!knownSecretKeys.has(key)) {
      envSecrets.push({
        envName: key,
        secretName: `${deployment.name}-credentials`,
        secretKey: inferSecretKeyFromEnvName(key),
      });
      knownSecretKeys.add(key);
    }
    delete env[key];
    changed = true;
  }

  if (!changed && envSecrets.length === (deployment.envSecrets || []).length) {
    return { deployment, changed: false };
  }

  return {
    deployment: {
      ...deployment,
      env,
      envSecrets,
    },
    changed: true,
  };
}

const E2E_EMAIL_PATTERN = /^(?:invite-e2e-|closed-loop-)/i;

export function isE2eEmail(email: string | undefined): boolean {
  return Boolean(email && E2E_EMAIL_PATTERN.test(email));
}

// Mock data store
class DataStore {
  private users: User[] = [];
  private teamProjects: TeamProject[] = [];
  private devEnvironments: DevEnvironment[] = [];
  private images: Image[] = [];
  private deployments: Deployment[] = [];
  private activityLogs: ActivityLog[] = [];
  private notifications: Notification[] = [];
  private harborProjects: HarborProject[] = [];
  private k8sCluster: K8sCluster;
  private auditDigestAlertStates: Map<string, AuditDigestAlertState> = new Map();
  private persistTimer: NodeJS.Timeout | undefined;
  private notificationListener?: (event: NotificationEvent) => void;

  constructor() {
    // Initialize K8s cluster first
    const k8sNodes: K8sNode[] = platformNodes.map((node, index) => ({
      name: node.name,
      role: node.role,
      status: 'Ready',
      cpu: node.role === 'master'
        ? { current: 1200, total: 4000, unit: 'm' }
        : { current: [2800, 3200, 1500][index - 1] || 2000, total: 8000, unit: 'm' },
      memory: node.role === 'master'
        ? { current: 4, total: 16, unit: 'Gi' }
        : { current: [12, 18, 8][index - 1] || 8, total: 32, unit: 'Gi' },
      pods: node.role === 'master' ? 15 : [25, 22, 18][index - 1] || 10,
      version: runtimeConfig.clusterVersion,
    }));

    this.k8sCluster = {
      name: runtimeConfig.clusterName,
      version: runtimeConfig.clusterVersion,
      nodes: k8sNodes,
      totalPods: 80,
      totalServices: 25,
      totalIngresses: 12,
    };

    // Initialize users
    this.users = buildBootstrapUsers();

    // Initialize team projects
    this.teamProjects = [
      { id: '1', name: 'AI平台组', description: '负责AI模型训练与推理平台开发', members: ['1', '2', '3'], namespaces: ['production', 'staging', 'ai-platform', 'training'], harborProjectId: 'ai-platform', createdAt: '2024-01-15T08:00:00Z' },
      { id: '2', name: '数据科学组', description: '数据分析与机器学习项目', members: ['1', '2', '3'], namespaces: ['data-science'], harborProjectId: 'data-science', createdAt: '2024-02-01T10:00:00Z' },
    ];

    // Initialize dev environments (empty by default, must be registered via binding flow)
    this.devEnvironments = [];

    // Initialize images
    this.images = [
      { id: '1', name: 'ai-model-server', tag: 'v2.1.0', fullName: `${runtimeConfig.harborEndpoint}/ai-platform/ai-model-server:v2.1.0`, size: 2.4 * 1024 * 1024 * 1024, digest: 'sha256:abc123def456', pushedAt: new Date().toISOString(), pushedBy: '张三', projectId: '1', vulnerabilities: { critical: 0, high: 2, medium: 5, low: 12 } },
      { id: '2', name: 'data-pipeline', tag: 'v1.5.2', fullName: `${runtimeConfig.harborEndpoint}/data-science/data-pipeline:v1.5.2`, size: 1.8 * 1024 * 1024 * 1024, digest: 'sha256:xyz789uvw012', pushedAt: new Date(Date.now() - 86400000).toISOString(), pushedBy: '李四', projectId: '2', vulnerabilities: { critical: 0, high: 1, medium: 3, low: 8 } },
      { id: '3', name: 'jupyter-gpu', tag: 'cuda12.1', fullName: `${runtimeConfig.harborEndpoint}/ai-platform/jupyter-gpu:cuda12.1`, size: 8.5 * 1024 * 1024 * 1024, digest: 'sha256:gpu456cuda789', pushedAt: new Date(Date.now() - 172800000).toISOString(), pushedBy: '王五', projectId: '1', vulnerabilities: { critical: 0, high: 0, medium: 2, low: 6 } },
      { id: '4', name: 'ml-training', tag: 'latest', fullName: `${runtimeConfig.harborEndpoint}/ai-platform/ml-training:latest`, size: 5.2 * 1024 * 1024 * 1024, digest: 'sha256:mltrain789', pushedAt: new Date(Date.now() - 259200000).toISOString(), pushedBy: '张三', projectId: '1', vulnerabilities: { critical: 0, high: 3, medium: 7, low: 15 } },
      { id: '5', name: 'inference-api', tag: 'v3.0.0', fullName: `${runtimeConfig.harborEndpoint}/ai-platform/inference-api:v3.0.0`, size: 1.2 * 1024 * 1024 * 1024, digest: 'sha256:inference321', pushedAt: new Date(Date.now() - 345600000).toISOString(), pushedBy: '李四', projectId: '1', vulnerabilities: { critical: 0, high: 0, medium: 1, low: 4 } },
    ];

    // Initialize deployments
    this.deployments = [
      { id: '1', name: 'ai-model-prod', namespace: 'production', image: `${runtimeConfig.harborEndpoint}/ai-platform/ai-model-server:v2.1.0`, replicas: 3, availableReplicas: 3, ports: [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' }], ingressEnabled: true, ingressHost: `ai-api.${runtimeConfig.ingressDomain}`, status: 'running', createdAt: '2024-12-10T09:00:00Z', updatedAt: new Date().toISOString(), labels: { app: 'ai-model', env: 'production' }, env: { MODEL_PATH: '/models' }, createdBy: '1' },
      { id: '2', name: 'data-pipeline-worker', namespace: 'data-science', image: `${runtimeConfig.harborEndpoint}/data-science/data-pipeline:v1.5.2`, replicas: 2, availableReplicas: 2, ports: [{ containerPort: 8080, servicePort: 8080, protocol: 'TCP' }], ingressEnabled: false, status: 'running', createdAt: '2024-12-12T14:30:00Z', updatedAt: new Date(Date.now() - 86400000).toISOString(), labels: { app: 'data-pipeline' }, env: { DB_HOST: 'postgres' }, createdBy: '2' },
      { id: '3', name: 'jupyter-hub', namespace: 'ai-platform', image: `${runtimeConfig.harborEndpoint}/ai-platform/jupyter-gpu:cuda12.1`, replicas: 1, availableReplicas: 1, ports: [{ containerPort: 8888, servicePort: 8888, protocol: 'TCP' }], ingressEnabled: true, ingressHost: `jupyter.${runtimeConfig.ingressDomain}`, status: 'running', createdAt: '2024-12-08T10:00:00Z', updatedAt: new Date(Date.now() - 172800000).toISOString(), labels: { app: 'jupyter' }, env: { JUPYTER_ENABLE_LAB: 'yes' }, createdBy: '3' },
      { id: '4', name: 'ml-training-job', namespace: 'training', image: `${runtimeConfig.harborEndpoint}/ai-platform/ml-training:latest`, replicas: 0, availableReplicas: 0, ports: [{ containerPort: 8080, servicePort: 8080, protocol: 'TCP' }], ingressEnabled: false, status: 'stopped', createdAt: '2024-12-15T08:00:00Z', updatedAt: new Date(Date.now() - 259200000).toISOString(), labels: { app: 'ml-training' }, env: { EPOCHS: '100' }, createdBy: '1' },
      { id: '5', name: 'inference-api-staging', namespace: 'staging', image: `${runtimeConfig.harborEndpoint}/ai-platform/inference-api:v3.0.0`, replicas: 1, availableReplicas: 0, ports: [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' }], ingressEnabled: true, ingressHost: `ai-api-staging.${runtimeConfig.ingressDomain}`, status: 'pending', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), labels: { app: 'inference-api' }, env: { LOG_LEVEL: 'debug' }, createdBy: '2' },
    ];

    // Initialize activity logs
    this.activityLogs = [
      { id: '1', userId: '1', userName: '张三', action: '推送镜像', resource: '镜像', resourceId: '1', details: '推送镜像 ai-model-server:v2.1.0 到 Harbor', timestamp: new Date().toISOString(), type: 'success' },
      { id: '2', userId: '1', userName: '张三', action: '部署应用', resource: '部署', resourceId: '1', details: '更新部署 ai-model-prod 到 v2.1.0', timestamp: new Date().toISOString(), type: 'success' },
      { id: '3', userId: '2', userName: '李四', action: '推送镜像', resource: '镜像', resourceId: '2', details: '推送镜像 data-pipeline:v1.5.2 到 Harbor', timestamp: new Date(Date.now() - 86400000).toISOString(), type: 'success' },
    ];

    // Initialize notifications
    this.notifications = [
      { id: '1', title: '部署成功', message: 'ai-model-prod 已成功更新到 v2.1.0', type: 'success', timestamp: new Date().toISOString(), read: false, targetModule: 'deployments', targetResourceId: '1' },
      { id: '2', title: '镜像推送完成', message: 'ai-model-server:v2.1.0 已推送到 Harbor', type: 'info', timestamp: new Date().toISOString(), read: false },
      { id: '3', title: 'Pod 重启警告', message: 'ai-model-prod-xxx 已重启 1 次', type: 'warning', timestamp: new Date(Date.now() - 86400000).toISOString(), read: true, targetModule: 'deployments', targetResourceId: '1' },
      { id: '4', title: '新部署待处理', message: 'inference-api-staging 正在等待资源', type: 'info', timestamp: new Date().toISOString(), read: false, targetModule: 'deployments', targetResourceId: '5' },
    ];

    // Initialize Harbor projects
    this.harborProjects = [
      { id: '1', name: 'ai-platform', public: false, repoCount: 12, creationTime: '2024-01-15T08:00:00Z' },
      { id: '2', name: 'data-science', public: false, repoCount: 8, creationTime: '2024-02-01T10:00:00Z' },
      { id: '3', name: 'library', public: true, repoCount: 25, creationTime: '2023-12-01T00:00:00Z' },
    ];

    this.loadFromDisk();
  }

  private buildSnapshot(): DataStoreSnapshot {
    return {
      version: 1,
      users: this.users,
      teamProjects: this.teamProjects,
      devEnvironments: this.devEnvironments,
      images: this.images,
      deployments: this.deployments,
      activityLogs: this.activityLogs,
      notifications: this.notifications,
      harborProjects: this.harborProjects,
      auditDigestAlertStates: Array.from(this.auditDigestAlertStates.values()),
    };
  }

  private loadFromDisk() {
    if (!storePersistenceEnabled) {
      return;
    }
    const raw = loadDocument('store-state', storePersistenceFile);
    if (raw === null) {
      return;
    }
    try {
      const snapshot = JSON.parse(raw) as Partial<DataStoreSnapshot>;
      if (!snapshot || snapshot.version !== 1) {
        return;
      }
      let sanitizedDeploymentSnapshot = false;
      if (Array.isArray(snapshot.users)) this.users = snapshot.users.map((user) => ({ ...user, sessionVersion: user.sessionVersion ?? 0 }));
      if (Array.isArray(snapshot.teamProjects)) this.teamProjects = snapshot.teamProjects.map((project) => ({ ...project, namespaces: project.namespaces ?? [] }));
      if (Array.isArray(snapshot.devEnvironments)) this.devEnvironments = snapshot.devEnvironments;
      if (Array.isArray(snapshot.images)) this.images = snapshot.images;
      if (Array.isArray(snapshot.deployments)) {
        this.deployments = snapshot.deployments.map((item) => {
          const sanitized = sanitizeDeploymentSecrets(item as Deployment);
          if (sanitized.changed) {
            sanitizedDeploymentSnapshot = true;
          }
          return sanitized.deployment;
        });
      }
      if (Array.isArray(snapshot.activityLogs)) this.activityLogs = snapshot.activityLogs;
      if (Array.isArray(snapshot.notifications)) this.notifications = snapshot.notifications;
      if (Array.isArray(snapshot.harborProjects)) this.harborProjects = snapshot.harborProjects;
      if (Array.isArray(snapshot.auditDigestAlertStates)) {
        this.auditDigestAlertStates = new Map(
          snapshot.auditDigestAlertStates
            .filter((item) => Boolean(item?.alertId))
            .map((item) => [item.alertId, item] as const)
        );
      }
      if (sanitizedDeploymentSnapshot) {
        this.persistToDisk();
      }
    } catch (error) {
      console.error('Failed to load store state:', error);
    }
  }

  private persistToDisk() {
    if (!storePersistenceEnabled) return;
    try {
      saveDocument('store-state', JSON.stringify(this.buildSnapshot(), null, 2), storePersistenceFile);
    } catch (error) {
      console.error('Failed to persist store state:', error);
    }
  }

  private schedulePersist() {
    if (!storePersistenceEnabled) return;
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
    }
    this.persistTimer = setTimeout(() => {
      this.persistToDisk();
      this.persistTimer = undefined;
    }, 50);
  }

  // User methods
  getUsers(): User[] {
    return this.users.map(u => ({ ...u }));
  }

  getUserById(id: string): User | undefined {
    const user = this.users.find(u => u.id === id);
    return user ? { ...user } : undefined;
  }

  getUserByEmail(email: string): User | undefined {
    return this.users.find(u => u.email === email);
  }

  updateUser(id: string, data: Partial<User>): User | undefined {
    const index = this.users.findIndex(u => u.id === id);
    if (index === -1) return undefined;
    // Sanitize avatar URL to whitelist only api.dicebear.com
    if (data.avatar !== undefined) {
      data.avatar = sanitizeAvatarUrl(data.avatar);
    }
    const sessionChanged = (data.role !== undefined && data.role !== this.users[index].role) || data.password !== undefined;
    this.users[index] = {
      ...this.users[index],
      ...data,
      sessionVersion: sessionChanged ? this.users[index].sessionVersion + 1 : this.users[index].sessionVersion,
      updatedAt: new Date().toISOString(),
    };
    this.schedulePersist();
    return { ...this.users[index] };
  }

  createUser(data: Partial<User>): User {
    const user: User = {
      id: uuidv4(),
      name: data.name || '',
      email: data.email || '',
      password: data.password,
      avatar: sanitizeAvatarUrl(data.avatar) || `https://api.dicebear.com/7.x/avataaars/svg?seed=${data.name}`,
      role: data.role || 'viewer',
      sessionVersion: 0,
      ...(data.source || isE2eEmail(data.email) ? { source: data.source || 'e2e' } : {}),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.users.push(user);
    this.schedulePersist();
    return { ...user };
  }

  deleteUser(id: string): User | undefined {
    const index = this.users.findIndex(u => u.id === id);
    if (index === -1) return undefined;
    const [deleted] = this.users.splice(index, 1);
    this.teamProjects = this.teamProjects.map((project) => ({
      ...project,
      members: project.members.filter((memberId) => memberId !== id),
    }));
    this.schedulePersist();
    return { ...deleted };
  }

  // Team project methods
  getTeamProjects(): TeamProject[] {
    return this.teamProjects;
  }

  getTeamProjectById(id: string): TeamProject | undefined {
    return this.teamProjects.find(p => p.id === id);
  }

  createTeamProject(data: {
    name: string;
    description?: string;
    harborProjectId: string;
    namespaces?: string[];
    members?: string[];
  }): TeamProject {
    const project: TeamProject = {
      id: uuidv4(),
      name: data.name,
      description: data.description || '',
      members: data.members || [],
      namespaces: data.namespaces || [],
      harborProjectId: data.harborProjectId,
      createdAt: new Date().toISOString(),
    };
    this.teamProjects.push(project);
    this.schedulePersist();
    return { ...project };
  }

  deleteTeamProject(projectId: string): TeamProject | undefined {
    const index = this.teamProjects.findIndex((project) => project.id === projectId);
    if (index === -1) return undefined;
    const [deleted] = this.teamProjects.splice(index, 1);
    this.schedulePersist();
    return { ...deleted };
  }

  addUserToTeamProject(projectId: string, userId: string): TeamProject | undefined {
    const index = this.teamProjects.findIndex(p => p.id === projectId);
    if (index === -1) return undefined;
    const members = new Set(this.teamProjects[index].members);
    members.add(userId);
    this.teamProjects[index] = {
      ...this.teamProjects[index],
      members: Array.from(members),
    };
    this.schedulePersist();
    return { ...this.teamProjects[index] };
  }

  removeUserFromTeamProject(projectId: string, userId: string): TeamProject | undefined {
    const index = this.teamProjects.findIndex(p => p.id === projectId);
    if (index === -1) return undefined;
    this.teamProjects[index] = {
      ...this.teamProjects[index],
      members: this.teamProjects[index].members.filter((memberId) => memberId !== userId),
    };
    this.schedulePersist();
    return { ...this.teamProjects[index] };
  }

  // Dev environment methods
  getDevEnvironments(): DevEnvironment[] {
    return this.devEnvironments.map((environment) => this.withDerivedEnvironmentStatus(environment));
  }

  getDevEnvironmentById(id: string): DevEnvironment | undefined {
    const environment = this.devEnvironments.find(e => e.id === id);
    return environment ? this.withDerivedEnvironmentStatus(environment) : undefined;
  }

  createDevEnvironment(data: Partial<DevEnvironment>): DevEnvironment {
    const env: DevEnvironment = {
      id: uuidv4(),
      userId: data.userId || '',
      deviceName: data.deviceName || '',
      ipAddress: data.ipAddress || '',
      dockerConfigured: data.dockerConfigured || false,
      harborTrusted: data.harborTrusted || false,
      associatedTools: data.associatedTools || [],
      lastConnected: new Date().toISOString(),
      status: 'online',
      createdAt: new Date().toISOString(),
    };
    this.devEnvironments.push(env);
    this.schedulePersist();
    return env;
  }

  updateDevEnvironment(id: string, data: Partial<DevEnvironment>): DevEnvironment | undefined {
    const index = this.devEnvironments.findIndex(e => e.id === id);
    if (index === -1) return undefined;
    this.devEnvironments[index] = { ...this.devEnvironments[index], ...data };
    this.schedulePersist();
    return this.withDerivedEnvironmentStatus(this.devEnvironments[index]);
  }

  deleteDevEnvironment(id: string): DevEnvironment | undefined {
    const index = this.devEnvironments.findIndex((environment) => environment.id === id);
    if (index === -1) return undefined;
    const [deleted] = this.devEnvironments.splice(index, 1);
    this.schedulePersist();
    return this.withDerivedEnvironmentStatus(deleted);
  }

  sweepDevEnvironmentStatuses(offlineThresholdMs: number = 1000 * 60 * 5): EnvironmentStatusTransition[] {
    const transitions: EnvironmentStatusTransition[] = [];
    const now = Date.now();

    this.devEnvironments = this.devEnvironments.map((environment) => {
      const lastConnectedAt = new Date(environment.lastConnected).getTime();
      const nextStatus: 'online' | 'offline' =
        Number.isFinite(lastConnectedAt) && now - lastConnectedAt < offlineThresholdMs ? 'online' : 'offline';

      if (nextStatus === environment.status) {
        return environment;
      }

      transitions.push({
        id: environment.id,
        deviceName: environment.deviceName,
        userId: environment.userId,
        previousStatus: environment.status,
        status: nextStatus,
        lastConnected: environment.lastConnected,
      });

      return {
        ...environment,
        status: nextStatus,
      };
    });

    transitions.forEach((transition) => {
      if (transition.status !== 'offline') {
        return;
      }

      const user = this.users.find((item) => item.id === transition.userId);
      const userName = user?.name || '系统';

      this.addActivityLog({
        userId: transition.userId,
        userName,
        action: '环境离线',
        resource: '环境',
        resourceId: transition.id,
        details: `开发环境 ${transition.deviceName} 心跳超时，已自动标记为离线`,
        type: 'warning',
      });

      this.addNotification({
        id: uuidv4(),
        title: '开发环境离线',
        message: `${transition.deviceName} 心跳超时，已自动标记离线`,
        type: 'warning',
        targetModule: 'environment',
        targetResourceId: transition.id,
      });
    });

    return transitions;
  }

  private withDerivedEnvironmentStatus(environment: DevEnvironment): DevEnvironment {
    const lastConnectedAt = new Date(environment.lastConnected).getTime();
    const isOnline = Date.now() - lastConnectedAt < 1000 * 60 * 5;
    return {
      ...environment,
      status: isOnline ? 'online' : 'offline',
    };
  }

  // Image methods
  getImages(): Image[] {
    return this.images;
  }

  getImageById(id: string): Image | undefined {
    return this.images.find(i => i.id === id);
  }

  createImage(data: Partial<Image>): Image {
    const image: Image = {
      id: uuidv4(),
      name: data.name || '',
      tag: data.tag || '',
      fullName: data.fullName || '',
      size: data.size || 0,
      digest: data.digest || '',
      pushedAt: new Date().toISOString(),
      pushedBy: data.pushedBy || '',
      projectId: data.projectId || '',
      vulnerabilities: data.vulnerabilities || { critical: 0, high: 0, medium: 0, low: 0 },
    };
    this.images.unshift(image);
    this.schedulePersist();
    return image;
  }

  deleteImage(id: string): boolean {
    const index = this.images.findIndex(i => i.id === id);
    if (index === -1) return false;
    this.images.splice(index, 1);
    this.schedulePersist();
    return true;
  }

  // Deployment methods
  getDeployments(): Deployment[] {
    return this.deployments;
  }

  getDeploymentById(id: string): Deployment | undefined {
    return this.deployments.find(d => d.id === id);
  }

  createDeployment(data: Partial<Deployment>): Deployment {
    const deployment: Deployment = {
      id: uuidv4(),
      name: data.name || '',
      namespace: data.namespace || 'default',
      projectId: data.projectId,
      image: data.image || '',
      replicas: data.replicas || 1,
      availableReplicas: 0,
      ports: data.ports || [],
      ingressEnabled: data.ingressEnabled || false,
      ingressHost: data.ingressHost,
      status: 'pending',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      labels: data.labels || {},
      env: data.env || {},
      envSecrets: data.envSecrets || [],
      createdBy: data.createdBy || '',
      persistence: data.persistence,
    };
    this.deployments.unshift(deployment);
    this.schedulePersist();
    return deployment;
  }

  updateDeployment(id: string, data: Partial<Deployment>): Deployment | undefined {
    const index = this.deployments.findIndex(d => d.id === id);
    if (index === -1) return undefined;
    this.deployments[index] = { ...this.deployments[index], ...data, updatedAt: new Date().toISOString() };
    this.schedulePersist();
    return this.deployments[index];
  }

  deleteDeployment(id: string): boolean {
    const index = this.deployments.findIndex(d => d.id === id);
    if (index === -1) return false;
    this.deployments.splice(index, 1);
    this.schedulePersist();
    return true;
  }

  // Activity log methods
  getActivityLogs(limit: number = 20, filters: ActivityLogFilters = {}): ActivityLog[] {
    const fromTs = filters.from ? new Date(filters.from).getTime() : undefined;
    const toTs = filters.to ? new Date(filters.to).getTime() : undefined;
    return this.activityLogs
      .filter((log) => {
        if (filters.resource && log.resource !== filters.resource) return false;
        if (filters.resourceId && log.resourceId !== filters.resourceId) return false;
        if (filters.type && log.type !== filters.type) return false;
        if (filters.userId && log.userId !== filters.userId) return false;
        const ts = new Date(log.timestamp).getTime();
        if (Number.isFinite(fromTs) && ts < (fromTs as number)) return false;
        if (Number.isFinite(toTs) && ts > (toTs as number)) return false;
        return true;
      })
      .slice(0, limit);
  }

  addActivityLog(log: Partial<ActivityLog>): ActivityLog {
    const activity: ActivityLog = {
      id: uuidv4(),
      userId: log.userId || '',
      userName: log.userName || '',
      action: log.action || '',
      resource: log.resource || '',
      resourceId: log.resourceId || '',
      details: log.details || '',
      timestamp: new Date().toISOString(),
      type: log.type || 'info',
    };
    this.activityLogs.unshift(activity);
    this.schedulePersist();
    return activity;
  }

  // Notification methods
  getNotifications(): Notification[] {
    return this.notifications;
  }

  addNotification(notification: {
    id?: string;
    title: string;
    message: string;
    hint?: string;
    type?: 'info' | 'success' | 'warning' | 'error';
    projectId?: string;
    userId?: string;
    targetModule?: string;
    targetResourceId?: string;
  }): Notification {
    const next: Notification = {
      id: notification.id || uuidv4(),
      title: notification.title,
      message: notification.message,
      hint: notification.hint,
      type: notification.type || 'info',
      timestamp: new Date().toISOString(),
      read: false,
      projectId: notification.projectId,
      userId: notification.userId,
      targetModule: notification.targetModule,
      targetResourceId: notification.targetResourceId,
    };
    this.notifications.unshift(next);
    this.schedulePersist();
    this.notificationListener?.({ type: 'created', notification: next });
    return next;
  }

  markNotificationAsRead(id: string): boolean {
    const notification = this.notifications.find(n => n.id === id);
    if (!notification) return false;
    notification.read = true;
    this.schedulePersist();
    this.notificationListener?.({ type: 'updated', notification });
    return true;
  }

  clearNotifications(): void {
    this.notifications = [];
    this.schedulePersist();
    this.notificationListener?.({ type: 'cleared' });
  }

  setNotificationListener(listener: ((event: NotificationEvent) => void) | undefined) {
    this.notificationListener = listener;
  }

  getAuditDigestAlertState(alertId: string): AuditDigestAlertState | undefined {
    const state = this.auditDigestAlertStates.get(alertId);
    if (!state) {
      return undefined;
    }
    return {
      ...state,
      handledBy: { ...state.handledBy },
    };
  }

  setAuditDigestAlertHandled(payload: {
    alertId: string;
    fingerprint: string;
    handledBy: {
      id: string;
      name: string;
    };
    handledAt?: string;
  }): AuditDigestAlertState {
    const state: AuditDigestAlertState = {
      alertId: payload.alertId,
      fingerprint: payload.fingerprint,
      handledAt: payload.handledAt || new Date().toISOString(),
      handledBy: {
        id: payload.handledBy.id,
        name: payload.handledBy.name,
      },
    };
    this.auditDigestAlertStates.set(payload.alertId, state);
    this.schedulePersist();
    return {
      ...state,
      handledBy: { ...state.handledBy },
    };
  }

  clearAuditDigestAlertHandled(alertId: string): boolean {
    const deleted = this.auditDigestAlertStates.delete(alertId);
    if (deleted) {
      this.schedulePersist();
    }
    return deleted;
  }

  // Harbor methods
  getHarborProjects(): HarborProject[] {
    return this.harborProjects;
  }

  // K8s methods
  getK8sCluster(): K8sCluster {
    return this.k8sCluster;
  }

  // Dashboard stats
  getDashboardStats() {
    const pendingDeployments = this.deployments.filter((deployment) => deployment.status === 'pending').length;
    const failedDeployments = this.deployments.filter((deployment) => deployment.status === 'failed').length;
    const warningEvents = this.notifications.filter((notification) => notification.type === 'warning').length;
    const digestThresholdRaw = Number(process.env.AUDIT_DIGEST_CONSECUTIVE_FAILURE_THRESHOLD || '3');
    const digestThreshold = Number.isFinite(digestThresholdRaw) && digestThresholdRaw > 0 ? Math.floor(digestThresholdRaw) : 3;
    const now = Date.now();
    const dayAgo = now - 24 * 60 * 60 * 1000;
    const digestLogs = this.activityLogs
      .filter((log) => log.action.includes('校验审计摘要'))
      .filter((log) => {
        const timestamp = new Date(log.timestamp).getTime();
        return Number.isFinite(timestamp) && timestamp >= dayAgo;
      })
      .sort((left, right) => new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime());
    const isFailure = (detail: string) =>
      detail.includes('摘要不一致') || detail.includes('校验失败') || detail.includes('缺少摘要');
    const failedLogs = digestLogs.filter((log) => isFailure(log.details));
    const grouped = new Map<string, typeof digestLogs>();
    digestLogs.forEach((log) => {
      if (!grouped.has(log.resourceId)) {
        grouped.set(log.resourceId, []);
      }
      grouped.get(log.resourceId)?.push(log);
    });
    let maxDigestConsecutiveFailure = 0;
    let digestConsecutiveFailureAlerts = 0;
    grouped.forEach((logsByDeployment) => {
      let streak = 0;
      for (const log of logsByDeployment) {
        if (isFailure(log.details)) {
          streak += 1;
        } else {
          break;
        }
      }
      if (streak >= digestThreshold) {
        digestConsecutiveFailureAlerts += 1;
      }
      if (streak > maxDigestConsecutiveFailure) {
        maxDigestConsecutiveFailure = streak;
      }
    });

    return {
      totalImages: this.images.length,
      totalDeployments: this.deployments.length,
      runningPods: this.deployments.filter(d => d.status === 'running').reduce((sum, d) => sum + d.availableReplicas, 0),
      totalUsers: this.users.length,
      alerts: {
        pendingDeployments,
        failedDeployments,
        warningEvents,
      },
      recentActivities: this.activityLogs.slice(0, 5),
      systemHealth: {
        status:
          failedDeployments > 0
            ? ('critical' as const)
            : pendingDeployments > 0 || warningEvents > 0 || digestConsecutiveFailureAlerts > 0
            ? ('warning' as const)
            : ('healthy' as const),
        message:
          failedDeployments > 0
            ? '存在失败部署，请立即处理'
            : digestConsecutiveFailureAlerts > 0
            ? `审计摘要存在连续失败告警（阈值 ${digestThreshold} 次）`
            : pendingDeployments > 0 || warningEvents > 0
            ? '存在待处理部署告警，请优先检查'
            : '所有系统运行正常',
      },
      governance: {
        digestVerificationTotal24h: digestLogs.length,
        digestVerificationFailed24h: failedLogs.length,
        digestConsecutiveFailureThreshold: digestThreshold,
        digestConsecutiveFailureAlerts,
        digestConsecutiveFailureOpenAlerts: digestConsecutiveFailureAlerts,
        digestConsecutiveFailureHandledAlerts: 0,
        maxDigestConsecutiveFailure,
      },
    };
  }

  // Metrics methods
  getAppMetrics(deploymentId: string): AppMetrics | undefined {
    const deployment = this.getDeploymentById(deploymentId);
    if (!deployment) return undefined;

    const generateHistory = (points: number, base: number, variance: number): DataPoint[] => {
      const history: DataPoint[] = [];
      const now = new Date();
      for (let i = points; i >= 0; i--) {
        history.push({
          timestamp: new Date(now.getTime() - i * 60 * 60 * 1000).toISOString(),
          value: base + Math.random() * variance - variance / 2,
        });
      }
      return history;
    };

    const pods: PodStatus[] = [];
    for (let i = 0; i < deployment.replicas; i++) {
      pods.push({
        name: `${deployment.name}-${Math.random().toString(36).substr(2, 9)}`,
        status: deployment.status === 'running' ? 'Running' : 'Pending',
        restarts: Math.floor(Math.random() * 3),
        age: `${Math.floor(Math.random() * 10) + 1}d`,
        node: `worker-${Math.floor(Math.random() * 3) + 1}`,
        cpu: { current: Math.floor(Math.random() * 500) + 200, total: 2000, unit: 'm' },
        memory: { current: Math.random() * 2 + 0.5, total: 4, unit: 'Gi' },
      });
    }

    return {
      deploymentId,
      timestamp: new Date().toISOString(),
      cpu: {
        usage: deployment.replicas * 450,
        limit: deployment.replicas * 2000,
        history: generateHistory(24, 400, 200),
      },
      memory: {
        usage: deployment.replicas * 1.2,
        limit: deployment.replicas * 4,
        history: generateHistory(24, 1.0, 0.5),
      },
      network: {
        ingress: Math.random() * 50,
        egress: Math.random() * 30,
        history: generateHistory(24, 40, 20),
      },
      pods,
    };
  }
}

export const store = new DataStore();
