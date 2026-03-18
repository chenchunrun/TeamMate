import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { v4 as uuidv4 } from 'uuid';

export type PlatformRollbackApprovalRequest = {
  id: string;
  recordId: string;
  reason?: string;
  status: 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';
  createdAt: string;
  updatedAt: string;
  requestedBy: {
    id: string;
    name: string;
    role: string;
  };
  reviewedBy?: {
    id: string;
    name: string;
    role: string;
  };
  reviewedAt?: string;
  reviewComment?: string;
  executionResult?: {
    ok: boolean;
    changedKeys: string[];
    restartRequired: boolean;
    message?: string;
  };
};

type Snapshot = {
  version: 1;
  requests: PlatformRollbackApprovalRequest[];
};

const persistenceEnabled = process.env.PLATFORM_ROLLBACK_APPROVAL_PERSISTENCE !== 'false';
const persistenceFile = process.env.PLATFORM_ROLLBACK_APPROVAL_STATE_FILE
  || join(process.cwd(), '.runtime', 'platform-config-rollback-approvals.json');
const maxItems = Math.max(Number(process.env.PLATFORM_ROLLBACK_APPROVAL_MAX || 200), 1);

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

class PlatformRollbackApprovalService {
  private requests: PlatformRollbackApprovalRequest[] = [];

  constructor() {
    this.requests = this.load();
  }

  list(limit = 50, status?: PlatformRollbackApprovalRequest['status']) {
    const normalizedLimit = Math.max(1, limit);
    const filtered = status ? this.requests.filter((item) => item.status === status) : this.requests;
    return filtered.slice(0, normalizedLimit).map((item) => clone(item));
  }

  getById(id: string) {
    const item = this.requests.find((request) => request.id === id);
    return item ? clone(item) : undefined;
  }

  create(input: {
    recordId: string;
    reason?: string;
    requestedBy: PlatformRollbackApprovalRequest['requestedBy'];
  }) {
    const request: PlatformRollbackApprovalRequest = {
      id: uuidv4(),
      recordId: input.recordId,
      reason: input.reason?.trim() || undefined,
      status: 'pending',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      requestedBy: clone(input.requestedBy),
    };
    this.requests.unshift(request);
    if (this.requests.length > maxItems) {
      this.requests = this.requests.slice(0, maxItems);
    }
    this.persist();
    return clone(request);
  }

  update(id: string, updater: (current: PlatformRollbackApprovalRequest) => PlatformRollbackApprovalRequest) {
    const index = this.requests.findIndex((item) => item.id === id);
    if (index < 0) return undefined;
    const next = updater(clone(this.requests[index]));
    next.updatedAt = new Date().toISOString();
    this.requests[index] = next;
    this.persist();
    return clone(next);
  }

  getSlaReport(now = new Date(), options?: {
    overdueMinutes?: number;
    dueSoonMinutes?: number;
    limit?: number;
  }) {
    const overdueMinutesRaw = options?.overdueMinutes ?? Number(process.env.PLATFORM_ROLLBACK_APPROVAL_SLA_MINUTES || 30);
    const overdueMinutes = Number.isFinite(overdueMinutesRaw) && overdueMinutesRaw > 0
      ? Math.floor(overdueMinutesRaw)
      : 30;
    const dueSoonDefault = Math.max(1, Math.floor(overdueMinutes * 0.7));
    const dueSoonMinutesRaw = options?.dueSoonMinutes ?? Number(process.env.PLATFORM_ROLLBACK_APPROVAL_SLA_DUE_SOON_MINUTES || dueSoonDefault);
    const dueSoonMinutes = Number.isFinite(dueSoonMinutesRaw) && dueSoonMinutesRaw > 0
      ? Math.min(Math.floor(dueSoonMinutesRaw), overdueMinutes)
      : dueSoonDefault;
    const limitRaw = options?.limit ?? 5;
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 20) : 5;
    const nowTs = now.getTime();
    const pending = this.requests.filter((item) => item.status === 'pending');

    const pendingWithElapsed = pending.map((item) => {
      const createdAtTs = new Date(item.createdAt).getTime();
      const elapsedMinutes = Number.isFinite(createdAtTs)
        ? Math.max(0, Math.floor((nowTs - createdAtTs) / (60 * 1000)))
        : 0;
      return {
        item,
        elapsedMinutes,
      };
    });
    const overdue = pendingWithElapsed.filter((entry) => entry.elapsedMinutes >= overdueMinutes);
    const criticalOverdue = pendingWithElapsed.filter((entry) => entry.elapsedMinutes >= overdueMinutes * 2);
    const dueSoon = pendingWithElapsed.filter(
      (entry) => entry.elapsedMinutes >= dueSoonMinutes && entry.elapsedMinutes < overdueMinutes
    );

    const topOverdue = overdue
      .sort((left, right) => right.elapsedMinutes - left.elapsedMinutes)
      .slice(0, limit)
      .map((entry) => ({
        id: entry.item.id,
        recordId: entry.item.recordId,
        requestedBy: entry.item.requestedBy,
        createdAt: entry.item.createdAt,
        reason: entry.item.reason,
        elapsedMinutes: entry.elapsedMinutes,
        severity: entry.elapsedMinutes >= overdueMinutes * 2 ? 'critical' : ('warning' as const),
      }));

    return {
      generatedAt: now.toISOString(),
      thresholds: {
        overdueMinutes,
        dueSoonMinutes,
      },
      summary: {
        total: this.requests.length,
        pending: pending.length,
        overdue: overdue.length,
        criticalOverdue: criticalOverdue.length,
        dueSoon: dueSoon.length,
      },
      topOverdue,
    };
  }

  private load() {
    if (!persistenceEnabled || !existsSync(persistenceFile)) return [];
    try {
      const raw = readFileSync(persistenceFile, 'utf-8');
      const parsed = JSON.parse(raw) as Snapshot;
      if (!parsed || !Array.isArray(parsed.requests)) return [];
      return parsed.requests
        .filter((item) => item && typeof item.id === 'string')
        .slice(0, maxItems)
        .map((item) => clone(item));
    } catch {
      return [];
    }
  }

  private persist() {
    if (!persistenceEnabled) return;
    const dir = dirname(persistenceFile);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const snapshot: Snapshot = {
      version: 1,
      requests: this.requests.map((item) => clone(item)),
    };
    const tmp = `${persistenceFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf-8');
    renameSync(tmp, persistenceFile);
  }
}

export const platformRollbackApprovalService = new PlatformRollbackApprovalService();
