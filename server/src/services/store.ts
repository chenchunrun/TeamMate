import { v4 as uuidv4 } from 'uuid';

// Local type definitions
interface User {
  id: string;
  name: string;
  email: string;
  password?: string;
  avatar?: string;
  role: 'admin' | 'developer' | 'viewer';
  createdAt: string;
  updatedAt: string;
}

interface TeamProject {
  id: string;
  name: string;
  description: string;
  members: string[];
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
  createdBy: string;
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

interface Notification {
  id: string;
  title: string;
  message: string;
  type: 'info' | 'success' | 'warning' | 'error';
  timestamp: string;
  read: boolean;
}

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

  constructor() {
    // Initialize K8s cluster first
    const k8sNodes: K8sNode[] = [
      { name: 'master-1', role: 'master', status: 'Ready', cpu: { current: 1200, total: 4000, unit: 'm' }, memory: { current: 4, total: 16, unit: 'Gi' }, pods: 15, version: 'v1.28.4' },
      { name: 'worker-1', role: 'worker', status: 'Ready', cpu: { current: 2800, total: 8000, unit: 'm' }, memory: { current: 12, total: 32, unit: 'Gi' }, pods: 25, version: 'v1.28.4' },
      { name: 'worker-2', role: 'worker', status: 'Ready', cpu: { current: 3200, total: 8000, unit: 'm' }, memory: { current: 18, total: 32, unit: 'Gi' }, pods: 22, version: 'v1.28.4' },
      { name: 'worker-3', role: 'worker', status: 'Ready', cpu: { current: 1500, total: 8000, unit: 'm' }, memory: { current: 8, total: 32, unit: 'Gi' }, pods: 18, version: 'v1.28.4' },
    ];

    this.k8sCluster = {
      name: 'production-cluster',
      version: 'v1.28.4',
      nodes: k8sNodes,
      totalPods: 80,
      totalServices: 25,
      totalIngresses: 12,
    };

    // Initialize users
    this.users = [
      { id: '1', name: '张三', email: 'zhangsan@company.com', password: '$2a$10$dummyHash', avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=zhangsan', role: 'admin', createdAt: '2024-01-15T08:00:00Z', updatedAt: '2024-01-15T08:00:00Z' },
      { id: '2', name: '李四', email: 'lisi@company.com', password: '$2a$10$dummyHash', avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=lisi', role: 'developer', createdAt: '2024-02-20T10:30:00Z', updatedAt: '2024-02-20T10:30:00Z' },
      { id: '3', name: '王五', email: 'wangwu@company.com', password: '$2a$10$dummyHash', avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=wangwu', role: 'developer', createdAt: '2024-03-10T14:15:00Z', updatedAt: '2024-03-10T14:15:00Z' },
      { id: '4', name: '赵六', email: 'zhaoliu@company.com', password: '$2a$10$dummyHash', avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=zhaoliu', role: 'viewer', createdAt: '2024-04-05T09:45:00Z', updatedAt: '2024-04-05T09:45:00Z' },
    ];

    // Initialize team projects
    this.teamProjects = [
      { id: '1', name: 'AI平台组', description: '负责AI模型训练与推理平台开发', members: ['1', '2', '3'], harborProjectId: 'ai-platform', createdAt: '2024-01-15T08:00:00Z' },
      { id: '2', name: '数据科学组', description: '数据分析与机器学习项目', members: ['1', '2', '3'], harborProjectId: 'data-science', createdAt: '2024-02-01T10:00:00Z' },
    ];

    // Initialize dev environments
    const devTools: DevTool[] = [
      { id: '1', name: 'VS Code', icon: 'Code2', version: '1.85.0', configured: true, configGuide: '安装Docker扩展并配置Harbor证书' },
      { id: '2', name: 'PyCharm', icon: 'Brain', version: '2023.3', configured: true, configGuide: '配置Docker远程解释器' },
      { id: '3', name: 'JupyterLab', icon: 'BookOpen', version: '4.0.0', configured: false, configGuide: '配置Notebook服务器与镜像推送' },
      { id: '4', name: 'Docker Desktop', icon: 'Container', version: '4.26.0', configured: true, configGuide: '配置Harbor为不安全注册表' },
    ];

    this.devEnvironments = [
      { id: '1', userId: '1', deviceName: 'MacBook-Pro-zhangsan', ipAddress: '192.168.1.100', dockerConfigured: true, harborTrusted: true, associatedTools: devTools.filter(t => t.configured), lastConnected: new Date().toISOString(), status: 'online', createdAt: '2024-01-15T08:00:00Z' },
      { id: '2', userId: '2', deviceName: 'DESKTOP-LISI', ipAddress: '192.168.1.101', dockerConfigured: true, harborTrusted: false, associatedTools: devTools.slice(0, 2), lastConnected: new Date(Date.now() - 86400000).toISOString(), status: 'offline', createdAt: '2024-02-20T10:30:00Z' },
    ];

    // Initialize images
    this.images = [
      { id: '1', name: 'ai-model-server', tag: 'v2.1.0', fullName: 'harbor.company.com/ai-platform/ai-model-server:v2.1.0', size: 2.4 * 1024 * 1024 * 1024, digest: 'sha256:abc123def456', pushedAt: new Date().toISOString(), pushedBy: '张三', projectId: '1', vulnerabilities: { critical: 0, high: 2, medium: 5, low: 12 } },
      { id: '2', name: 'data-pipeline', tag: 'v1.5.2', fullName: 'harbor.company.com/data-science/data-pipeline:v1.5.2', size: 1.8 * 1024 * 1024 * 1024, digest: 'sha256:xyz789uvw012', pushedAt: new Date(Date.now() - 86400000).toISOString(), pushedBy: '李四', projectId: '2', vulnerabilities: { critical: 0, high: 1, medium: 3, low: 8 } },
      { id: '3', name: 'jupyter-gpu', tag: 'cuda12.1', fullName: 'harbor.company.com/ai-platform/jupyter-gpu:cuda12.1', size: 8.5 * 1024 * 1024 * 1024, digest: 'sha256:gpu456cuda789', pushedAt: new Date(Date.now() - 172800000).toISOString(), pushedBy: '王五', projectId: '1', vulnerabilities: { critical: 0, high: 0, medium: 2, low: 6 } },
      { id: '4', name: 'ml-training', tag: 'latest', fullName: 'harbor.company.com/ai-platform/ml-training:latest', size: 5.2 * 1024 * 1024 * 1024, digest: 'sha256:mltrain789', pushedAt: new Date(Date.now() - 259200000).toISOString(), pushedBy: '张三', projectId: '1', vulnerabilities: { critical: 0, high: 3, medium: 7, low: 15 } },
      { id: '5', name: 'inference-api', tag: 'v3.0.0', fullName: 'harbor.company.com/ai-platform/inference-api:v3.0.0', size: 1.2 * 1024 * 1024 * 1024, digest: 'sha256:inference321', pushedAt: new Date(Date.now() - 345600000).toISOString(), pushedBy: '李四', projectId: '1', vulnerabilities: { critical: 0, high: 0, medium: 1, low: 4 } },
    ];

    // Initialize deployments
    this.deployments = [
      { id: '1', name: 'ai-model-prod', namespace: 'production', image: 'harbor.company.com/ai-platform/ai-model-server:v2.1.0', replicas: 3, availableReplicas: 3, ports: [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' }], ingressEnabled: true, ingressHost: 'ai-api.company.com', status: 'running', createdAt: '2024-12-10T09:00:00Z', updatedAt: new Date().toISOString(), labels: { app: 'ai-model', env: 'production' }, env: { MODEL_PATH: '/models' }, createdBy: '1' },
      { id: '2', name: 'data-pipeline-worker', namespace: 'data-science', image: 'harbor.company.com/data-science/data-pipeline:v1.5.2', replicas: 2, availableReplicas: 2, ports: [{ containerPort: 8080, servicePort: 8080, protocol: 'TCP' }], ingressEnabled: false, status: 'running', createdAt: '2024-12-12T14:30:00Z', updatedAt: new Date(Date.now() - 86400000).toISOString(), labels: { app: 'data-pipeline' }, env: { DB_HOST: 'postgres' }, createdBy: '2' },
      { id: '3', name: 'jupyter-hub', namespace: 'ai-platform', image: 'harbor.company.com/ai-platform/jupyter-gpu:cuda12.1', replicas: 1, availableReplicas: 1, ports: [{ containerPort: 8888, servicePort: 8888, protocol: 'TCP' }], ingressEnabled: true, ingressHost: 'jupyter.company.com', status: 'running', createdAt: '2024-12-08T10:00:00Z', updatedAt: new Date(Date.now() - 172800000).toISOString(), labels: { app: 'jupyter' }, env: { JUPYTER_ENABLE_LAB: 'yes' }, createdBy: '3' },
      { id: '4', name: 'ml-training-job', namespace: 'training', image: 'harbor.company.com/ai-platform/ml-training:latest', replicas: 0, availableReplicas: 0, ports: [{ containerPort: 8080, servicePort: 8080, protocol: 'TCP' }], ingressEnabled: false, status: 'stopped', createdAt: '2024-12-15T08:00:00Z', updatedAt: new Date(Date.now() - 259200000).toISOString(), labels: { app: 'ml-training' }, env: { EPOCHS: '100' }, createdBy: '1' },
      { id: '5', name: 'inference-api-staging', namespace: 'staging', image: 'harbor.company.com/ai-platform/inference-api:v3.0.0', replicas: 1, availableReplicas: 0, ports: [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' }], ingressEnabled: true, ingressHost: 'ai-api-staging.company.com', status: 'pending', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), labels: { app: 'inference-api' }, env: { LOG_LEVEL: 'debug' }, createdBy: '2' },
    ];

    // Initialize activity logs
    this.activityLogs = [
      { id: '1', userId: '1', userName: '张三', action: '推送镜像', resource: '镜像', resourceId: '1', details: '推送镜像 ai-model-server:v2.1.0 到 Harbor', timestamp: new Date().toISOString(), type: 'success' },
      { id: '2', userId: '1', userName: '张三', action: '部署应用', resource: '部署', resourceId: '1', details: '更新部署 ai-model-prod 到 v2.1.0', timestamp: new Date().toISOString(), type: 'success' },
      { id: '3', userId: '2', userName: '李四', action: '推送镜像', resource: '镜像', resourceId: '2', details: '推送镜像 data-pipeline:v1.5.2 到 Harbor', timestamp: new Date(Date.now() - 86400000).toISOString(), type: 'success' },
    ];

    // Initialize notifications
    this.notifications = [
      { id: '1', title: '部署成功', message: 'ai-model-prod 已成功更新到 v2.1.0', type: 'success', timestamp: new Date().toISOString(), read: false },
      { id: '2', title: '镜像推送完成', message: 'ai-model-server:v2.1.0 已推送到 Harbor', type: 'info', timestamp: new Date().toISOString(), read: false },
      { id: '3', title: 'Pod 重启警告', message: 'ai-model-prod-xxx 已重启 1 次', type: 'warning', timestamp: new Date(Date.now() - 86400000).toISOString(), read: true },
      { id: '4', title: '新部署待处理', message: 'inference-api-staging 正在等待资源', type: 'info', timestamp: new Date().toISOString(), read: false },
    ];

    // Initialize Harbor projects
    this.harborProjects = [
      { id: '1', name: 'ai-platform', public: false, repoCount: 12, creationTime: '2024-01-15T08:00:00Z' },
      { id: '2', name: 'data-science', public: false, repoCount: 8, creationTime: '2024-02-01T10:00:00Z' },
      { id: '3', name: 'library', public: true, repoCount: 25, creationTime: '2023-12-01T00:00:00Z' },
    ];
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
    this.users[index] = { ...this.users[index], ...data, updatedAt: new Date().toISOString() };
    return { ...this.users[index] };
  }

  createUser(data: Partial<User>): User {
    const user: User = {
      id: uuidv4(),
      name: data.name || '',
      email: data.email || '',
      password: data.password,
      avatar: data.avatar || `https://api.dicebear.com/7.x/avataaars/svg?seed=${data.name}`,
      role: data.role || 'viewer',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.users.push(user);
    return { ...user };
  }

  // Team project methods
  getTeamProjects(): TeamProject[] {
    return this.teamProjects;
  }

  getTeamProjectById(id: string): TeamProject | undefined {
    return this.teamProjects.find(p => p.id === id);
  }

  // Dev environment methods
  getDevEnvironments(): DevEnvironment[] {
    return this.devEnvironments;
  }

  getDevEnvironmentById(id: string): DevEnvironment | undefined {
    return this.devEnvironments.find(e => e.id === id);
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
    return env;
  }

  updateDevEnvironment(id: string, data: Partial<DevEnvironment>): DevEnvironment | undefined {
    const index = this.devEnvironments.findIndex(e => e.id === id);
    if (index === -1) return undefined;
    this.devEnvironments[index] = { ...this.devEnvironments[index], ...data };
    return this.devEnvironments[index];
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
    return image;
  }

  deleteImage(id: string): boolean {
    const index = this.images.findIndex(i => i.id === id);
    if (index === -1) return false;
    this.images.splice(index, 1);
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
      createdBy: data.createdBy || '',
    };
    this.deployments.unshift(deployment);
    return deployment;
  }

  updateDeployment(id: string, data: Partial<Deployment>): Deployment | undefined {
    const index = this.deployments.findIndex(d => d.id === id);
    if (index === -1) return undefined;
    this.deployments[index] = { ...this.deployments[index], ...data, updatedAt: new Date().toISOString() };
    return this.deployments[index];
  }

  deleteDeployment(id: string): boolean {
    const index = this.deployments.findIndex(d => d.id === id);
    if (index === -1) return false;
    this.deployments.splice(index, 1);
    return true;
  }

  // Activity log methods
  getActivityLogs(limit: number = 20): ActivityLog[] {
    return this.activityLogs.slice(0, limit);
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
    return activity;
  }

  // Notification methods
  getNotifications(): Notification[] {
    return this.notifications;
  }

  markNotificationAsRead(id: string): boolean {
    const notification = this.notifications.find(n => n.id === id);
    if (!notification) return false;
    notification.read = true;
    return true;
  }

  clearNotifications(): void {
    this.notifications = [];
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
    return {
      totalImages: this.images.length,
      totalDeployments: this.deployments.length,
      runningPods: this.deployments.filter(d => d.status === 'running').reduce((sum, d) => sum + d.availableReplicas, 0),
      totalUsers: this.users.length,
      recentActivities: this.activityLogs.slice(0, 5),
      systemHealth: {
        status: 'healthy' as const,
        message: '所有系统运行正常',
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
