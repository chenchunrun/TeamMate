import { GIT_BUILD_CAPABILITY } from '../agentRegistry';
import { OperationOrchestrator, operationOrchestrator } from '../operations/orchestrator';
import type { DeliveryBuildInfo, DeliveryRun, DeliverySource, Operation } from '../operations/types';
import type { WorkspaceForDelivery } from '../workspaces';
import type { AuthUser } from '../../types';
import type { BuildProvider } from './types';

/*
 * The four rules below mirror `tools/agent-protocol.mjs`, which the runner
 * agent applies again before it runs git. Server code cannot import that ES
 * module, so both copies exist; delivery-git-runner.test.ts runs them over one
 * table to keep them identical.
 */

/** Only a full, lowercase, 40-character commit SHA is accepted; no refs, tags or short SHAs. */
export const GIT_COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/;

/** A name in the runner's local credential store. It can never carry a credential itself. */
export const GIT_CREDENTIAL_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * A Dockerfile location inside the repository: relative, with no drive letter,
 * backslash, empty, `.` or `..` segment.
 */
export function isGitDockerfilePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false;
  if (value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false;
  return value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/** A Docker build stage name: one token that can never add a command-line option. */
export function isGitBuildTarget(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
}

export type GitBuildErrorCode =
  | 'git_source_invalid'
  | 'git_commit_sha_invalid'
  | 'git_repository_not_allowed'
  | 'git_runner_unconfigured';

const GIT_BUILD_ERROR_STATUS: Record<GitBuildErrorCode, number> = {
  git_source_invalid: 400,
  git_commit_sha_invalid: 400,
  git_repository_not_allowed: 403,
  git_runner_unconfigured: 503,
};

/**
 * A git build the platform refuses before it exists. Nothing is persisted,
 * dispatched or notified, and sending the same request again cannot succeed
 * while the input or the configuration stays as it is.
 */
export class GitBuildError extends Error {
  readonly retryable = false;
  readonly statusCode: number;

  constructor(readonly code: GitBuildErrorCode, message: string) {
    super(message);
    this.statusCode = GIT_BUILD_ERROR_STATUS[code];
  }
}

type GitDeliverySource = Extract<DeliverySource, { kind: 'git' }>;

export interface GitBuildInput {
  source: GitDeliverySource;
  build: DeliveryBuildInfo;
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
 * Checks a requested git source against what the runner accepts and what the
 * platform allows, and returns it in its persisted shape, or `undefined` when
 * the delivery asked for no git source at all. Anything else that is not a git
 * source is refused rather than silently built from the workspace. Every check
 * runs before anything is persisted, so a refused request leaves no trace. A
 * refused value is described, never repeated: it may be a pasted credential.
 */
export function normalizeGitBuild(raw: unknown): GitBuildInput | undefined {
  if (raw === undefined || raw === null) return undefined;
  const input = typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  if (
    input.kind !== 'git'
    || typeof input.repository !== 'string'
    || input.repository.trim() === ''
    || typeof input.commitSha !== 'string'
  ) {
    throw new GitBuildError('git_source_invalid', 'source must describe a git repository and a commit SHA');
  }
  if (!GIT_COMMIT_SHA_PATTERN.test(input.commitSha)) {
    throw new GitBuildError('git_commit_sha_invalid', 'commitSha must be a full 40-character git commit SHA');
  }
  const credentialRef = input.credentialRef ?? undefined;
  const dockerfile = input.dockerfile ?? 'Dockerfile';
  const target = input.target ?? undefined;
  if (credentialRef !== undefined && !(typeof credentialRef === 'string' && GIT_CREDENTIAL_REF_PATTERN.test(credentialRef))) {
    throw new GitBuildError('git_source_invalid', 'credentialRef must be a simple store name (letters, digits, ".", "_" or "-")');
  }
  if (!isGitDockerfilePath(dockerfile)) {
    throw new GitBuildError('git_source_invalid', 'dockerfile must be a relative path inside the repository');
  }
  if (target !== undefined && !isGitBuildTarget(target)) {
    throw new GitBuildError('git_source_invalid', 'target must be a single build stage name');
  }

  const environmentId = runnerEnvironmentId();
  if (!environmentId) {
    throw new GitBuildError('git_runner_unconfigured', 'GIT_RUNNER_ENVIRONMENT_ID is not configured; git builds are disabled');
  }
  const allowlist = repositoryAllowlist();
  if (allowlist.length === 0) {
    throw new GitBuildError('git_runner_unconfigured', 'GIT_REPOSITORY_ALLOWLIST is not configured; git builds are disabled');
  }
  // Exact-string match against the listed entries; no URL parsing.
  if (!allowlist.includes(input.repository)) {
    throw new GitBuildError('git_repository_not_allowed', 'repository is not on the git runner allowlist');
  }

  return {
    source: {
      kind: 'git',
      repository: input.repository,
      commitSha: input.commitSha,
      ...(typeof credentialRef === 'string' ? { credentialRef } : {}),
    },
    build: {
      provider: 'git-runner',
      dockerfile,
      ...(target !== undefined ? { target } : {}),
    },
  };
}

/**
 * Re-checks a persisted git run against the current policy: before a retry
 * moves it out of its failed state, and again when its build starts.
 */
export function assertGitRunAllowed(run: Pick<DeliveryRun, 'source' | 'build'>): GitDeliverySource {
  const source = run.source;
  if (!source || source.kind !== 'git') {
    throw new GitBuildError('git_source_invalid', 'git-runner build provider requires a pinned git source');
  }
  normalizeGitBuild({ ...source, dockerfile: run.build?.dockerfile, target: run.build?.target });
  return source;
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
    const source = assertGitRunAllowed(run);
    const tag = run.tag || source.commitSha;
    return this.orchestrator.createOperation({
      type: GIT_BUILD_CAPABILITY,
      projectId: workspace.projectId,
      environmentId: runnerEnvironmentId(),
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
