type StoredResponse = {
  statusCode: number;
  body: unknown;
};

type OperationRecord = {
  fingerprint: string;
  status: 'in_progress' | 'completed';
  updatedAt: number;
  response?: StoredResponse;
};

const IDEMPOTENCY_TTL_MS = 1000 * 60 * 10;

class OperationControlService {
  private readonly records = new Map<string, OperationRecord>();

  private cleanupExpired() {
    const now = Date.now();
    for (const [key, record] of this.records.entries()) {
      if (now - record.updatedAt > IDEMPOTENCY_TTL_MS) {
        this.records.delete(key);
      }
    }
  }

  begin(key: string, fingerprint: string) {
    this.cleanupExpired();
    const existing = this.records.get(key);
    if (!existing) {
      this.records.set(key, {
        fingerprint,
        status: 'in_progress',
        updatedAt: Date.now(),
      });
      return { state: 'new' as const };
    }

    if (existing.fingerprint !== fingerprint) {
      return { state: 'conflict' as const };
    }

    if (existing.status === 'in_progress') {
      return { state: 'in_progress' as const };
    }

    return {
      state: 'completed' as const,
      response: existing.response,
    };
  }

  complete(key: string, response: StoredResponse) {
    const existing = this.records.get(key);
    if (!existing) return;
    this.records.set(key, {
      ...existing,
      status: 'completed',
      response,
      updatedAt: Date.now(),
    });
  }

  fail(key: string) {
    this.records.delete(key);
  }
}

export async function withRetry<T>(
  operation: () => Promise<T>,
  options?: { retries?: number; baseDelayMs?: number }
): Promise<T> {
  const retries = options?.retries ?? 2;
  const baseDelayMs = options?.baseDelayMs ?? 120;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message.toLowerCase() : '';
      const transient =
        message.includes('timeout') ||
        message.includes('econnreset') ||
        message.includes('temporarily') ||
        message.includes('unavailable') ||
        message.includes('429') ||
        message.includes('503');

      if (!transient || attempt === retries) {
        throw error;
      }

      const delay = baseDelayMs * (attempt + 1);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Operation failed');
}

export const operationControlService = new OperationControlService();
