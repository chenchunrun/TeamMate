// User and Permission Types
export interface User {
  id: string;
  name: string;
  email: string;
  password?: string;
  avatar?: string;
  role: 'admin' | 'developer' | 'viewer';
  sessionVersion: number;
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
  namespaces: string[];
  harborProjectId: string;
  createdAt: string;
}

export interface HarborProjectMemberAccess {
  userId: string;
  name: string;
  email: string;
  platformRole: 'admin' | 'developer' | 'viewer';
  harborRole: 'projectAdmin' | 'maintainer' | 'guest';
  permissions: string[];
}

export interface HarborProjectAccessSummary {
  projectId: string;
  projectName: string;
  harborProjectId: string;
  memberCount: number;
  roleCounts: {
    admin: number;
    developer: number;
    viewer: number;
  };
  members: HarborProjectMemberAccess[];
}

export interface HarborAccessReport {
  generatedAt: string;
  roleMapping: {
    admin: 'projectAdmin';
    developer: 'maintainer';
    viewer: 'guest';
  };
  projects: HarborProjectAccessSummary[];
}

export interface HarborAccessCheckResult {
  allowed: boolean;
  reason: string;
  user?: {
    id: string;
    name: string;
    role: 'admin' | 'developer' | 'viewer';
  };
  project?: {
    id: string;
    name: string;
    harborProjectId: string;
  };
  expectedHarborRole?: 'projectAdmin' | 'maintainer' | 'guest';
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
  lastHeartbeatTransport?: 'http' | 'ws';
  lastHeartbeatClientType?: string;
  lastHeartbeatUserAgent?: string;
  agentProtocolVersion?: string;
  agentCapabilities?: string[];
  status: 'online' | 'offline';
  createdAt: string;
}

export interface DevEnvironmentBindingPackage {
  sessionId: string;
  token: string;
  deviceName: string;
  harborEndpoint: string;
  harborProjectStrategy: string;
  expiresAt: string;
  dockerDaemonConfig: string;
  harborLoginCommand: string;
  activationCommand: string;
  installScript: string;
  heartbeatEndpoint: string;
  heartbeatWsEndpoint: string;
  agentCommandTemplate: string;
  dockerTrustConfigProfiles: {
    linux: string;
    macos: string;
    windowsPowerShell: string;
    windowsCmd: string;
  };
  activationCommandProfiles: {
    linux: string;
    macos: string;
    windowsPowerShell: string;
    windowsCmd: string;
  };
  installScriptProfiles: {
    linux: string;
    macos: string;
    windowsPowerShell: string;
    windowsCmd: string;
  };
  agentCommandTemplateProfiles: {
    linux: string;
    macos: string;
    windowsPowerShell: string;
    windowsCmd: string;
  };
}

export interface DevEnvironmentBindingResult {
  environment: DevEnvironment;
  heartbeat: {
    environmentId: string;
    endpoint: string;
    wsEndpoint: string;
    token: string;
    intervalSeconds: number;
    agentCommand: string;
  };
}

export interface DevEnvironmentHeartbeatGuide {
  environmentId: string;
  endpoint: string;
  wsEndpoint: string;
  token: string;
  intervalSeconds: number;
  agentCommand: string;
  commandProfiles: {
    linux: string;
    macos: string;
    windowsPowerShell: string;
    windowsCmd: string;
  };
}

export interface DevEnvironmentHeartbeatDiagnosticCheck {
  id: string;
  name: string;
  status: 'passed' | 'warning' | 'failed';
  detail: string;
  recommendedCommand?: string;
}

export interface DevEnvironmentHeartbeatDiagnosticReport {
  environmentId: string;
  executedAt: string;
  summary: {
    passed: number;
    warning: number;
    failed: number;
  };
  checks: DevEnvironmentHeartbeatDiagnosticCheck[];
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
  sourceImage: string;
  localImageId: string;
  targetProject: string;
  targetName: string;
  targetTag: string;
}

