import type { DeliveryBuildInfo, Operation, DeliveryRun } from '../operations/types';
import type { WorkspaceForDelivery } from '../workspaces';
import type { AuthUser } from '../../types';
import type { UatApplicationConfig } from '../applicationEnvironments/manifests';

export interface BuildProvider {
  start(run: DeliveryRun, workspace: WorkspaceForDelivery, user: AuthUser): Promise<Operation>;
}

/**
 * API input for building a delivery from a managed git repository at a pinned
 * commit. `credentialRef` is a name the runner resolves locally; the platform
 * never receives or stores the credential itself.
 */
export interface GitSourceInput {
  kind: 'git';
  repository: string;
  commitSha: string;
  credentialRef?: string;
  dockerfile?: string;
  target?: string;
}

export interface CreateDeliveryInput {
  workspaceId: string;
  config: UatApplicationConfig;
  user: AuthUser;
  idempotencyKey?: string;
  tag?: string;
  source?: GitSourceInput;
}

export type DeliveryStageName = 'build' | 'push' | 'deploy' | 'verify';

export type DeliveryStageStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped';

/** One stage of the timeline. A time or error is present only when a record holds it. */
export interface DeliveryStageView {
  name: DeliveryStageName;
  status: DeliveryStageStatus;
  startedAt?: string;
  completedAt?: string;
  error?: { code: string; message: string; retryable: boolean };
}

/** The redacted output of one operation, kept short. */
export interface DeliveryLogGroup {
  stage: DeliveryStageName;
  operationId?: string;
  lines: string[];
}

/** Where a delivery builds from, as shown to a reader. Never a credential store name. */
export type DeliverySourceView =
  | { kind: 'workspace'; workspaceId: string; workspaceName?: string }
  | { kind: 'git'; repository: string; commitSha: string };

/**
 * A delivery as the API returns it. Every field is read from persisted records;
 * `source` is the public view, so it carries no credential store name.
 */
export interface DeliveryResult extends Omit<DeliveryRun, 'source'> {
  source?: DeliverySourceView;
  url?: string;
  buildProvider?: DeliveryBuildInfo['provider'];
  image?: { repository?: string; tag?: string; digest?: string };
  durationMs?: number;
}

/** The detail view: the summary, the stage timeline and the redacted logs. */
export interface DeliveryDetailView extends DeliveryResult {
  stages: DeliveryStageView[];
  logs: DeliveryLogGroup[];
}

export type DeliveryStatus =
  | 'building'
  | 'pushing'
  | 'verifying'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'blocked';

export type DeliveryStage = 'build' | 'push' | 'verify' | 'complete';

/** A delivery in one of these statuses is finished; nothing will move it along again. */
export function isTerminalDeliveryStatus(status: string): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled' || status === 'blocked';
}
