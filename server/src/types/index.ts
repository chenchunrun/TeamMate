// User and Permission Types
export interface User {
  id: string;
  name: string;
  email: string;
  password?: string;
  avatar?: string;
  role: 'admin' | 'developer' | 'viewer';
  createdAt: string;
  updatedAt: string;
}

export interface Permission {
  id: string;
  name: string;
  description: string;
  resource: 'image' | 'deployment' | 'monitor' | 'user';
  actions: ('create' | 'read' | 'update' | 'delete')[];
}

export interface TeamProject {
  id: string;
  name: string;
  description: string;
  members: string[]; // User IDs
  harborProjectId: string;
  createdAt: string;
}

// Development Environment Types
export interface DevEnvironment {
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

export interface DevTool {
  id: string;
  name: string;
  icon: string;
  version?: string;
  configured: boolean;
  configGuide?: string;
}

// Image Management Types
export interface Image {
  id: string;
  name: string;
  tag: string;
  fullName: string;
  size: number;
  digest: string;
  pushedAt: string;
  pushedBy: string;
  projectId: string;
  vulnerabilities: {
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
}

export interface ImagePushRequest {
  localImageId: string;
  targetProject: string;
  targetName: string;
  targetTag: string;
}

// Deployment Types
export interface Deployment {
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

export interface PortMapping {
  containerPort: number;
  servicePort: number;
  protocol: 'TCP' | 'UDP';
}

export interface DeploymentConfig {
  name: string;
  namespace: string;
  image: string;
  tag: string;
  replicas: number;
  ports: PortMapping[];
  ingressEnabled: boolean;
  ingressHost?: string;
  resources?: ResourceRequirements;
  env: Record<string, string>;
}

export interface ResourceRequirements {
  limits: {
    cpu: string;
    memory: string;
  };
  requests: {
    cpu: string;
    memory: string;
  };
}

// Monitoring Types
export interface PodStatus {
  name: string;
  status: 'Running' | 'Pending' | 'Failed' | 'Succeeded' | 'Unknown';
  restarts: number;
  age: string;
  node: string;
  cpu: MetricValue;
  memory: MetricValue;
}

export interface MetricValue {
  current: number;
  total: number;
  unit: string;
}

export interface AppMetrics {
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

export interface DataPoint {
  timestamp: string;
  value: number;
}

// Activity Log Types
export interface ActivityLog {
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

// Dashboard Stats
export interface DashboardStats {
  totalImages: number;
  totalDeployments: number;
  runningPods: number;
  totalUsers: number;
  recentActivities: ActivityLog[];
  systemHealth: {
    status: 'healthy' | 'warning' | 'critical';
    message: string;
  };
}

// Harbor Integration Types
export interface HarborProject {
  id: string;
  name: string;
  public: boolean;
  repoCount: number;
  creationTime: string;
}

export interface HarborRepository {
  id: string;
  name: string;
  artifactCount: number;
  pullCount: number;
  updateTime: string;
}

// K8s Cluster Types
export interface K8sNode {
  name: string;
  role: 'master' | 'worker';
  status: 'Ready' | 'NotReady';
  cpu: MetricValue;
  memory: MetricValue;
  pods: number;
  version: string;
}

export interface K8sCluster {
  name: string;
  version: string;
  nodes: K8sNode[];
  totalPods: number;
  totalServices: number;
  totalIngresses: number;
}

// API Response Types
export interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

export interface PaginatedResponse<T> {
  success: boolean;
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

// Notification Types
export interface Notification {
  id: string;
  title: string;
  message: string;
  type: 'info' | 'success' | 'warning' | 'error';
  timestamp: string;
  read: boolean;
}

// Activity Log Types
export interface ActivityLog {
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

// Auth Types
export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: string;
  avatar?: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface LoginResponse {
  user: AuthUser;
  token: string;
  refreshToken: string;
}

export interface RegisterRequest {
  name: string;
  email: string;
  password: string;
}
