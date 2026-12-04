export const AGENT_PROTOCOL_VERSION = 'teamwork.agent.v1';

export function normalizeAgentClientType(value) {
  if (value === 'codex' || value === 'zcode' || value === 'kimi-code') return value;
  if (value === 'kimi') return 'kimi-code';
  return 'generic';
}
