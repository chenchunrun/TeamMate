import { v4 as uuidv4 } from 'uuid';
import { store } from './store';
import { k8sService } from './k8s';
import { broadcast } from '../index';
import { deploymentAudience } from '../routes/deployments/shared';
import {
  addChangeRecord,
  ensureBaselineChange,
  lightweightDeliveryMode,
  listRollbackCandidates,
  releaseRequests,
  runReleasePrecheck,
  schedulePersistGovernanceState,
  scheduleReleaseObservation,
} from './deploymentGovernance';
import type { Deployment, DeploymentReleaseRequest } from '../types';

export interface ReleaseFlowActor {
  id: string;
  name: string;
}

export interface ReleaseFlowResult {
  status: number;
  body: {
    success: boolean;
    error?: string;
    data?: unknown;
    message?: string;
  };
}

export async function submitReleaseRequest(params: {
  deploymentId: string;
  targetImage: string;
  reason?: string;
  user: ReleaseFlowActor;
}): Promise<ReleaseFlowResult> {
  const { deploymentId, targetImage, reason, user } = params;
  const deployment = await k8sService.getDeploymentById(deploymentId);
  if (!deployment) {
    return { status: 404, body: { success: false, error: 'Deployment not found' } };
  }
  if (targetImage === deployment.image) {
    return {
      status: 400,
      body: { success: false, error: 'Target image must be different from current deployment image' },
    };
  }
  const precheck = await runReleasePrecheck(deployment, targetImage);
  if (!precheck.passed) {
    return { status: 400, body: { success: false, error: 'Release precheck failed', data: precheck } };
  }

  ensureBaselineChange(deployment);
  const requestEntry: DeploymentReleaseRequest = {
    id: uuidv4(),
    deploymentId: deployment.id,
    deploymentName: deployment.name,
    namespace: deployment.namespace,
    currentImage: deployment.image,
    targetImage,
    reason: reason || '发布新版本',
    requestedBy: { id: user.id, name: user.name },
    requestedAt: new Date().toISOString(),
    status: 'pending',
  };
  releaseRequests.unshift(requestEntry);
  schedulePersistGovernanceState();

  if (lightweightDeliveryMode) {
    const updated = await k8sService.rolloutDeploymentImage(deployment.id, requestEntry.targetImage);
    if (!updated) {
      requestEntry.status = 'rejected';
      requestEntry.reviewedBy = { id: user.id, name: user.name };
      requestEntry.reviewedAt = new Date().toISOString();
      requestEntry.reviewComment = '轻审批模式自动发布失败：rollout 执行失败';
      schedulePersistGovernanceState();
      return { status: 500, body: { success: false, error: 'Failed to rollout deployment image', data: requestEntry } };
    }

    const rolloutVerify = await k8sService.verifyDeploymentRollout(updated.id, requestEntry.targetImage, {
      timeoutMs: 45_000,
      intervalMs: 3_000,
    });
    if (!rolloutVerify.passed) {
      const rolledBack = await k8sService.rolloutDeploymentImage(deployment.id, deployment.image);
      requestEntry.status = 'rejected';
      requestEntry.reviewedBy = { id: user.id, name: user.name };
      requestEntry.reviewedAt = new Date().toISOString();
      requestEntry.reviewComment = `轻审批模式自动发布失败并回滚: ${rolloutVerify.detail}`;
      if (rolledBack) {
        addChangeRecord({
          deployment: rolledBack,
          operator: { id: user.id, name: user.name },
          type: 'rollback',
          fromImage: requestEntry.targetImage,
          toImage: deployment.image,
          reason: `轻审批模式自动发布失败回滚: ${rolloutVerify.detail}`,
          relatedRequestId: requestEntry.id,
        });
        broadcast('deployment', { type: 'rolled_back', deployment: rolledBack }, deploymentAudience(rolledBack));
      }
      schedulePersistGovernanceState();
      return {
        status: 409,
        body: {
          success: false,
          error: 'Release rollout verification failed, deployment rolled back',
          data: {
            request: requestEntry,
            verification: rolloutVerify,
            deployment: rolledBack || deployment,
          },
        },
      };
    }

    requestEntry.status = 'approved';
    requestEntry.reviewedBy = { id: user.id, name: user.name };
    requestEntry.reviewedAt = new Date().toISOString();
    requestEntry.reviewComment = '轻审批模式自动发布';

    addChangeRecord({
      deployment: updated,
      operator: { id: user.id, name: user.name },
      type: 'deploy',
      fromImage: deployment.image,
      toImage: requestEntry.targetImage,
      reason: requestEntry.reason,
      relatedRequestId: requestEntry.id,
    });
    scheduleReleaseObservation(requestEntry, updated, { id: user.id, name: user.name });
    schedulePersistGovernanceState();

    store.addActivityLog({
      userId: user.id,
      userName: user.name,
      action: '轻审批自动发布',
      resource: '部署',
      resourceId: deployment.id,
      details: `自动发布 ${deployment.name}: ${deployment.image} -> ${requestEntry.targetImage}`,
      type: 'success',
    });

    broadcast('deployment', { type: 'released', deployment: updated }, deploymentAudience(updated));
  }

  store.addActivityLog({
    userId: user.id,
    userName: user.name,
    action: lightweightDeliveryMode ? '提交发布（自动执行）' : '提交发布审批',
    resource: '部署',
    resourceId: deployment.id,
    details: lightweightDeliveryMode
      ? `提交并自动发布 ${deployment.name}: ${deployment.image} -> ${requestEntry.targetImage}`
      : `提交发布审批 ${deployment.name}: ${deployment.image} -> ${requestEntry.targetImage}`,
    type: lightweightDeliveryMode ? 'success' : 'info',
  });

  return { status: 201, body: { success: true, data: requestEntry } };
}

