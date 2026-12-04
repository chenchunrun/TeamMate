/** The public view of a delivery: what the API shows, derived from persisted records only. */
import { limitLogLines, redactLogLines } from '../logRedaction';
import type { DeliveryRun, EnvironmentVersion, Operation, ReliableOperationsState } from '../operations/types';
import type { ImagePushTask } from '../../types';
import {
  isTerminalDeliveryStatus,
  type DeliveryLogGroup,
  type DeliveryResult,
  type DeliverySourceView,
  type DeliveryStageName,
  type DeliveryStageView,
} from './types';

export function sourceView(run: DeliveryRun, state: ReliableOperationsState): DeliverySourceView | undefined {
  const source = run.source;
  if (!source) return undefined;
  if (source.kind === 'git') {
    return { kind: 'git', repository: source.repository, commitSha: source.commitSha };
  }
  const workspace = state.workspaces.find((item) => item.id === source.workspaceId);
  return {
    kind: 'workspace',
    workspaceId: source.workspaceId,
    ...(workspace ? { workspaceName: workspace.name } : {}),
  };
}

export function imageView(version: EnvironmentVersion): NonNullable<DeliveryResult['image']> {
  // The image name ends in ":tag" unless the registry port is the last colon.
  const separator = version.image.lastIndexOf(':');
  const repository = separator > version.image.lastIndexOf('/')
    ? version.image.slice(0, separator)
    : version.image;
  return { repository, tag: version.tag, ...(version.imageDigest ? { digest: version.imageDigest } : {}) };
}

const SKIPPED_STAGE: Record<DeliveryStageName, DeliveryStageView> = {
  build: { name: 'build', status: 'skipped' },
  push: { name: 'push', status: 'skipped' },
  deploy: { name: 'deploy', status: 'skipped' },
  verify: { name: 'verify', status: 'skipped' },
};

function operationOutcome(operation: Operation): Pick<DeliveryStageView, 'status' | 'completedAt' | 'error'> {
  if (operation.status === 'succeeded') return { status: 'succeeded', completedAt: operation.completedAt };
  if (operation.status === 'failed' || operation.status === 'cancelled') {
    return {
      status: 'failed',
      completedAt: operation.completedAt,
      error: operation.error || {
        code: 'failed',
        message: operation.status === 'cancelled' ? 'Cancelled before it finished' : 'Failed without an error report',
        retryable: false,
      },
    };
  }
  return { status: 'running' };
}

function finishedStage(
  name: DeliveryStageName,
  startedAt: string | undefined,
  completedAt: string | undefined
): DeliveryStageView {
  return { name, status: 'succeeded', startedAt, completedAt };
}

/**
 * Derives the four-stage timeline from what is persisted: the run, its build
 * and push records, the candidate version and nothing else. A stage that no
 * record speaks for is `pending` or `skipped`; no progress is assumed.
 */
