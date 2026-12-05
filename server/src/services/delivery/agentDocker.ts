import { randomBytes } from 'crypto';
import { OperationOrchestrator } from '../operations/orchestrator';
import type { Operation, DeliveryRun } from '../operations/types';
import type { WorkspaceForDelivery } from '../workspaces';
import type { AuthUser } from '../../types';
import type { BuildProvider } from './types';

export class AgentDockerBuildProvider implements BuildProvider {
  constructor(private readonly orchestrator: OperationOrchestrator = new OperationOrchestrator()) {}

  async start(run: DeliveryRun, workspace: WorkspaceForDelivery, user: AuthUser): Promise<Operation> {
    const tag = run.tag || 'latest';
    return this.orchestrator.createOperation({
      type: 'image.build',
      projectId: workspace.projectId,
      environmentId: workspace.environmentId,
      executionTarget: 'agent',
      deliveryRunId: run.id,
      request: {
        workspaceId: workspace.id,
        rootReference: workspace.rootReference,
        dockerfile: workspace.defaultDockerfile,
        tag,
        sourceImage: `${workspace.name}:${tag}`,
        contextDigestSeed: randomBytes(8).toString('hex'),
      },
      createdBy: user.id,
    });
  }
}