export async function rollbackDeployment(params: {
  deploymentId: string;
  changeId?: string;
  reason?: string;
  user: ReleaseFlowActor;
}): Promise<ReleaseFlowResult> {
  const { deploymentId, changeId, reason, user } = params;
  const deployment = await k8sService.getDeploymentById(deploymentId);
  if (!deployment) {
    return { status: 404, body: { success: false, error: 'Deployment not found' } };
  }
  ensureBaselineChange(deployment);

  const candidates = listRollbackCandidates(deployment.id, deployment.image);
  const candidate = changeId
    ? candidates.find((item) => item.changeId === changeId)
    : candidates[0];

  if (!candidate) {
    return { status: 400, body: { success: false, error: 'No rollback target available' } };
  }

  const rolledBack = await k8sService.rolloutDeploymentImage(deployment.id, candidate.image);
  if (!rolledBack) {
    return { status: 500, body: { success: false, error: 'Failed to rollback deployment' } };
  }

  addChangeRecord({
    deployment: rolledBack,
    operator: { id: user.id, name: user.name },
    type: 'rollback',
    fromImage: deployment.image,
    toImage: candidate.image,
    reason: reason || `Rollback to ${candidate.image}`,
  });

  store.addActivityLog({
    userId: user.id,
    userName: user.name,
    action: '回滚部署',
    resource: '部署',
    resourceId: deployment.id,
    details: `回滚部署 ${deployment.name}: ${deployment.image} -> ${candidate.image}`,
    type: 'warning',
  });

  broadcast('deployment', { type: 'rolled_back', deployment: rolledBack }, deploymentAudience(rolledBack));

  return {
    status: 200,
    body: {
      success: true,
      data: rolledBack,
      message: 'Deployment rolled back successfully',
    },
  };
}