export function stageViews(input: {
  run: DeliveryRun;
  build?: Operation;
  pushTask?: ImagePushTask;
  version?: EnvironmentVersion;
}): DeliveryStageView[] {
  const { run, build, pushTask, version } = input;
  const rollback = Boolean(run.rollbackOfDeliveryId);
  const runFailed = run.status === 'failed' || run.status === 'blocked';
  const runCancelled = run.status === 'cancelled';

  // Build.
  let buildStage: DeliveryStageView;
  if (rollback) {
    buildStage = SKIPPED_STAGE.build;
  } else if (build) {
    buildStage = { name: 'build', startedAt: build.createdAt, ...operationOutcome(build) };
  } else if (runFailed) {
    // Only a build that could not start fails without an operation.
    buildStage = { name: 'build', status: 'failed', startedAt: run.createdAt, completedAt: run.completedAt, error: run.error };
  } else if (run.status === 'building') {
    buildStage = { name: 'build', status: 'running', startedAt: run.createdAt };
  } else {
    buildStage = SKIPPED_STAGE.build;
  }

  // Push.
  const pushStartedAt = pushTask ? pushTask.startedAt || pushTask.createdAt : buildStage.completedAt;
  let pushStage: DeliveryStageView;
  if (rollback) {
    pushStage = SKIPPED_STAGE.push;
  } else if (buildStage.status === 'running') {
    pushStage = { name: 'push', status: 'pending' };
  } else if (buildStage.status !== 'succeeded') {
    pushStage = SKIPPED_STAGE.push;
  } else if (pushTask?.status === 'succeeded') {
    pushStage = { name: 'push', status: 'succeeded', startedAt: pushStartedAt, completedAt: pushTask.completedAt };
  } else if (runCancelled) {
    pushStage = SKIPPED_STAGE.push;
  } else if (pushTask?.status === 'failed') {
    pushStage = {
      name: 'push',
      status: 'failed',
      startedAt: pushStartedAt,
      completedAt: pushTask.completedAt,
      error: run.error?.code === 'push_failed'
        ? run.error
        : { code: 'push_failed', message: pushTask.error || 'Image push failed', retryable: true },
    };
  } else if (pushTask) {
    pushStage = { name: 'push', status: 'running', startedAt: pushStartedAt };
  } else if (runFailed) {
    // The push stopped before a task existed: precheck or task creation.
    pushStage = { name: 'push', status: 'failed', startedAt: pushStartedAt, completedAt: run.completedAt, error: run.error };
  } else if (run.status === 'pushing') {
    // The run moved on to pushing: its precheck is running before a task exists.
    pushStage = { name: 'push', status: 'running', startedAt: pushStartedAt };
  } else {
    // The build is done and no sweep has started the push yet.
    pushStage = run.status === 'building' ? { name: 'push', status: 'pending' } : SKIPPED_STAGE.push;
  }

  // Deploy and verify, from the candidate version.
  const deployedAt = typeof version?.target?.deployedAt === 'string' ? version.target.deployedAt : undefined;
  let deployStage: DeliveryStageView;
  let verifyStage: DeliveryStageView;
  if (!version) {
    const reached = !isTerminalDeliveryStatus(run.status);
    deployStage = reached ? { name: 'deploy', status: 'pending' } : SKIPPED_STAGE.deploy;
    verifyStage = reached ? { name: 'verify', status: 'pending' } : SKIPPED_STAGE.verify;
  } else if (rollback && !isTerminalDeliveryStatus(run.status)) {
    // A rollback applies a version that was verified before; the run itself is the record.
    deployStage = { name: 'deploy', status: 'running', startedAt: run.createdAt };
    verifyStage = { name: 'verify', status: 'pending' };
  } else if (version.status === 'verified' && !(rollback && runFailed)) {
    deployStage = finishedStage('deploy', rollback ? run.createdAt : version.createdAt, rollback ? run.completedAt : deployedAt);
    verifyStage = finishedStage(
      'verify',
      rollback ? run.createdAt : deployedAt || version.createdAt,
      rollback ? run.completedAt : version.verifiedAt
    );
  } else if (version.status === 'failed') {
    // The deployment became ready and the checks that followed did not pass.
    deployStage = finishedStage('deploy', version.createdAt, deployedAt);
    verifyStage = {
      name: 'verify',
      status: 'failed',
      startedAt: deployedAt || version.createdAt,
      completedAt: version.updatedAt,
      error: run.error?.code === 'verification_failed'
        ? run.error
        : { code: 'verification_failed', message: 'Version verification failed', retryable: false },
    };
  } else if (rollback && runFailed) {
    deployStage = { name: 'deploy', status: 'failed', startedAt: run.createdAt, completedAt: run.completedAt, error: run.error };
    verifyStage = SKIPPED_STAGE.verify;
  } else if (deployedAt) {
    deployStage = finishedStage('deploy', version.createdAt, deployedAt);
    verifyStage = runCancelled
      ? SKIPPED_STAGE.verify
      : runFailed
        ? { name: 'verify', status: 'failed', startedAt: deployedAt, completedAt: run.completedAt, error: run.error }
        : { name: 'verify', status: 'running', startedAt: deployedAt };
  } else {
    // A candidate exists whose deployment has not become ready.
    deployStage = runCancelled
      ? SKIPPED_STAGE.deploy
      : runFailed
        ? { name: 'deploy', status: 'failed', startedAt: version.createdAt, completedAt: run.completedAt, error: run.error }
        : { name: 'deploy', status: 'running', startedAt: version.createdAt };
    verifyStage = deployStage.status === 'running' ? { name: 'verify', status: 'pending' } : SKIPPED_STAGE.verify;
  }

  return [buildStage, pushStage, deployStage, verifyStage];
}

const MAX_LOG_LINES = 200;
const MAX_LOG_BYTES = 64 * 1024;

function logLinesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((line): line is string => typeof line === 'string');
}

function boundedLog(lines: string[]): string[] {
  return limitLogLines(redactLogLines(lines), MAX_LOG_LINES, MAX_LOG_BYTES);
}

/** The redacted, bounded output of each operation that produced any. */
export function logGroupsOf(input: {
  build?: Operation;
  pushTask?: ImagePushTask;
  pushOperationId?: string;
}): DeliveryLogGroup[] {
  const groups: DeliveryLogGroup[] = [];
  const buildLines = logLinesOf(input.build?.result?.logs);
  if (input.build && buildLines.length > 0) {
    groups.push({ stage: 'build', operationId: input.build.id, lines: boundedLog(buildLines) });
  }
  const pushLines = logLinesOf(input.pushTask?.logs);
  if (pushLines.length > 0) {
    groups.push({
      stage: 'push',
      ...(input.pushOperationId ? { operationId: input.pushOperationId } : {}),
      lines: boundedLog(pushLines),
    });
  }
  return groups;
}
