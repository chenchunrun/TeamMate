export type AgentClientType = 'codex' | 'zcode' | 'kimi-code' | 'generic';
export const AGENT_PROTOCOL_VERSION: 'teamwork.agent.v1';
export const BUILD_CONTEXT_MAX_BYTES: number;
export const BUILD_LOG_MAX_BYTES: number;
export const BUILD_TIMEOUT_MS: number;
export function normalizeAgentClientType(value: unknown): AgentClientType;
