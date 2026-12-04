import type { Operation, DeliveryRun } from '../operations/types';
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

export interface DeliveryResult extends DeliveryRun {
  url?: string;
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
