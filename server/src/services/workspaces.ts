import { v4 as uuidv4 } from 'uuid';
import { ReliableOperationsStore, reliableOperationsStore } from './operations/store';
import { store } from './store';
import { canAccessProject, canAccessEnvironment } from './accessControl';
import { canReachProject } from '../middleware/auth';
import type { AuthUser } from '../types';
import type { Workspace } from './operations/types';

export interface RegisterWorkspaceInput {
  projectId: string;
  environmentId: string;
  name: string;
  rootReference: string;
  defaultDockerfile?: string;
}

export interface PublicWorkspace {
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

export interface WorkspaceForDelivery extends PublicWorkspace {
  rootReference: string;
}

export type RevokeResult =
  | { kind: 'not_found' }
  | { kind: 'already_revoked' }
  | { kind: 'revoked' };

function toPublic(workspace: Workspace): PublicWorkspace {
  return {
    id: workspace.id,
    projectId: workspace.projectId,
    environmentId: workspace.environmentId,
    name: workspace.name,
    defaultDockerfile: workspace.defaultDockerfile,
    createdBy: workspace.createdBy,
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
    revokedAt: workspace.revokedAt,
  };
}

function toDelivery(workspace: Workspace): WorkspaceForDelivery {
  return {
    ...toPublic(workspace),
    rootReference: workspace.rootReference,
  };
}

export class WorkspaceService {
  constructor(private readonly operationsStore: ReliableOperationsStore = reliableOperationsStore) {}

  private requireProjectAccess(user: AuthUser, projectId: string, action: 'read' | 'write'): void {
    if (!canReachProject(user, projectId, action)) {
      throw Object.assign(new Error('Project access denied'), { statusCode: 403 });
    }
  }

  private requireEnvironmentAccess(user: AuthUser, environmentId: string): void {
    const environment = store.getDevEnvironmentById(environmentId);
    if (!environment) {
      throw Object.assign(new Error('Environment not found'), { statusCode: 404 });
    }
    if (!canAccessEnvironment(user, environment, 'write')) {
      throw Object.assign(new Error('Agent environment access denied'), { statusCode: 403 });
    }
  }

  private findWorkspace(id: string): Workspace | undefined {
    return this.operationsStore.read().workspaces.find((workspace) => workspace.id === id);
  }

  register(input: RegisterWorkspaceInput, user: AuthUser): PublicWorkspace {
    this.requireProjectAccess(user, input.projectId, 'write');
    this.requireEnvironmentAccess(user, input.environmentId);

    const now = new Date().toISOString();
    const workspace: Workspace = {
      id: uuidv4(),
      projectId: input.projectId,
      environmentId: input.environmentId,
      name: input.name,
      rootReference: input.rootReference,
      defaultDockerfile: input.defaultDockerfile || 'Dockerfile',
      createdBy: user.id,
      createdAt: now,
      updatedAt: now,
    };

    this.operationsStore.update((state) => {
      state.workspaces.push(workspace);
      return workspace;
    });

    return toPublic(workspace);
  }

  get(id: string, user: AuthUser): PublicWorkspace | null {
    const workspace = this.findWorkspace(id);
    if (!workspace) return null;
    this.requireProjectAccess(user, workspace.projectId, 'read');
    return toPublic(workspace);
  }

  getForDelivery(id: string, user: AuthUser): WorkspaceForDelivery | null {
    const workspace = this.findWorkspace(id);
    if (!workspace || workspace.revokedAt) return null;
    this.requireProjectAccess(user, workspace.projectId, 'read');
    return toDelivery(workspace);
  }

  /**
   * Active workspaces of the projects the caller may read, optionally narrowed
   * to one project. The same access decision as reading a single workspace.
   */
  list(user: AuthUser, projectId?: string): PublicWorkspace[] {
    return this.operationsStore.read().workspaces
      .filter((workspace) => !workspace.revokedAt && (!projectId || workspace.projectId === projectId))
      .filter((workspace) => canReachProject(user, workspace.projectId, 'read'))
      .map(toPublic);
  }

  revoke(id: string, user: AuthUser): RevokeResult {
    const workspace = this.findWorkspace(id);
    if (!workspace) {
      return { kind: 'not_found' };
    }

    this.requireProjectAccess(user, workspace.projectId, 'write');

    if (workspace.revokedAt) {
      return { kind: 'already_revoked' };
    }

    this.operationsStore.update((state) => {
      const index = state.workspaces.findIndex((item) => item.id === id);
      if (index !== -1) {
        state.workspaces[index] = {
          ...state.workspaces[index],
          revokedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      }
      return true;
    });

    return { kind: 'revoked' };
  }
}

export const workspaceService = new WorkspaceService();
