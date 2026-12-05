export type AgentClientType = 'codex' | 'zcode' | 'claude-code' | 'kimi-code' | 'generic';

export interface BindingSessionRecord {
  id: string;
  tokenHash: string;
  userId: string;
  userName: string;
  deviceName: string;
  createdAt: string;
  expiresAt: string;
  consumedAt?: string;
}

export interface AgentRuntimeRecord {
  environmentId: string;
  credentialHash: string;
  credentialIssuedAt: string;
  credentialExpiresAt?: string;
  protocolVersion: string;
  capabilities: string[];
  clientType: AgentClientType;
  lastSeenAt?: string;
  revokedAt?: string;
}

export type OperationStatus =
  | 'queued'
  | 'waiting_for_agent'
  | 'dispatched'
  | 'acknowledged'
  | 'running'
  | 'recovery_pending'
  | 'reconciling'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export type OperationType = 'docker.inventory' | 'image.build' | 'image.build.git' | 'image.push' | 'migration.apply' | 'migration.verify';

export interface Operation {
  id: string;
  commandId: string;
  type: OperationType;
  projectId: string;
  environmentId?: string;
  executionTarget: 'agent' | 'server';
  migrationRunId?: string;
  deliveryRunId?: string;
  status: OperationStatus;
  request: Record<string, unknown>;
  requestHash: string;
  attempt: number;
  maxAttempts: number;
  leaseExpiresAt?: string;
  result?: Record<string, unknown>;
  error?: { code: string; message: string; retryable: boolean };
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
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
  status: 'draft' | 'ready' | 'running' | 'blocked' | 'awaiting_cutover' | 'completed' | 'failed' | 'cancelled';
  currentStage: MigrationStage;
  plan: Record<string, unknown>;
  stages: MigrationStageResult[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface IdempotencyRecord {
  scope: string;
  key: string;
  requestHash: string;
  operationId?: string;
  migrationRunId?: string;
  deliveryRunId?: string;
  createdAt: string;
}

export interface Workspace {
  id: string;
  projectId: string;
  environmentId: string;
  name: string;
  rootReference: string;
  defaultDockerfile: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revokedAt?: string;
}

export interface ApplicationEnvironment {
  id: string;
  workspaceId?: string;
  projectId?: string;
  name: string;
  kind?: string;
  key?: 'uat';
  namespace?: string;
  target?: Record<string, unknown>;
  status?: string;
  currentVersionId?: string;
  desiredVersionId?: string;
  officeHost?: string;
  publicExposureId?: string;
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EnvironmentVersion {
  id: string;
  environmentId: string;
  workspaceId?: string;
  deliveryId?: string;
  image: string;
  imageDigest?: string;
  tag: string;
  sourceRevision?: string;
  status: string;
  target?: Record<string, unknown>;
  createdAt: string;
  updatedAt?: string;
  verifiedAt?: string;
}

/**
 * Where a delivery builds from. Every new run records one; runs created
 * before sources existed carry none and keep their historical persisted shape.
 * A `git` source names a credential in the runner's local store and never
 * holds the credential itself.
 */
export type DeliverySource =
  | { kind: 'workspace'; workspaceId: string; environmentId: string; revision?: string }
  | { kind: 'git'; repository: string; commitSha: string; credentialRef?: string };

export interface DeliveryBuildInfo {
  provider: 'agent-docker' | 'git-runner';
  dockerfile: string;
  target?: string;
}

export interface DeliveryRun {
  id: string;
  workspaceId: string;
  environmentId: string;
  versionId: string;
  projectId?: string;
  status: string;
  stage?: string;
  requestHash: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  buildOperationId?: string;
  pushOperationId?: string;
  pushTaskId?: string;
  tag?: string;
  config?: Record<string, unknown>;
  source?: DeliverySource;
  build?: DeliveryBuildInfo;
  /** Set when the run redeploys the version of an earlier delivery instead of building. */
  rollbackOfDeliveryId?: string;
  error?: { code: string; message: string; retryable: boolean };
}

export interface ReliableOperationsState {
  version: 1;
  agents: AgentRuntimeRecord[];
  bindingSessions: BindingSessionRecord[];
  operations: Operation[];
  migrationRuns: MigrationRun[];
  idempotencyRecords: IdempotencyRecord[];
  workspaces: Workspace[];
  applicationEnvironments: ApplicationEnvironment[];
  environmentVersions: EnvironmentVersion[];
  deliveryRuns: DeliveryRun[];
}