export interface ImagePushTask {
  id: string;
  provider: 'mock' | 'docker-cli' | 'workstation-agent';
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  sourceImage: string;
  targetProject: string;
  targetName: string;
  targetTag: string;
  targetImage: string;
  logs: string[];
  createdBy: string;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  imageId?: string;
  error?: string;
  attemptCount?: number;
  maxAttempts?: number;
  environmentId?: string;
  operationId?: string;
}

export interface ImagePushApprovalRequest {
  id: string;
  sourceImage: string;
  targetProject: string;
  targetName: string;
  targetTag: string;
  requestedBy: {
    id: string;
    name: string;
  };
  requestedAt: string;
  status: 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';
  reviewComment?: string;
  reviewedBy?: {
    id: string;
    name: string;
  };
  reviewedAt?: string;
  taskId?: string;
  environmentId?: string;
  error?: string;
}

export interface ImagePushPrecheckItem {
  id: string;
  name: string;
  status: 'passed' | 'warning' | 'failed';
  detail: string;
}

export interface ImagePushPrecheckReport {
  provider: 'mock' | 'docker-cli' | 'workstation-agent';
  checkedAt: string;
  passed: boolean;
  checks: ImagePushPrecheckItem[];
}

// Deployment Types
export interface Deployment {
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
  envSecrets?: DeploymentEnvSecretRef[];
  createdBy: string;
  persistence?: DeploymentPersistence;
}

export interface DeploymentEnvSecretRef {
  envName: string;
  secretName: string;
  secretKey: string;
}

export interface PortMapping {
  containerPort: number;
  servicePort: number;
  protocol: 'TCP' | 'UDP';
}

export interface DeploymentConfig {
  projectId?: string;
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
  envSecrets?: DeploymentEnvSecretRef[];
  persistence?: DeploymentPersistence;
}

export interface DeploymentPersistence {
  enabled: boolean;
  pvcName: string;
  mountPath: string;
  size: string;
  storageClassName?: string;
  accessMode?: 'ReadWriteOnce' | 'ReadWriteMany' | 'ReadOnlyMany';
}

export interface DeploymentManifestImportResult {
  mode: 'mock' | 'real';
  applied: Array<{
    kind: string;
    namespace: string;
    name: string;
    action: 'created' | 'updated';
  }>;
  skipped: Array<{
    kind: string;
    namespace: string;
    name: string;
    reason: string;
  }>;
  warnings: string[];
  deployments: Deployment[];
}

