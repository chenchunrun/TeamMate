// User and Permission Types
export interface User {
  id: string;
  name: string;
  email: string;
  avatar?: string;
  role: 'admin' | 'developer' | 'viewer';
  createdAt: string;
}

export interface InviteUserResult extends User {
  inviteToken?: string;
  inviteExpiresAt?: string;
  inviteAcceptUrl?: string;
  invitedExistingUser: boolean;
  mailMode: 'smtp' | 'mock';
  mailDelivered: boolean;
  mailPreviewPath?: string;
  mailMessageId?: string;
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
  members: User[];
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

export interface RequestMetricItem {
  route: string;
  count: number;
  errorCount: number;
  lastStatus: number | null;
  lastDurationMs: number;
  avgDurationMs: number;
  maxDurationMs: number;
  lastSeenAt: string | null;
}

export interface RequestMetricsSnapshot {
  collectedAt: string;
  totalRequests: number;
  totalErrors: number;
  routeCount: number;
  items: RequestMetricItem[];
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
    configured?: boolean;
    missingConfig?: string[];
    authMode?: string;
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

// Platform Configuration Types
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

export interface PlatformConfigUpdateResult {
  config: PlatformProfile;
  changedKeys: string[];
  restartRequired: boolean;
}

export interface PlatformConfigHistoryItem {
  id: string;
  createdAt: string;
  action: 'update' | 'rollback';
  requestedBy: {
    id: string;
    name: string;
    role: string;
  };
  changedKeys: string[];
  restartRequired: boolean;
}

export interface PlatformConfigRollbackResult extends PlatformConfigUpdateResult {
  rolledBackToRecordId: string;
}

export interface PlatformConfigRollbackPrecheckReport {
  recordId: string;
  targetCreatedAt: string;
  changedKeyCount: number;
  changedKeysPreview: string[];
  restartRequired: boolean;
  riskLevel: 'low' | 'medium' | 'high';
  checks: Array<{
    id: string;
    name: string;
    status: 'passed' | 'warning' | 'failed';
    detail: string;
  }>;
  preflight?: {
    ok: boolean;
    message: string;
    summary?: {
      total: number;
      passed: number;
      skipped: number;
      failed: number;
    };
  };
}

export interface PlatformRollbackApprovalRequest {
  id: string;
  recordId: string;
  reason?: string;
  status: 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';
  createdAt: string;
  updatedAt: string;
  requestedBy: {
    id: string;
    name: string;
    role: string;
  };
  reviewedBy?: {
    id: string;
    name: string;
    role: string;
  };
  reviewedAt?: string;
  reviewComment?: string;
  executionResult?: {
    ok: boolean;
    changedKeys: string[];
    restartRequired: boolean;
    message?: string;
  };
}

export interface ProviderRuntimeStatus {
  provider: string;
  configured?: boolean;
  missingConfig?: string[];
  initError?: string | null;
  authMode?: string;
  endpoint?: string | null;
  apiBaseUrl?: string | null;
  portalUrl?: string | null;
  clusterName?: string;
  clusterVersion?: string;
  kubeconfig?: string | null;
}

export interface PlatformRuntime {
  platform: {
    name: string;
    mode: 'air-gapped' | 'hybrid';
    ingressDomain: string;
    ingressProtocol: 'http' | 'https';
  };
  providers: {
    harbor: ProviderRuntimeStatus;
    k8s: ProviderRuntimeStatus;
    monitor: ProviderRuntimeStatus;
    imagePush: ProviderRuntimeStatus;
  };
}

export interface ProviderCheckResult {
  name: string;
  provider: string;
  status: 'passed' | 'skipped' | 'failed';
  details: string;
}

export interface ProviderSelfCheckReport {
  checkedAt: string;
  summary: {
    total: number;
    passed: number;
    skipped: number;
    failed: number;
  };
  results: ProviderCheckResult[];
}

export interface PlatformPreflightStep {
  name: string;
  status: 'passed' | 'skipped' | 'failed';
  detail: string;
}

export interface PlatformPreflightReport {
  checkedAt: string;
  providers: {
    harbor: string;
    k8s: string;
    monitor: string;
    imagePush: string;
  };
  summary: {
    total: number;
    passed: number;
    skipped: number;
    failed: number;
  };
  results: PlatformPreflightStep[];
}

export interface PlatformPreflightHistoryItem {
  id: string;
  createdAt: string;
  requestedBy: {
    id: string;
    name: string;
    role: string;
  };
  options: {
    namespace?: string;
    enableWrite: boolean;
    image?: string;
  };
  summary: {
    total: number;
    passed: number;
    skipped: number;
    failed: number;
  };
}

export interface PlatformPreflightComparisonReport {
  left: {
    id: string;
    createdAt: string;
    requestedBy: string;
    summary: {
      total: number;
      passed: number;
      skipped: number;
      failed: number;
    };
  };
  right: {
    id: string;
    createdAt: string;
    requestedBy: string;
    summary: {
      total: number;
      passed: number;
      skipped: number;
      failed: number;
    };
  };
  delta: {
    total: number;
    passed: number;
    skipped: number;
    failed: number;
  };
  changedSteps: Array<{
    name: string;
    leftStatus: 'passed' | 'skipped' | 'failed' | 'missing';
    rightStatus: 'passed' | 'skipped' | 'failed' | 'missing';
  }>;
}

export interface PlatformPreflightRemediationTicket {
  id: string;
  preflightRecordId: string;
  stepName: string;
  summary: string;
  assignee: string;
  dueDate?: string;
  note?: string;
  status: 'open' | 'in_progress' | 'done';
  createdAt: string;
  createdBy: {
    id: string;
    name: string;
    role: string;
  };
  updatedAt: string;
  activities: Array<{
    id: string;
    ticketId: string;
    action: 'created' | 'status_changed' | 'commented';
    comment?: string;
    fromStatus?: 'open' | 'in_progress' | 'done';
    toStatus?: 'open' | 'in_progress' | 'done';
    operator: {
      id: string;
      name: string;
      role: string;
    };
    createdAt: string;
  }>;
}

export interface PlatformPreflightTicketSlaReport {
  generatedAt: string;
  summary: {
    total: number;
    open: number;
    inProgress: number;
    done: number;
    overdue: number;
    dueSoon: number;
  };
  byAssignee: Array<{
    assignee: string;
    total: number;
    open: number;
    inProgress: number;
    done: number;
    overdue: number;
    dueSoon: number;
  }>;
  topOverdue: Array<{
    id: string;
    summary: string;
    assignee: string;
    dueDate?: string;
    overdueDays: number;
    status: 'open' | 'in_progress' | 'done';
  }>;
}

export interface PlatformRollbackApprovalSlaReport {
  generatedAt: string;
  thresholds: {
    overdueMinutes: number;
    dueSoonMinutes: number;
  };
  summary: {
    total: number;
    pending: number;
    overdue: number;
    criticalOverdue: number;
    dueSoon: number;
  };
  topOverdue: Array<{
    id: string;
    recordId: string;
    requestedBy: {
      id: string;
      name: string;
      role: string;
    };
    createdAt: string;
    reason?: string;
    elapsedMinutes: number;
    severity: 'warning' | 'critical';
  }>;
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

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

// UI State Types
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

export interface ModalState {
  isOpen: boolean;
  type: string | null;
  data: any;
}
export type MigrationStage =
  | 'inventory'
  | 'plan'
  | 'validate'
  | 'image_push'
  | 'data_prepare'
  | 'resource_apply'
  | 'verify'
  | 'awaiting_cutover'
  | 'completed';

export type MigrationStatus =
  | 'draft'
  | 'ready'
  | 'running'
  | 'blocked'
  | 'awaiting_cutover'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface MigrationRisk {
  code: string;
  message: string;
  blocking: boolean;
}

export interface MigrationServicePlan {
  name: string;
  image: string;
  ports: number[];
  envKeys: string[];
  dependencies: string[];
  mounts: Array<{ name: string; destination: string; persistent: boolean }>;
}

export interface MigrationStageResult {
  stage: MigrationStage;
  status: 'pending' | 'running' | 'passed' | 'failed' | 'blocked';
  operationIds: string[];
  detail?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface MigrationRun {
  id: string;
  projectId: string;
  environmentId: string;
  name: string;
  source: { kind: 'docker-desktop'; reference: string };
  target: { namespace: string };
  status: MigrationStatus;
  currentStage: MigrationStage;
  plan: {
    services: MigrationServicePlan[];
    risks: MigrationRisk[];
    manifest: string;
    checks: Array<Record<string, unknown>>;
  };
  stages: MigrationStageResult[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

// Delivery types: what the Delivery API returns. A run is read from persisted
// records; its source is the server's public view and never names a credential store.
export type DeliveryStatus =
  | 'building'
  | 'pushing'
  | 'verifying'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'blocked';

export interface DeliveryErrorInfo {
  code: string;
  message: string;
  retryable: boolean;
}

export type DeliverySourceView =
  | { kind: 'workspace'; workspaceId: string; workspaceName?: string }
  | { kind: 'git'; repository: string; commitSha: string };

export interface DeliveryRun {
  id: string;
  workspaceId: string;
  environmentId: string;
  versionId: string;
  projectId?: string;
  status: DeliveryStatus;
  stage?: string;
  tag?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  /** Set when this run redeploys the version of an earlier delivery instead of building. */
  rollbackOfDeliveryId?: string;
  error?: DeliveryErrorInfo;
  source?: DeliverySourceView;
  /** The stable office address of the project's UAT environment. */
  url?: string;
  buildProvider?: 'agent-docker' | 'git-runner';
  image?: { repository?: string; tag?: string; digest?: string };
  durationMs?: number;
}

export type DeliveryStageName = 'build' | 'push' | 'deploy' | 'verify';

export type DeliveryStageStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped';

/** One stage of the timeline. A time or an error is present only when a record holds it. */
export interface DeliveryStageView {
  name: DeliveryStageName;
  status: DeliveryStageStatus;
  startedAt?: string;
  completedAt?: string;
  error?: DeliveryErrorInfo;
}

/** The redacted output of one operation, already bounded by the server. */
export interface DeliveryLogGroup {
  stage: DeliveryStageName;
  operationId?: string;
  lines: string[];
}

export interface DeliveryDetail extends DeliveryRun {
  stages: DeliveryStageView[];
  logs: DeliveryLogGroup[];
}

/** A managed workspace as the list endpoint returns it: never the host path. */
export interface DeliveryWorkspace {
  id: string;
  projectId: string;
  environmentId: string;
  name: string;
  defaultDockerfile: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revokedAt?: string;
}

/** Building from a managed git repository at a pinned commit. */
export interface GitSourceInput {
  kind: 'git';
  repository: string;
  commitSha: string;
  /** A name the runner resolves locally; the credential itself never passes through the platform. */
  credentialRef?: string;
  dockerfile?: string;
  target?: string;
}

export interface DeliveryConfigInput {
  appName: string;
  port: number;
  replicas: number;
  healthPath: string;
  protocol: 'http' | 'tcp';
  env?: Record<string, string>;
}

export interface CreateDeliveryPayload {
  workspaceId: string;
  config: DeliveryConfigInput;
  tag?: string;
  source?: GitSourceInput;
}

// Application environment types: the project's fixed UAT environment and who may reach it.
/** An environment as the access list returns it, with the caller's own access. */
export interface AccessEnvironment {
  id: string;
  projectId?: string;
  name: string;
  officeHost?: string;
  status?: string;
  access: 'granted' | 'denied';
}

export type ApplicationEnvironmentStatus = 'updating' | 'ready' | 'degraded' | 'stopped' | 'blocked';

/** The fields of a version a reader may see; never the stored deployment config. */
export interface EnvironmentVersionView {
  id: string;
  tag: string;
  image: string;
  imageDigest?: string;
  sourceRevision?: string;
  status: string;
  deliveryId?: string;
  createdAt: string;
  verifiedAt?: string;
}

export type EnvironmentRuntimeView =
  | {
      expectedReplicas?: number;
      readyReplicas: number;
      pods: Array<{ name: string; status: string; restarts: number }>;
    }
  | { unavailable: true; reason: string };

export interface ApplicationEnvironmentDetail {
  id: string;
  projectId?: string;
  key?: 'uat';
  name: string;
  namespace?: string;
  status?: string;
  currentVersionId?: string;
  desiredVersionId?: string;
  officeHost?: string;
  createdAt: string;
  updatedAt: string;
  currentVersion?: EnvironmentVersionView;
  desiredVersion?: EnvironmentVersionView;
  runtime: EnvironmentRuntimeView;
  urls: { office?: string; public?: string };
}

export type AccessRole = 'tester' | 'viewer';

export interface AccessGrantView {
  id: string;
  userId: string;
  userName?: string;
  userEmail?: string;
  role: AccessRole;
  status: 'active' | 'revoked' | 'expired';
  /** What the grant means now: a grant still `active` on record but past its time is expired. */
  effectiveStatus: 'active' | 'expired' | 'revoked';
  createdAt: string;
  expiresAt?: string;
  revokedAt?: string;
}

export type PublicExposureState = 'pending' | 'active' | 'expired' | 'revoked';

/** The latest exposure request of an environment, without any token or cookie material. */
export interface PublicExposureView {
  id: string;
  state: PublicExposureState;
  publicHost: string;
  tls: boolean;
  requestedAt: string;
  requestedByName?: string;
  approvedAt?: string;
  approvedByName?: string;
  revokedAt?: string;
  revokedByName?: string;
  expiresAt?: string;
}

export interface EnvironmentAccess {
  canManage: boolean;
  callerAccess: { access: 'denied' } | { access: 'granted'; role: AccessRole; expiresAt?: string };
  grants: AccessGrantView[];
  publicExposure: PublicExposureView | null;
}

/** A signed share link. It is shown once and kept nowhere on the client. */
export interface ShareLink {
  url: string;
  jti: string;
  expiresIn: number;
}
