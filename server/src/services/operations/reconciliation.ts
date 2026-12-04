import type { Operation, OperationType } from './types';

export type ReconciliationResult =
  | { outcome: 'succeeded'; result: Record<string, unknown> }
  | { outcome: 'failed'; error: { code: string; message: string; retryable: boolean } }
  | { outcome: 'retry' }
  | { outcome: 'blocked'; error: { code: string; message: string; retryable: true } };

export type OperationReconciler = (operation: Operation) => Promise<ReconciliationResult>;
export type OperationDispatcher = (operation: Operation) => Promise<void>;
export type OperationReconcilers = Map<OperationType, OperationReconciler>;
