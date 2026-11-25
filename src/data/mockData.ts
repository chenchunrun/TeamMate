import type {
  User,
  TeamProject,
  DevEnvironment,
  DevTool,
  Image,
  Deployment,
  AppMetrics,
  ActivityLog,
  DashboardStats,
  HarborProject,
  K8sNode,
  K8sCluster,
  Notification,
  PodStatus,
  PlatformProfile,
} from '@/types';

// Mock Users
export const mockUsers: User[] = [
  {
    id: '1',
    name: '张三',
    email: 'zhangsan@company.com',
    avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=zhangsan',
    role: 'admin',
    createdAt: '2024-01-15T08:00:00Z',
  },
  {
    id: '2',
    name: '李四',
    email: 'lisi@company.com',
    avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=lisi',
    role: 'developer',
    createdAt: '2024-02-20T10:30:00Z',
  },
  {
    id: '3',
    name: '王五',
    email: 'wangwu@company.com',
    avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=wangwu',
    role: 'developer',
    createdAt: '2024-03-10T14:15:00Z',
  },
  {
    id: '4',
    name: '赵六',
    email: 'zhaoliu@company.com',
    avatar: 'https://api.dicebear.com/7.x/avataaars/svg?seed=zhaoliu',
    role: 'viewer',
    createdAt: '2024-04-05T09:45:00Z',
  },
];

// Mock Team Projects
export const mockTeamProjects: TeamProject[] = [
  {
    id: '1',
    name: 'AI平台组',
    description: '负责AI模型训练与推理平台开发',
    members: mockUsers.filter(u => u.role !== 'viewer'),
    namespaces: ['production', 'staging', 'ai-platform', 'training'],
    harborProjectId: 'ai-platform',
    createdAt: '2024-01-15T08:00:00Z',
  },
  {
    id: '2',
    name: '数据科学组',
    description: '数据分析与机器学习项目',
    members: mockUsers.filter(u => u.id !== '4'),
    namespaces: ['data-science'],
    harborProjectId: 'data-science',
    createdAt: '2024-02-01T10:00:00Z',
  },
];

// Mock Dev Tools
export const mockDevTools: DevTool[] = [
  {
    id: '1',
    name: 'VS Code',
    icon: 'Code2',
    version: '1.85.0',
    configured: true,
    configGuide: '安装Docker扩展并配置Harbor证书',
  },
  {
    id: '2',
    name: 'PyCharm',
    icon: 'Brain',
    version: '2023.3',
    configured: true,
    configGuide: '配置Docker远程解释器',
  },
  {
    id: '3',
    name: 'JupyterLab',
    icon: 'BookOpen',
    version: '4.0.0',
    configured: false,
    configGuide: '配置Notebook服务器与镜像推送',
  },
  {
    id: '4',
    name: 'Docker Desktop',
    icon: 'Container',
    version: '4.26.0',
    configured: true,
    configGuide: '配置Harbor为不安全注册表',
  },
];

// Mock Dev Environments
export const mockDevEnvironments: DevEnvironment[] = [
  // Intentionally empty: real machine binding must be registered through platform flow.
];

