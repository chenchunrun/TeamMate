export const AGENT_PROTOCOL_VERSION = 'teamwork.agent.v1';

export const BUILD_CONTEXT_MAX_BYTES = 200 * 1024 * 1024;
export const BUILD_LOG_MAX_BYTES = 64 * 1024;
export const BUILD_TIMEOUT_MS = 15 * 60 * 1000;

/** Only a full, lowercase, 40-character commit SHA is accepted; no refs, tags or short SHAs. */
export const GIT_COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/;

/** A name in the runner's local credential store. It can never carry a credential itself. */
export const GIT_CREDENTIAL_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * A Dockerfile location inside the repository: relative, with no drive letter,
 * backslash, empty, `.` or `..` segment. The server and the runner agent apply
 * the same rule, so a rejected request never leaves the platform.
 */
export function isGitDockerfilePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false;
  if (value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false;
  return value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/** A Docker build stage name: one token that can never add a command-line option. */
export function isGitBuildTarget(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
}

export function normalizeAgentClientType(value) {
  if (value === 'codex' || value === 'zcode' || value === 'claude-code' || value === 'kimi-code') return value;
  if (value === 'kimi') return 'kimi-code';
  return 'generic';
}
