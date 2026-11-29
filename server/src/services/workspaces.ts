import { v4 as uuidv4 } from 'uuid';
import { ReliableOperationsStore, reliableOperationsStore } from './operations/store';
import { store } from './store';
import { canAccessProject, canAccessEnvironment } from './accessControl';
import { assertApiTokenProject } from '../middleware/auth';
import type { AuthUser } from '../types';
import type { Workspace as PersistedWorkspace } from './operations/types';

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

interface ControlledWorkspace extends PersistedWorkspace {
  projectId: string;
  environmentId: string;
  rootReference: string;
  defaultDockerfile: string;
  createdBy: string;
  revokedAt?: string;
}

function toPublic(workspace: ControlledWorkspace): PublicWorkspace {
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

function toDelivery(workspace: ControlledWorkspace): WorkspaceForDelivery {
  return {
    ...toPublic(workspace),
    rootReference: workspace.rootReference,
  };
}

function asControlled(workspace: PersistedWorkspace | undefined): ControlledWorkspace | undefined {
  if (!workspace) return undefined;
  return workspace as ControlledWorkspace;
}

export class WorkspaceService {
  constructor(private readonly operationsStore: ReliableOperationsStore = reliableOperationsStore) {}

  private requireProjectAccess(user: AuthUser, projectId: string, action: 'read' | 'write'): void {
    if (!assertApiTokenProject(user, projectId)) {
      throw Object.assign(new Error('Project access denied'), { statusCode: 403 });
    }
    if (!canAccessProject(user, projectId, action)) {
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

  private findWorkspace(id: string): ControlledWorkspace | undefined {
    return asControlled(this.operationsStore.read().workspaces.find((workspace) => workspace.id === id));
  }

  register(input: RegisterWorkspaceInput, user: AuthUser): PublicWorkspace {
    this.requireProjectAccess(user, input.projectId, 'write');
    this.requireEnvironmentAccess(user, input.environmentId);

    const now = new Date().toISOString();
    const workspace: ControlledWorkspace = {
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
      state.workspaces.push(workspace as PersistedWorkspace);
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

  revoke(id: string, user: AuthUser): boolean {
    const workspace = this.findWorkspace(id);
    if (!workspace || workspace.revokedAt) return false;
    this.requireProjectAccess(user, workspace.projectId, 'write');

    this.operationsStore.update((state) => {
      const index = state.workspaces.findIndex((item) => item.id === id);
      if (index !== -1) {
        state.workspaces[index] = {
          ...state.workspaces[index],
          revokedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        } as PersistedWorkspace;
      }
      return true;
    });

    return true;
  }
}

export const workspaceService = new WorkspaceService();
