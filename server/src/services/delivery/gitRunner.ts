import { GIT_BUILD_CAPABILITY } from '../agentRegistry';
import { OperationOrchestrator, operationOrchestrator } from '../operations/orchestrator';
import type { DeliveryRun, Operation } from '../operations/types';
import type { WorkspaceForDelivery } from '../workspaces';
import type { AuthUser } from '../../types';
import type { BuildProvider } from './types';

/** Only a full, lowercase, 40-character commit SHA is accepted; no refs, tags or short SHAs. */
export const GIT_COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/;

export type GitBuildErrorCode =
  | 'git_source_invalid'
  | 'git_runner_unconfigured'
  | 'git_commit_sha_invalid'
  | 'git_repository_not_allowed';

/**
 * Structured, non-retryable rejection raised before any git build operation is
 * dispatched. The DeliveryService persists it verbatim on the delivery run.
 */
export class GitBuildError extends Error {
  constructor(readonly code: GitBuildErrorCode, message: string) {
    super(message);
  }
}

function runnerEnvironmentId(): string {
  return (process.env.GIT_RUNNER_ENVIRONMENT_ID || '').trim();
}

function repositoryAllowlist(): string[] {
  return (process.env.GIT_REPOSITORY_ALLOWLIST || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * Builds delivery images from a pinned git commit on a dedicated runner agent.
 * The runner environment and repository allowlist are administrator-provided via
 * `GIT_RUNNER_ENVIRONMENT_ID` and `GIT_REPOSITORY_ALLOWLIST`; when either is
 * missing, git-source deliveries fail closed while workspace deliveries are
 * unaffected. `credentialRef` travels as a name only — the runner resolves it
 * from a locally managed credential store the platform never sees.
 */
export class GitBuildProvider implements BuildProvider {
  constructor(private readonly orchestrator: OperationOrchestrator = operationOrchestrator) {}

  async start(run: DeliveryRun, workspace: WorkspaceForDelivery, user: AuthUser): Promise<Operation> {
    const source = run.source;
    if (!source || source.kind !== 'git') {
      throw new GitBuildError('git_source_invalid', 'git-runner build provider requires a pinned git source');
    }
    const environmentId = runnerEnvironmentId();
    if (!environmentId) {
      throw new GitBuildError('git_runner_unconfigured', 'GIT_RUNNER_ENVIRONMENT_ID is not configured; git builds are disabled');
    }
    const allowlist = repositoryAllowlist();
    if (allowlist.length === 0) {
      throw new GitBuildError('git_runner_unconfigured', 'GIT_REPOSITORY_ALLOWLIST is not configured; git builds are disabled');
    }
    if (!GIT_COMMIT_SHA_PATTERN.test(source.commitSha)) {
      throw new GitBuildError('git_commit_sha_invalid', 'commitSha must be a full 40-character git commit SHA');
    }
    // Exact-string match against the listed entries; no URL parsing.
    if (!allowlist.includes(source.repository)) {
      throw new GitBuildError('git_repository_not_allowed', 'repository is not on the git runner allowlist');
    }

    const tag = run.tag || source.commitSha;
    return this.orchestrator.createOperation({
      type: GIT_BUILD_CAPABILITY,
      projectId: workspace.projectId,
      environmentId,
      executionTarget: 'agent',
      deliveryRunId: run.id,
      request: {
        source: 'git',
        repository: source.repository,
        commitSha: source.commitSha,
        ...(source.credentialRef ? { credentialRef: source.credentialRef } : {}),
        dockerfile: run.build?.dockerfile || 'Dockerfile',
        ...(run.build?.target ? { target: run.build.target } : {}),
        tag,
        sourceRevision: source.commitSha,
      },
      createdBy: user.id,
    });
  }
}
