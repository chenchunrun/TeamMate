export type AgentClientType = 'codex' | 'zcode' | 'kimi-code' | 'generic';
export const AGENT_PROTOCOL_VERSION: 'teamwork.agent.v1';
export function normalizeAgentClientType(value: unknown): AgentClientType;