// Mock Images
export const mockImages: Image[] = [
  {
    id: '1',
    name: 'ai-model-server',
    tag: 'v2.1.0',
    fullName: 'harbor.company.com/ai-platform/ai-model-server:v2.1.0',
    size: 2.4 * 1024 * 1024 * 1024, // 2.4 GB
    digest: 'sha256:abc123def456',
    pushedAt: '2024-12-18T08:00:00Z',
    pushedBy: '张三',
    projectId: '1',
    vulnerabilities: { critical: 0, high: 2, medium: 5, low: 12 },
  },
  {
    id: '2',
    name: 'data-pipeline',
    tag: 'v1.5.2',
    fullName: 'harbor.company.com/data-science/data-pipeline:v1.5.2',
    size: 1.8 * 1024 * 1024 * 1024, // 1.8 GB
    digest: 'sha256:xyz789uvw012',
    pushedAt: '2024-12-17T16:30:00Z',
    pushedBy: '李四',
    projectId: '2',
    vulnerabilities: { critical: 0, high: 1, medium: 3, low: 8 },
  },
  {
    id: '3',
    name: 'jupyter-gpu',
    tag: 'cuda12.1',
    fullName: 'harbor.company.com/ai-platform/jupyter-gpu:cuda12.1',
    size: 8.5 * 1024 * 1024 * 1024, // 8.5 GB
    digest: 'sha256:gpu456cuda789',
    pushedAt: '2024-12-16T10:15:00Z',
    pushedBy: '王五',
    projectId: '1',
    vulnerabilities: { critical: 0, high: 0, medium: 2, low: 6 },
  },
  {
    id: '4',
    name: 'ml-training',
    tag: 'latest',
    fullName: 'harbor.company.com/ai-platform/ml-training:latest',
    size: 5.2 * 1024 * 1024 * 1024, // 5.2 GB
    digest: 'sha256:mltrain789',
    pushedAt: '2024-12-15T14:00:00Z',
    pushedBy: '张三',
    projectId: '1',
    vulnerabilities: { critical: 0, high: 3, medium: 7, low: 15 },
  },
  {
    id: '5',
    name: 'inference-api',
    tag: 'v3.0.0',
    fullName: 'harbor.company.com/ai-platform/inference-api:v3.0.0',
    size: 1.2 * 1024 * 1024 * 1024, // 1.2 GB
    digest: 'sha256:inference321',
    pushedAt: '2024-12-14T11:30:00Z',
    pushedBy: '李四',
    projectId: '1',
    vulnerabilities: { critical: 0, high: 0, medium: 1, low: 4 },
  },
];

