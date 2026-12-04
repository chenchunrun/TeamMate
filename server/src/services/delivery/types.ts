import type { Operation, DeliveryRun } from '../operations/types';
import type { WorkspaceForDelivery } from '../workspaces';
import type { AuthUser } from '../../types';
import type { UatApplicationConfig } from '../applicationEnvironments/manifests';

export interface BuildProvider {
  start(run: DeliveryRun, workspace: WorkspaceForDelivery, user: AuthUser): Promise<Operation>;
}

export interface CreateDeliveryInput {
  workspaceId: string;
  config: UatApplicationConfig;
  user: AuthUser;
  idempotencyKey?: string;
  tag?: string;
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
