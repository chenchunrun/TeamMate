export interface AssignedOperation {
  operationId: string;
  commandId: string;
  operationType: string;
  requestHash: string;
  request: Record<string, unknown>;
  maxAttempts?: number;
}

export function createOperationProcessor(options: {
  execute: (operation: AssignedOperation) => Promise<Record<string, unknown>>;
  send: (message: Record<string, unknown>) => void;
}): { handle: (operation: AssignedOperation) => Promise<void> };

export function executeBuildOperation(
  operation: { request: Record<string, unknown> },
  runCommand?: (command: string, args: string[], options?: { timeoutMs?: number }) => Promise<string>
): Promise<{
  sourceImage: string;
  contextDigest: string;
  sourceRevision: string;
  dockerfile: string;
  builtAt: string;
  logs: string[];
}>;

export function executeDockerInventory(
  runCommand: (command: string, args: string[]) => Promise<string>,
  reference?: string
): Promise<{
  containers: Array<Record<string, unknown> & { envKeys: string[] }>;
  composeProjects: Array<{ name: string; config: { services: Record<string, { environment?: string[] }> } }>;
  warnings: string[]>;
}>;

export function runWebSocketLoop(options: {
  wsEndpoint: string;
  environmentId: string;
  token: string;
  intervalMs: number;
  stoppedRef: { value: boolean };
  agentType: string;
  ipAddress?: string;
  maxFailures?: number;
  sleepFn?: (ms: number) => Promise<void>;
  WebSocketImpl?: new (url: string) => unknown;
}): Promise<void>;