// Mock Deployments
export const mockDeployments: Deployment[] = [
  {
    id: '1',
    name: 'ai-model-prod',
    namespace: 'production',
    image: 'harbor.company.com/ai-platform/ai-model-server:v2.1.0',
    replicas: 3,
    availableReplicas: 3,
    ports: [
      { containerPort: 8080, servicePort: 80, protocol: 'TCP' },
      { containerPort: 9090, servicePort: 9090, protocol: 'TCP' },
    ],
    ingressEnabled: true,
    ingressHost: 'ai-api.company.com',
    status: 'running',
    createdAt: '2024-12-10T09:00:00Z',
    updatedAt: '2024-12-18T08:05:00Z',
    labels: { app: 'ai-model', env: 'production', team: 'ai-platform' },
    env: { MODEL_PATH: '/models', LOG_LEVEL: 'info' },
  },
  {
    id: '2',
    name: 'data-pipeline-worker',
    namespace: 'data-science',
    image: 'harbor.company.com/data-science/data-pipeline:v1.5.2',
    replicas: 2,
    availableReplicas: 2,
    ports: [{ containerPort: 8080, servicePort: 8080, protocol: 'TCP' }],
    ingressEnabled: false,
    status: 'running',
    createdAt: '2024-12-12T14:30:00Z',
    updatedAt: '2024-12-17T16:35:00Z',
    labels: { app: 'data-pipeline', env: 'production', team: 'data-science' },
    env: { DB_HOST: 'postgres', REDIS_HOST: 'redis' },
  },
  {
    id: '3',
    name: 'jupyter-hub',
    namespace: 'ai-platform',
    image: 'harbor.company.com/ai-platform/jupyter-gpu:cuda12.1',
    replicas: 1,
    availableReplicas: 1,
    ports: [{ containerPort: 8888, servicePort: 8888, protocol: 'TCP' }],
    ingressEnabled: true,
    ingressHost: 'jupyter.company.com',
    status: 'running',
    createdAt: '2024-12-08T10:00:00Z',
    updatedAt: '2024-12-16T10:20:00Z',
    labels: { app: 'jupyter', env: 'production', team: 'ai-platform' },
    env: { JUPYTER_ENABLE_LAB: 'yes' },
  },
  {
    id: '4',
    name: 'ml-training-job',
    namespace: 'training',
    image: 'harbor.company.com/ai-platform/ml-training:latest',
    replicas: 0,
    availableReplicas: 0,
    ports: [{ containerPort: 8080, servicePort: 8080, protocol: 'TCP' }],
    ingressEnabled: false,
    status: 'stopped',
    createdAt: '2024-12-15T08:00:00Z',
    updatedAt: '2024-12-15T18:00:00Z',
    labels: { app: 'ml-training', env: 'training', team: 'ai-platform' },
    env: { EPOCHS: '100', BATCH_SIZE: '32' },
  },
  {
    id: '5',
    name: 'inference-api-staging',
    namespace: 'staging',
    image: 'harbor.company.com/ai-platform/inference-api:v3.0.0',
    replicas: 1,
    availableReplicas: 0,
    ports: [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' }],
    ingressEnabled: true,
    ingressHost: 'ai-api-staging.company.com',
    status: 'pending',
    createdAt: '2024-12-18T10:00:00Z',
    updatedAt: '2024-12-18T10:00:00Z',
    labels: { app: 'inference-api', env: 'staging', team: 'ai-platform' },
    env: { MODEL_PATH: '/models', LOG_LEVEL: 'debug' },
  },
];

// Mock Pod Status
export const mockPodStatuses: PodStatus[] = [
  {
    name: 'ai-model-prod-7d9f4b8c5-x2v9m',
    status: 'Running',
    restarts: 0,
    age: '2d',
    node: 'worker-1',
    cpu: { current: 450, total: 2000, unit: 'm' },
    memory: { current: 1.2, total: 4, unit: 'Gi' },
  },
  {
    name: 'ai-model-prod-7d9f4b8c5-k5p3n',
    status: 'Running',
    restarts: 0,
    age: '2d',
    node: 'worker-2',
    cpu: { current: 380, total: 2000, unit: 'm' },
    memory: { current: 1.1, total: 4, unit: 'Gi' },
  },
  {
    name: 'ai-model-prod-7d9f4b8c5-m8w2q',
    status: 'Running',
    restarts: 1,
    age: '2d',
    node: 'worker-3',
    cpu: { current: 520, total: 2000, unit: 'm' },
    memory: { current: 1.3, total: 4, unit: 'Gi' },
  },
  {
    name: 'data-pipeline-worker-abc123-x9v4m',
    status: 'Running',
    restarts: 0,
    age: '1d',
    node: 'worker-1',
    cpu: { current: 200, total: 1000, unit: 'm' },
    memory: { current: 512, total: 2, unit: 'Mi' },
  },
  {
    name: 'jupyter-hub-0',
    status: 'Running',
    restarts: 0,
    age: '3d',
    node: 'worker-2',
    cpu: { current: 800, total: 4000, unit: 'm' },
    memory: { current: 6, total: 16, unit: 'Gi' },
  },
  {
    name: 'inference-api-staging-xyz789-p2k5n',
    status: 'Pending',
    restarts: 0,
    age: '30m',
    node: 'worker-3',
    cpu: { current: 0, total: 1000, unit: 'm' },
    memory: { current: 0, total: 2, unit: 'Gi' },
  },
];

// Mock Metrics History Generator
const generateMetricsHistory = (hours: number, baseValue: number, variance: number): { timestamp: string; value: number }[] => {
  const history: { timestamp: string; value: number }[] = [];
  const now = new Date();
  for (let i = hours; i >= 0; i--) {
    const timestamp = new Date(now.getTime() - i * 60 * 60 * 1000).toISOString();
    const value = baseValue + Math.random() * variance - variance / 2;
    history.push({ timestamp, value: Math.max(0, value) });
  }
  return history;
};

// Mock App Metrics
export const mockAppMetrics: AppMetrics[] = [
  {
    deploymentId: '1',
    timestamp: new Date().toISOString(),
    cpu: {
      usage: 1350,
      limit: 6000,
      history: generateMetricsHistory(24, 1200, 400),
    },
    memory: {
      usage: 3.6,
      limit: 12,
      history: generateMetricsHistory(24, 3.5, 0.8),
    },
    network: {
      ingress: 45.2,
      egress: 12.8,
      history: generateMetricsHistory(24, 40, 15),
    },
    pods: mockPodStatuses.filter(p => p.name.startsWith('ai-model-prod')),
  },
  {
    deploymentId: '2',
    timestamp: new Date().toISOString(),
    cpu: {
      usage: 400,
      limit: 2000,
      history: generateMetricsHistory(24, 350, 100),
    },
    memory: {
      usage: 1.2,
      limit: 4,
      history: generateMetricsHistory(24, 1.1, 0.3),
    },
    network: {
      ingress: 8.5,
      egress: 25.3,
      history: generateMetricsHistory(24, 15, 8),
    },
    pods: mockPodStatuses.filter(p => p.name.includes('data-pipeline')),
  },
  {
    deploymentId: '3',
    timestamp: new Date().toISOString(),
    cpu: {
      usage: 800,
      limit: 4000,
      history: generateMetricsHistory(24, 750, 200),
    },
    memory: {
      usage: 6,
      limit: 16,
      history: generateMetricsHistory(24, 5.8, 1.2),
    },
    network: {
      ingress: 2.1,
      egress: 0.5,
      history: generateMetricsHistory(24, 2, 0.8),
    },
    pods: mockPodStatuses.filter(p => p.name.includes('jupyter')),
  },
];

// Mock Activity Logs
export const mockActivityLogs: ActivityLog[] = [
  {
    id: '1',
    userId: '1',
    userName: '张三',
    action: '推送镜像',
    resource: '镜像',
    resourceId: '1',
    details: '推送镜像 ai-model-server:v2.1.0 到 Harbor',
    timestamp: '2024-12-18T08:00:00Z',
    type: 'success',
  },
  {
    id: '2',
    userId: '1',
    userName: '张三',
    action: '部署应用',
    resource: '部署',
    resourceId: '1',
    details: '更新部署 ai-model-prod 到 v2.1.0',
    timestamp: '2024-12-18T08:05:00Z',
    type: 'success',
  },
  {
    id: '3',
    userId: '2',
    userName: '李四',
    action: '推送镜像',
    resource: '镜像',
    resourceId: '2',
    details: '推送镜像 data-pipeline:v1.5.2 到 Harbor',
    timestamp: '2024-12-17T16:30:00Z',
    type: 'success',
  },
  {
    id: '4',
    userId: '2',
    userName: '李四',
    action: '创建部署',
    resource: '部署',
    resourceId: '5',
    details: '创建新部署 inference-api-staging',
    timestamp: '2024-12-18T10:00:00Z',
    type: 'info',
  },
  {
    id: '5',
    userId: '3',
    userName: '王五',
    action: '推送镜像',
    resource: '镜像',
    resourceId: '3',
    details: '推送镜像 jupyter-gpu:cuda12.1 到 Harbor',
    timestamp: '2024-12-16T10:15:00Z',
    type: 'success',
  },
  {
    id: '6',
    userId: '1',
    userName: '张三',
    action: '停止部署',
    resource: '部署',
    resourceId: '4',
    details: '停止训练任务 ml-training-job',
    timestamp: '2024-12-15T18:00:00Z',
    type: 'warning',
  },
  {
    id: '7',
    userId: '2',
    userName: '李四',
    action: '删除镜像',
    resource: '镜像',
    resourceId: '6',
    details: '删除过期镜像 inference-api:v2.9.0',
    timestamp: '2024-12-14T15:30:00Z',
    type: 'warning',
  },
  {
    id: '8',
    userId: '1',
    userName: '张三',
    action: '绑定环境',
    resource: '环境',
    resourceId: '1',
    details: '绑定开发环境 MacBook-Pro-zhangsan',
    timestamp: '2024-12-18T09:30:00Z',
    type: 'success',
  },
];

// Mock Dashboard Stats
export const mockDashboardStats: DashboardStats = {
  totalImages: mockImages.length,
  totalDeployments: mockDeployments.length,
  runningPods: mockPodStatuses.filter(p => p.status === 'Running').length,
  totalUsers: mockUsers.length,
  alerts: {
    pendingDeployments: mockDeployments.filter((deployment) => deployment.status === 'pending').length,
    failedDeployments: mockDeployments.filter((deployment) => deployment.status === 'failed').length,
    warningEvents: mockDeployments.filter((deployment) => deployment.status === 'pending' || deployment.status === 'failed').length + 1,
  },
  recentActivities: mockActivityLogs.slice(0, 5),
  systemHealth: {
    status: 'warning',
    message: '存在待处理部署告警，请优先检查 staging 应用',
  },
  governance: {
    digestVerificationTotal24h: 8,
    digestVerificationFailed24h: 2,
    digestConsecutiveFailureThreshold: 3,
    digestConsecutiveFailureAlerts: 0,
    digestConsecutiveFailureOpenAlerts: 0,
    digestConsecutiveFailureHandledAlerts: 0,
    maxDigestConsecutiveFailure: 1,
  },
};

// Mock Harbor Projects
export const mockHarborProjects: HarborProject[] = [
  {
    id: '1',
    name: 'ai-platform',
    public: false,
    repoCount: 12,
    creationTime: '2024-01-15T08:00:00Z',
  },
  {
    id: '2',
    name: 'data-science',
    public: false,
    repoCount: 8,
    creationTime: '2024-02-01T10:00:00Z',
  },
  {
    id: '3',
    name: 'library',
    public: true,
    repoCount: 25,
    creationTime: '2023-12-01T00:00:00Z',
  },
];

// Mock K8s Nodes
export const mockK8sNodes: K8sNode[] = [
  {
    name: 'master-1',
    role: 'master',
    status: 'Ready',
    cpu: { current: 1200, total: 4000, unit: 'm' },
    memory: { current: 4, total: 16, unit: 'Gi' },
    pods: 15,
    version: 'v1.28.4',
  },
  {
    name: 'worker-1',
    role: 'worker',
    status: 'Ready',
    cpu: { current: 2800, total: 8000, unit: 'm' },
    memory: { current: 12, total: 32, unit: 'Gi' },
    pods: 25,
    version: 'v1.28.4',
  },
  {
    name: 'worker-2',
    role: 'worker',
    status: 'Ready',
    cpu: { current: 3200, total: 8000, unit: 'm' },
    memory: { current: 18, total: 32, unit: 'Gi' },
    pods: 22,
    version: 'v1.28.4',
  },
  {
    name: 'worker-3',
    role: 'worker',
    status: 'Ready',
    cpu: { current: 1500, total: 8000, unit: 'm' },
    memory: { current: 8, total: 32, unit: 'Gi' },
    pods: 18,
    version: 'v1.28.4',
  },
];

// Mock K8s Cluster
export const mockK8sCluster: K8sCluster = {
  name: 'production-cluster',
  version: 'v1.28.4',
  nodes: mockK8sNodes,
  totalPods: 80,
  totalServices: 25,
  totalIngresses: 12,
};

export const mockPlatformProfile: PlatformProfile = {
  name: '团队级 AI 编码与发布平台',
  mode: 'air-gapped',
  region: '办公区内网',
  description: '面向小团队的可视化 AI 应用开发、镜像发布、K8s 部署与运维平台。',
  topology: {
    controlPlane: {
      id: 'master-1',
      name: 'master-1',
      role: 'master',
      ipAddress: '10.10.0.10',
      responsibilities: ['K8s 控制面', 'Harbor 镜像库', '平台 Web/API'],
      status: 'healthy',
    },
    workerNodes: [
      {
        id: 'worker-1',
        name: 'worker-1',
        role: 'worker',
        ipAddress: '10.10.0.21',
        responsibilities: ['应用部署', '推理服务'],
        status: 'healthy',
      },
      {
        id: 'worker-2',
        name: 'worker-2',
        role: 'worker',
        ipAddress: '10.10.0.22',
        responsibilities: ['应用部署', '训练任务'],
        status: 'healthy',
      },
      {
        id: 'worker-3',
        name: 'worker-3',
        role: 'worker',
        ipAddress: '10.10.0.23',
        responsibilities: ['应用部署', '监控负载'],
        status: 'healthy',
      },
    ],
    officeIngress: {
      domain: 'ai-platform.office.local',
      protocol: 'https',
      exposure: 'office-network',
      description: '通过办公网 Ingress 暴露平台与已发布应用，不对公网开放。',
    },
  },
  registry: {
    type: 'harbor',
    endpoint: 'harbor.company.local',
    projectStrategy: '按团队项目隔离镜像仓库，并映射平台内权限范围。',
    trustMode: 'http-insecure',
    retentionPolicy: '保留最近 20 个版本，基础镜像进入公共 library 项目。',
  },
  networkPolicy: {
    workspaceClosure: true,
    outboundInternetAccess: 'disabled',
    externalDataExchange: 'blocked',
    officeAccess: '仅办公网可访问平台入口与业务 Ingress，工作区内部流量闭环。',
    notes: [
      '平台自身不主动向外部系统发送数据。',
      '应用默认仅访问集群内部服务与 Harbor。',
      '外部依赖接入需经过人工审批并做白名单登记。',
    ],
  },
  deploymentPolicy: {
    namespaceStrategy: '按团队或环境划分命名空间，如 production、staging、training。',
    ingressStrategy: '启用 Ingress 时自动生成办公网可访问域名并绑定服务端口。',
    defaultReplicaRange: [1, 5],
    defaultServiceType: 'ClusterIP',
    deliveryFlow: ['开发环境绑定', '镜像推送 Harbor', '选择镜像部署', '自动生成 K8s 配置', '监控与运维'],
  },
  supportedTools: [
    {
      name: 'VS Code',
      category: 'editor',
      status: 'ready',
      integration: '提供 Docker/Harbor 配置指引，可绑定镜像推送流程。',
    },
    {
      name: 'PyCharm',
      category: 'editor',
      status: 'ready',
      integration: '提供远程解释器与 Docker 镜像发布配置。',
    },
    {
      name: 'JupyterLab',
      category: 'notebook',
      status: 'guide-only',
      integration: '提供 Notebook 服务容器化和发布说明。',
    },
    {
      name: 'Docker Desktop',
      category: 'container',
      status: 'ready',
      integration: '自动下发 Harbor 信任与 insecure registry 配置说明。',
    },
  ],
};

// Mock Notifications
export const mockNotifications: Notification[] = [
  {
    id: '1',
    title: '部署成功',
    message: 'ai-model-prod 已成功更新到 v2.1.0',
    hint: '当前无额外处置动作，建议继续观察 Pod 和探针状态。',
    type: 'success',
    timestamp: '2024-12-18T08:05:00Z',
    read: false,
    targetModule: 'deployments',
    targetResourceId: '1',
  },
  {
    id: '2',
    title: '镜像推送完成',
    message: 'ai-model-server:v2.1.0 已推送到 Harbor',
    type: 'info',
    timestamp: '2024-12-18T08:00:00Z',
    read: false,
  },
  {
    id: '3',
    title: 'Pod 重启警告',
    message: 'ai-model-prod-7d9f4b8c5-m8w2q 已重启 1 次',
    hint: '建议先查看容器启动日志、环境变量和健康检查探针。',
    type: 'warning',
    timestamp: '2024-12-17T20:30:00Z',
    read: true,
    targetModule: 'deployments',
    targetResourceId: '1',
  },
  {
    id: '4',
    title: '新部署待处理',
    message: 'inference-api-staging 正在等待资源',
    hint: '建议检查镜像拉取状态、节点可用资源和最近 Deployment 事件。',
    type: 'info',
    timestamp: '2024-12-18T10:00:00Z',
    read: false,
    targetModule: 'deployments',
    targetResourceId: '5',
  },
];
