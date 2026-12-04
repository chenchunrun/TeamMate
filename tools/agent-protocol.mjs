export const AGENT_PROTOCOL_VERSION = 'teamwork.agent.v1';

export const BUILD_CONTEXT_MAX_BYTES = 200 * 1024 * 1024;
export const BUILD_LOG_MAX_BYTES = 64 * 1024;
export const BUILD_TIMEOUT_MS = 15 * 60 * 1000;

export function normalizeAgentClientType(value) {
  if (value === 'codex' || value === 'zcode' || value === 'claude-code' || value === 'kimi-code') return value;
  if (value === 'kimi') return 'kimi-code';
  return 'generic';
}
