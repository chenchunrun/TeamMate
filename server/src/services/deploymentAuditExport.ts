import { createHash } from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { store } from './store';
import { k8sService } from './k8s';
import { monitorService } from './monitor';
import {
  auditExportArtifacts,
  auditExportTasks,
  ensureBaselineChange,
  filterChangeRecords,
  filterReleaseRequests,
  resolveRangeMs,
  schedulePersistGovernanceState,
  toCsv,
} from './deploymentGovernance';
import type { AuditRange } from './deploymentGovernance';
import type { AuthUser, DeploymentAuditExportTask } from '../types';
import { canAccessProject, resolveDeploymentProject } from './accessControl';

export interface AuditExportFiltersInput {
  range?: string;
  changeOperator?: string;
  applicant?: string;
  reviewer?: string;
  template?: string;
}

export async function createAuditExportTask(params: {
  deploymentId: string;
  filters: AuditExportFiltersInput;
  user: AuthUser;
}): Promise<{ task?: DeploymentAuditExportTask; status: number; error?: string }> {
  const { deploymentId, filters, user } = params;
  const deployment = await k8sService.getDeploymentById(deploymentId);
  if (!deployment) {
    return { status: 404, error: 'Deployment not found' };
  }
  const project = resolveDeploymentProject(deployment);
  if (!project || !canAccessProject(user, project.id, 'read')) {
    return { status: 403, error: 'Project access denied' };
  }
  ensureBaselineChange(deployment);

  const range: AuditRange =
    filters.range === '24h' || filters.range === '7d' || filters.range === '30d' || filters.range === 'all'
      ? filters.range
      : 'all';
  const changeOperator = typeof filters.changeOperator === 'string' ? filters.changeOperator.trim() : '';
  const applicant = typeof filters.applicant === 'string' ? filters.applicant.trim() : '';
  const reviewer = typeof filters.reviewer === 'string' ? filters.reviewer.trim() : '';
  const template: 'summary' | 'detailed' = filters.template === 'summary' ? 'summary' : 'detailed';

  const task: DeploymentAuditExportTask = {
    id: uuidv4(),
    projectId: project.id,
    deploymentId: deployment.id,
    deploymentName: deployment.name,
    requestedBy: {
      id: user.id,
      name: user.name,
    },
    status: 'queued',
    filters: {
      range,
      changeOperator: changeOperator || undefined,
      applicant: applicant || undefined,
      reviewer: reviewer || undefined,
      template,
    },
    summary: {
      changeRecordCount: 0,
      releaseRequestCount: 0,
      opsAuditCount: 0,
    },
    createdAt: new Date().toISOString(),
  };
  auditExportTasks.unshift(task);
  schedulePersistGovernanceState();

  store.addActivityLog({
    userId: user.id,
    userName: user.name,
    action: '创建审计导出任务',
    resource: '部署',
    resourceId: deployment.id,
    details: `创建审计导出任务 ${deployment.name}，筛选范围 ${range}`,
    type: 'info',
  });

  setTimeout(async () => {
    task.status = 'running';
    task.startedAt = new Date().toISOString();

    try {
      const filteredChanges = filterChangeRecords({
        deploymentId: deployment.id,
        operator: changeOperator || undefined,
        range,
      });
      const filteredRequests = filterReleaseRequests({
        deploymentId: deployment.id,
        status: 'all',
        applicant: applicant || undefined,
        reviewer: reviewer || undefined,
        range,
      });
      const now = Date.now();
      const rangeMs = resolveRangeMs(range);
      const from =
        rangeMs !== null
          ? new Date(now - rangeMs).toISOString()
          : undefined;
      const filteredOpsAudits = await monitorService.getOpsAuditPage({
        deploymentId: deployment.id,
        actionType: 'all',
        operator: changeOperator || undefined,
        from,
        to: new Date(now).toISOString(),
        page: 1,
        limit: 1000,
      });

      const changeCsv = template === 'summary'
        ? toCsv(
          ['type', 'count', 'latestAt'],
          (['deploy', 'rollback', 'restart', 'stop', 'delete'] as const).map((type) => {
            const matched = filteredChanges.filter((record) => record.type === type);
            return [
              type,
              matched.length,
              matched[0]?.createdAt || '',
            ];
          })
        )
        : toCsv(
          ['recordId', 'deploymentName', 'namespace', 'type', 'fromImage', 'toImage', 'operator', 'reason', 'createdAt'],
          filteredChanges.map((record) => [
            record.id,
            record.deploymentName,
            record.namespace,
            record.type,
            record.fromImage || '',
            record.toImage || '',
            record.operator.name,
            record.reason || '',
            record.createdAt,
          ])
        );
      const requestCsv = template === 'summary'
        ? toCsv(
          ['status', 'count', 'latestAt'],
          (['pending', 'approved', 'rejected'] as const).map((status) => {
            const matched = filteredRequests.filter((item) => item.status === status);
            return [
              status,
              matched.length,
              matched[0]?.requestedAt || '',
            ];
          })
        )
        : toCsv(
          ['requestId', 'deploymentName', 'namespace', 'status', 'currentImage', 'targetImage', 'reason', 'requestedBy', 'requestedAt', 'reviewedBy', 'reviewedAt', 'reviewComment'],
          filteredRequests.map((item) => [
            item.id,
            item.deploymentName,
            item.namespace,
            item.status,
            item.currentImage,
            item.targetImage,
            item.reason,
            item.requestedBy.name,
            item.requestedAt,
            item.reviewedBy?.name || '',
            item.reviewedAt || '',
            item.reviewComment || '',
          ])
        );
      const opsAuditCsv = template === 'summary'
        ? toCsv(
          ['actionType', 'count', 'latestAt', 'topOperator'],
          (['restart', 'stop', 'rollback'] as const).map((actionType) => {
            const matched = filteredOpsAudits.items.filter((item) => item.actionType === actionType);
            const operatorCounter = new Map<string, number>();
            matched.forEach((item) => {
              operatorCounter.set(item.operatorName, (operatorCounter.get(item.operatorName) || 0) + 1);
            });
            const topOperator = Array.from(operatorCounter.entries())
              .sort((left, right) => right[1] - left[1])[0]?.[0] || '';
            return [
              actionType,
              matched.length,
              matched[0]?.timestamp || '',
              topOperator,
            ];
          })
        )
        : toCsv(
          ['recordId', 'deploymentName', 'namespace', 'actionType', 'source', 'operator', 'timestamp', 'detail', 'rawAction'],
          filteredOpsAudits.items.map((item) => [
            item.id,
            item.deploymentName,
            item.namespace,
            item.actionType,
            item.source,
            item.operatorName,
            item.timestamp,
            item.detail,
            item.rawAction,
          ])
        );

      const artifact = [
        '# deployment-change-log',
        changeCsv,
        '',
        '# deployment-release-requests',
        requestCsv,
        '',
        '# deployment-ops-audits',
        opsAuditCsv,
      ].join('\n');
      const artifactDigest = createHash('sha256').update(artifact, 'utf8').digest('hex');
      const artifactSizeBytes = Buffer.byteLength(artifact, 'utf8');

      auditExportArtifacts.set(task.id, artifact);
      task.status = 'succeeded';
      task.completedAt = new Date().toISOString();
      task.summary = {
        changeRecordCount: filteredChanges.length,
        releaseRequestCount: filteredRequests.length,
        opsAuditCount: filteredOpsAudits.items.length,
      };
      task.fileName = `deployment-audit-${template}-${deployment.name}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
      task.artifactDigest = artifactDigest;
      task.artifactSizeBytes = artifactSizeBytes;
      schedulePersistGovernanceState();
    } catch (error) {
      task.status = 'failed';
      task.completedAt = new Date().toISOString();
      task.artifactDigest = undefined;
      task.artifactSizeBytes = undefined;
      task.error = error instanceof Error ? error.message : 'Failed to build export artifact';
      schedulePersistGovernanceState();
    }
  }, 0);

  return { status: 202, task };
}
