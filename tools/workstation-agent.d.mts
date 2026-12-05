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
  runCommand?: (command: string, args: string[], options?: { timeoutMs?: number; env?: Record<string, string | undefined> }) => Promise<string>,
  options?: { allowedRoots?: string[] }
): Promise<{
  sourceImage: string;
  contextDigest: string;
  sourceRevision: string;
  dockerfile: string;
  builtAt: string;
  logs: string[];
}>;

export function executeGitBuildOperation(
  operation: { operationType?: string; request: Record<string, unknown> },
  runCommand?: (command: string, args: string[], options?: { timeoutMs?: number; env?: Record<string, string | undefined> }) => Promise<string>,
  options?: { gitBuildsEnabled?: boolean; credentialDir?: string }
): Promise<{
  sourceImage: string;
  contextDigest: string;
  sourceRevision: string;
  dockerfile: string;
  builtAt: string;
  logs: string[];
}>;

export function parseAgentArgs(argv: string[]): Record<string, string>;

export function agentCapabilities(gitBuildsEnabled?: boolean): string[];

export function isGitBuildEnabled(options?: {
  argv?: string[];
  env?: Record<string, string | undefined>;
}): boolean;

export function registeredAllowedRoots(options?: {
  argv?: string[];
  env?: Record<string, string | undefined>;
}): string[];

export function executeDockerInventory(
  runCommand: (command: string, args: string[]) => Promise<string>,
  reference?: string
): Promise<{
  containers: Array<Record<string, unknown> & { envKeys: string[] }>;
  composeProjects: Array<{ name: string; config: { services: Record<string, { environment?: string[] }> } }>;
  warnings: string[];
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
  gitBuildsEnabled?: boolean;
}): Promise<void>;
