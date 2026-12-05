import type { OperationOrchestrator } from '../services/operations/orchestrator';
import type { Operation } from '../services/operations/types';

/**
 * Waits until the delivery service has handed a build to the agent and answers
 * the operation as the agent receives it. Tests play the agent from here; they do
 * not dispatch themselves, or they would hide a service that never does.
 */
export async function handedToAgent(orchestrator: OperationOrchestrator, operationId: string): Promise<Operation> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const op = orchestrator.getOperation(operationId)!;
    if (op.status === 'dispatched') return op;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const last = orchestrator.getOperation(operationId);
  throw new Error(`build ${operationId} never reached the agent (status ${last?.status}: ${last?.error?.message || 'no error recorded'})`);
}
