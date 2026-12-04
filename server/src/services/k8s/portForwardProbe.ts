import { spawn } from 'child_process';

export interface PortForwardTarget {
  namespace: string;
  service: string;
  port: number;
}

export type StatusProbe = (url: string) => Promise<{ status: number }>;

export interface PortForwardProbeOptions {
  spawnCommand?: typeof spawn;
  /** Time between two tries once the forward is started. */
  waitMs?: number;
  /** How long to wait for the forward to carry its first answer. */
  deadlineMs?: number;
  random?: () => number;
  kubeconfig?: string;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs `probe` against a short-lived `kubectl port-forward` to a Service, and
 * stops the forward whichever way the probe ends. The backend runs outside the
 * cluster and cannot reach Service addresses; the API server can.
 */
export async function withServicePortForward<T>(
  target: PortForwardTarget,
  probe: (localPort: number) => Promise<T>,
  options: PortForwardProbeOptions = {}
): Promise<T> {
  const kubeconfig = options.kubeconfig ?? process.env.KUBECONFIG ?? '';
  const waitMs = options.waitMs ?? 150;
  const deadlineMs = options.deadlineMs ?? 15_000;
  const random = options.random ?? Math.random;
  const localPort = 18080 + Math.floor(random() * 1000);
  const child = (options.spawnCommand ?? spawn)('kubectl', [
    '--kubeconfig', kubeconfig,
    '--namespace', target.namespace,
    '--address', '127.0.0.1',
    'port-forward', `service/${target.service}`,
    `${localPort}:${target.port}`,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
  // Without a listener the event would take the whole backend down.
  let spawnError: Error | undefined;
  child.on('error', (error) => { spawnError = error; });
  try {
    // The forward takes a moment before it carries; keep asking until it answers.
    const deadline = Date.now() + deadlineMs;
    let lastError: unknown;
    while (Date.now() < deadline) {
      if (spawnError) throw new Error(`Port-forward probe failed: ${spawnError.message}`);
      try {
        return await probe(localPort);
      } catch (error) {
        lastError = error;
        await sleep(waitMs);
      }
    }
    throw new Error(`Port-forward probe failed: ${lastError instanceof Error ? lastError.message : 'unknown'}; ${stderr.trim() || 'no kubectl stderr'}`);
  } finally {
    child.kill('SIGTERM');
  }
}

/** Asks `url` for its status through the forward. */
export function fetchThroughPortForward(
  url: string,
  target: PortForwardTarget,
  fetchStatus: StatusProbe,
  options?: PortForwardProbeOptions
): Promise<{ status: number }> {
  return withServicePortForward(target, (localPort) => {
    const local = new URL(url);
    local.hostname = '127.0.0.1';
    local.port = String(localPort);
    return fetchStatus(local.toString());
  }, options);
}