export interface DeploymentManifestValidationResult {
  mode: 'mock' | 'real';
  valid: boolean;
  parsedDocuments: number;
  applicableDocuments: number;
  skipped: Array<{
    kind: string;
    namespace: string;
    name: string;
    reason: string;
  }>;
  warnings: string[];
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

export interface DeploymentReleaseRequest {
  id: string;
  deploymentId: string;
  deploymentName: string;
  namespace: string;
  currentImage: string;
  targetImage: string;
  reason: string;
  requestedBy: {
    id: string;
    name: string;
  };
  requestedAt: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewedBy?: {
    id: string;
    name: string;
  };
  reviewedAt?: string;
  reviewComment?: string;
}

export interface DeploymentChangeRecord {
  id: string;
  deploymentId: string;
  deploymentName: string;
  namespace: string;
  type: 'deploy' | 'rollback' | 'restart' | 'stop' | 'delete';
  fromImage?: string;
  toImage?: string;
  reason?: string;
  operator: {
    id: string;
    name: string;
  };
  createdAt: string;
  relatedRequestId?: string;
}

export interface DeploymentRollbackCandidate {
  changeId: string;
  image: string;
  createdAt: string;
  operatorName: string;
  type: 'deploy' | 'rollback';
}

export interface DeploymentReleasePrecheckItem {
  id: string;
  name: string;
  status: 'passed' | 'warning' | 'failed';
  detail: string;
}

export interface DeploymentReleasePrecheckReport {
  deploymentId: string;
  deploymentName: string;
  targetImage: string;
  checkedAt: string;
  passed: boolean;
  checks: DeploymentReleasePrecheckItem[];
}

export interface DeploymentReleaseObservationCheck {
  id: string;
  name: string;
  status: 'passed' | 'warning' | 'failed';
  detail: string;
}

export interface DeploymentReleaseObservationReport {
  id: string;
  deploymentId: string;
  deploymentName: string;
  namespace: string;
  releaseRequestId: string;
  currentImage: string;
  targetImage: string;
  status: 'in_progress' | 'stable' | 'unstable' | 'rolled_back';
  summary: string;
  startedAt: string;
  windowMinutes: number;
  completedAt?: string;
  checks: DeploymentReleaseObservationCheck[];
}

export interface DeploymentChangeLogPage {
  items: DeploymentChangeRecord[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface DeploymentReleaseRequestPage {
  items: DeploymentReleaseRequest[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface DeploymentAuditExportTask {
  projectId?: string;
  id: string;
  deploymentId: string;
  deploymentName: string;
  requestedBy: {
    id: string;
    name: string;
  };
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  filters: {
    range: 'all' | '24h' | '7d' | '30d';
    changeOperator?: string;
    applicant?: string;
    reviewer?: string;
    template?: 'summary' | 'detailed';
  };
  summary: {
    changeRecordCount: number;
    releaseRequestCount: number;
    opsAuditCount: number;
  };
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  fileName?: string;
  artifactDigest?: string;
  artifactSizeBytes?: number;
  error?: string;
}

export interface DeploymentAuditExportTaskPage {
  items: DeploymentAuditExportTask[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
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

export interface DeploymentAnomalyCheck {
  id: string;
  name: string;
  status: 'passed' | 'warning' | 'failed';
  detail: string;
  value?: number;
  threshold?: number;
}

export interface DeploymentAnomalyAction {
  action: 'restart' | 'stop' | 'rollback';
  priority: 'low' | 'medium' | 'high';
  reason: string;
}

export interface DeploymentAnomalyReport {
  deploymentId: string;
  deploymentName: string;
  namespace: string;
  generatedAt: string;
  score: number;
  level: 'normal' | 'warning' | 'critical';
  checks: DeploymentAnomalyCheck[];
  suggestedActions: DeploymentAnomalyAction[];
}

export interface DeploymentHealthCheckItem {
  id: string;
  name: string;
  status: 'passed' | 'warning' | 'failed';
  detail: string;
}

export interface DeploymentHealthCheckReport {
  deploymentId: string;
  deploymentName: string;
  namespace: string;
  checkedAt: string;
  level: 'healthy' | 'warning' | 'critical';
  checks: DeploymentHealthCheckItem[];
}

export interface OpsAuditRecord {
  id: string;
  deploymentId: string;
  deploymentName: string;
  namespace: string;
  actionType: 'restart' | 'stop' | 'rollback';
  source: 'monitor-linkage' | 'deployment-governance' | 'manual';
  operatorId: string;
  operatorName: string;
  timestamp: string;
  detail: string;
  rawAction: string;
}

export interface OpsAuditPage {
  items: OpsAuditRecord[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface AuditDigestVerificationRecord {
  id: string;
  deploymentId: string;
  deploymentName: string;
  namespace: string;
  taskId: string;
  result: 'passed' | 'failed' | 'error' | 'missing_digest';
  operatorId: string;
  operatorName: string;
  timestamp: string;
  detail: string;
  expectedDigestPrefix?: string;
  actualDigestPrefix?: string;
}

export interface AuditDigestVerificationPage {
  items: AuditDigestVerificationRecord[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface AuditDigestGovernanceAlert {
  id: string;
  deploymentId: string;
  deploymentName: string;
  namespace: string;
  threshold: number;
  currentConsecutiveFailures: number;
  latestFailureAt: string;
  status: 'open' | 'handled';
  summary: string;
  handledAt?: string;
  handledBy?: {
    id: string;
    name: string;
  };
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
  alerts: {
    pendingDeployments: number;
    failedDeployments: number;
    warningEvents: number;
  };
  recentActivities: ActivityLog[];
  systemHealth: {
    status: 'healthy' | 'warning' | 'critical';
    message: string;
  };
  governance: {
    digestVerificationTotal24h: number;
    digestVerificationFailed24h: number;
    digestConsecutiveFailureThreshold: number;
    digestConsecutiveFailureAlerts: number;
    digestConsecutiveFailureOpenAlerts: number;
    digestConsecutiveFailureHandledAlerts: number;
    maxDigestConsecutiveFailure: number;
  };
}

export interface RequestMetricItem {
  method: string;
  route: string;
  count: number;
  errorCount: number;
  lastStatus: number;
  lastDurationMs: number;
  avgDurationMs: number;
  maxDurationMs: number;
  lastSeenAt: string;
}

export interface RequestMetricsSnapshot {
  collectedAt: string;
  totalRequests: number;
  totalErrors: number;
  routeCount: number;
  items: RequestMetricItem[];
}

export interface ReleaseRollbackAlert {
  deploymentId: string;
  deploymentName: string;
  namespace: string;
  status: Deployment['status'];
  severity: 'warning' | 'critical';
  totalCount: number;
  lastOccurredAt: string;
  latestAction: string;
  latestDetail: string;
  suggestion: string;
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
  projectId: string;
  name: string;
  artifactCount: number;
  tagCount: number;
  totalSize: number;
  updateTime: string;
  fullName: string;
  tags: string[];
  vulnerabilities: {
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
}

export interface HarborDiagnosticsProjectSummary {
  projectId: string;
  projectName: string;
  repositoryCount: number;
  tagCount: number;
  totalSize: number;
  latestUpdateTime: string | null;
}

export interface HarborDiagnostics {
  runtime: {
    provider: string;
    endpoint: string;
    apiBaseUrl?: string | null;
    portalUrl?: string | null;
  };
  summary: {
    projectCount: number;
    repositoryCount: number;
    tagCount: number;
    totalSize: number;
  };
  projects: HarborDiagnosticsProjectSummary[];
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

export interface K8sNamespace {
  name: string;
  status: string;
}

export interface K8sPodSummary {
  name: string;
  namespace: string;
  deployment: string;
  status: string;
  restarts: number;
  age: string;
  node: string;
  ip?: string;
}

export interface K8sServiceSummary {
  name: string;
  namespace: string;
  type: string;
  clusterIP?: string;
  ports: PortMapping[];
  age: string;
}

export interface K8sIngressSummary {
  name: string;
  namespace: string;
  host?: string;
  path: string;
  backend: {
    serviceName: string;
    servicePort: number;
  };
  age: string;
}

export interface K8sPodLog {
  podName: string;
  namespace: string;
  container?: string;
  tailLines: number;
  content: string;
  fetchedAt: string;
}

export interface K8sEventSummary {
  id: string;
  namespace: string;
  involvedKind: string;
  involvedName: string;
  type: string;
  reason: string;
  message: string;
  hint?: string;
  count: number;
  lastTimestamp: string;
}

export interface K8sNamespaceDiagnostics {
  namespace: string;
  status: string;
  podCount: number;
  serviceCount: number;
  ingressCount: number;
}

export interface K8sDiagnostics {
  runtime: {
    provider: string;
    configured?: boolean;
    missingConfig?: string[];
    initError?: string | null;
    clusterName: string;
    clusterVersion: string;
    kubeconfig?: string | null;
  };
  summary: {
    nodeCount: number;
    namespaceCount: number;
    podCount: number;
    serviceCount: number;
    ingressCount: number;
    unhealthyNodeCount: number;
  };
  namespaces: K8sNamespaceDiagnostics[];
}

export interface PlatformProfile {
  name: string;
  mode: 'air-gapped' | 'hybrid';
  region: string;
  description: string;
  topology: PlatformTopology;
  registry: RegistryConfig;
  networkPolicy: NetworkPolicyProfile;
  deploymentPolicy: DeploymentPolicy;
  supportedTools: SupportedTool[];
}

export interface PlatformTopology {
  controlPlane: TopologyNode;
  workerNodes: TopologyNode[];
  officeIngress: {
    domain: string;
    protocol: 'http' | 'https';
    exposure: 'office-network' | 'internal-only';
    description: string;
  };
}

export interface TopologyNode {
  id: string;
  name: string;
  role: 'master' | 'worker';
  ipAddress: string;
  responsibilities: string[];
  status: 'healthy' | 'warning' | 'offline';
}

export interface RegistryConfig {
  type: 'harbor';
  endpoint: string;
  projectStrategy: string;
  trustMode: 'http-insecure' | 'https-ca';
  retentionPolicy: string;
}

export interface NetworkPolicyProfile {
  workspaceClosure: boolean;
  outboundInternetAccess: 'disabled' | 'restricted' | 'enabled';
  externalDataExchange: 'blocked' | 'manual-approval' | 'allowed';
  officeAccess: string;
  notes: string[];
}

export interface DeploymentPolicy {
  namespaceStrategy: string;
  ingressStrategy: string;
  defaultReplicaRange: [number, number];
  defaultServiceType: 'ClusterIP' | 'NodePort' | 'LoadBalancer';
  deliveryFlow: string[];
}

export interface SupportedTool {
  name: string;
  category: 'editor' | 'notebook' | 'container' | 'cli';
  status: 'ready' | 'guide-only' | 'planned';
  integration: string;
}

export interface PlatformNetworkControl {
  id: string;
  name: string;
  status: 'enforced' | 'monitoring';
  detail: string;
}

export interface PlatformNetworkClosureReport {
  generatedAt: string;
  mode: 'air-gapped' | 'hybrid';
  policy: {
    workspaceClosure: boolean;
    outboundInternetAccess: 'disabled' | 'restricted' | 'enabled';
    externalDataExchange: 'blocked' | 'manual-approval' | 'allowed';
    officeAccess: string;
  };
  allowedDestinations: string[];
  blockedCategories: string[];
  controls: PlatformNetworkControl[];
}

export interface PlatformNetworkAuditEntry {
  id: string;
  timestamp: string;
  direction: 'ingress' | 'egress';
  component: string;
  destination: string;
  classification: 'internal' | 'office' | 'external';
  decision: 'allow' | 'block';
  protocol: string;
  reason: string;
}

export interface PlatformNetworkAuditReport {
  generatedAt: string;
  windowMinutes: number;
  summary: {
    total: number;
    allowed: number;
    blocked: number;
    externalBlocked: number;
  };
  entries: PlatformNetworkAuditEntry[];
}

// API Response Types
export interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
  /** Stable machine-readable reason of a refusal, when the service gives one. */
  code?: string;
  /** Whether sending the same request again can succeed. */
  retryable?: boolean;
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
  hint?: string;
  type: 'info' | 'success' | 'warning' | 'error';
  timestamp: string;
  read: boolean;
  projectId?: string;
  userId?: string;
  targetModule?: string;
  targetResourceId?: string;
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
export type ApiTokenScope = 'workspace:write' | 'delivery:write' | 'environment:read' | 'environment:operate' | 'access:request';

export interface ApiTokenMetadata {
  scopes?: ApiTokenScope[];
  projectIds?: string[];
  clientType?: string;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: string;
  sessionVersion: number;
  avatar?: string;
  apiToken?: ApiTokenMetadata;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface LoginResponse {
  user: AuthUser;
  token: string;
}

export interface RegisterRequest {
  name: string;
  email: string;
  password: string;
}
