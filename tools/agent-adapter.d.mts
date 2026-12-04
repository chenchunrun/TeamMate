export const toolDefinitions: Array<{
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}>;

export function runAgentTool(
  toolName: string,
  input?: Record<string, unknown>,
  options?: {
    client?: string;
    baseUrl?: string;
    token?: string;
    timeoutMs?: number;
    pollIntervalMs?: number;
  }
): Promise<any>;