export async function approveReleaseRequest(params: {
  requestEntry: DeploymentReleaseRequest;
  comment?: string;
  user: ReleaseFlowActor;
}): Promise<ReleaseFlowResult> {
  const { requestEntry, comment, user } = params;
  const deployment = await k8sService.getDeploymentById(requestEntry.deploymentId);
  if (!deployment) {
    return { status: 404, body: { success: false, error: 'Deployment not found' } };
  }

  const precheck = await runReleasePrecheck(deployment, requestEntry.targetImage);
  if (!precheck.passed) {
    requestEntry.status = 'rejected';
    requestEntry.reviewedBy = { id: user.id, name: user.name };
    requestEntry.reviewedAt = new Date().toISOString();
    requestEntry.reviewComment = '审批前预检失败，自动驳回';
    schedulePersistGovernanceState();

    return {
      status: 409,
      body: {
        success: false,
        error: 'Release precheck failed',
        data: { request: requestEntry, precheck },
      },
    };
  }

  ensureBaselineChange(deployment);
  const updated = await k8sService.rolloutDeploymentImage(deployment.id, requestEntry.targetImage);
  if (!updated) {
    return { status: 500, body: { success: false, error: 'Failed to rollout deployment image' } };
  }

  const rolloutVerify = await k8sService.verifyDeploymentRollout(updated.id, requestEntry.targetImage, {
    timeoutMs: 45_000,
    intervalMs: 3_000,
  });
  if (!rolloutVerify.passed) {
    const rolledBack = await k8sService.rolloutDeploymentImage(deployment.id, deployment.image);
    requestEntry.status = 'rejected';
    requestEntry.reviewedBy = { id: user.id, name: user.name };
    requestEntry.reviewedAt = new Date().toISOString();
    requestEntry.reviewComment = `发布后健康校验失败，已自动回滚: ${rolloutVerify.detail}`;

    if (rolledBack) {
      addChangeRecord({
        deployment: rolledBack,
        operator: { id: user.id, name: user.name },
        type: 'rollback',
        fromImage: requestEntry.targetImage,
        toImage: deployment.image,
        reason: `发布后健康校验失败自动回滚: ${rolloutVerify.detail}`,
        relatedRequestId: requestEntry.id,
      });

      store.addActivityLog({
        userId: user.id,
        userName: user.name,
        action: '发布失败自动回滚',
        resource: '部署',
        resourceId: deployment.id,
        details: `发布失败后自动回滚 ${deployment.name}: ${requestEntry.targetImage} -> ${deployment.image}`,
        type: 'warning',
      });

      broadcast('deployment', { type: 'rolled_back', deployment: rolledBack }, deploymentAudience(rolledBack));
    }
    schedulePersistGovernanceState();

    return {
      status: 409,
      body: {
        success: false,
        error: 'Release rollout verification failed, deployment rolled back',
        data: {
          request: requestEntry,
          verification: rolloutVerify,
          deployment: rolledBack || deployment,
        },
      },
    };
  }

  requestEntry.status = 'approved';
  requestEntry.reviewedBy = { id: user.id, name: user.name };
  requestEntry.reviewedAt = new Date().toISOString();
  requestEntry.reviewComment = comment || '审批通过';

  addChangeRecord({
    deployment: updated,
    operator: { id: user.id, name: user.name },
    type: 'deploy',
    fromImage: deployment.image,
    toImage: requestEntry.targetImage,
    reason: requestEntry.reason,
    relatedRequestId: requestEntry.id,
  });
  scheduleReleaseObservation(requestEntry, updated, { id: user.id, name: user.name });
  schedulePersistGovernanceState();

  store.addActivityLog({
    userId: user.id,
    userName: user.name,
    action: '审批并发布',
    resource: '部署',
    resourceId: deployment.id,
    details: `审批发布 ${deployment.name}: ${deployment.image} -> ${requestEntry.targetImage}`,
    type: 'success',
  });

  broadcast('deployment', { type: 'released', deployment: updated }, deploymentAudience(updated));

  return {
    status: 200,
    body: {
      success: true,
      data: { request: requestEntry, deployment: updated },
      message: 'Release request approved and deployed',
    },
  };
}
