import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { v4 as uuidv4 } from 'uuid';
import type { RealPreflightReport, RunRealPreflightOptions } from './preflight';

export type PreflightHistoryRecord = {
  id: string;
  createdAt: string;
  requestedBy: {
    id: string;
    name: string;
    role: string;
  };
  options: {
    namespace?: string;
    enableWrite: boolean;
    image?: string;
  };
  summary: RealPreflightReport['summary'];
  report: RealPreflightReport;
};

export type PreflightHistoryFilter = {
  limit?: number;
  requestedBy?: string;
  status?: 'passed' | 'failed';
  from?: string;
  to?: string;
};

export type PreflightComparisonReport = {
  left: {
    id: string;
    createdAt: string;
    requestedBy: string;
    summary: RealPreflightReport['summary'];
  };
  right: {
    id: string;
    createdAt: string;
    requestedBy: string;
    summary: RealPreflightReport['summary'];
  };
  delta: {
    total: number;
    passed: number;
    skipped: number;
    failed: number;
  };
  changedSteps: Array<{
    name: string;
    leftStatus: 'passed' | 'skipped' | 'failed' | 'missing';
    rightStatus: 'passed' | 'skipped' | 'failed' | 'missing';
  }>;
};

type ComparableStepStatus = 'passed' | 'skipped' | 'failed' | 'missing';

export type PreflightRemediationTicket = {
  id: string;
  preflightRecordId: string;
  stepName: string;
  summary: string;
  assignee: string;
  dueDate?: string;
  note?: string;
  status: 'open' | 'in_progress' | 'done';
  createdAt: string;
  createdBy: {
    id: string;
    name: string;
    role: string;
  };
  updatedAt: string;
  activities: PreflightTicketActivity[];
};

export type PreflightTicketFilter = {
  limit?: number;
  status?: 'open' | 'in_progress' | 'done';
  assignee?: string;
};

export type PreflightTicketSlaReport = {
  generatedAt: string;
  summary: {
    total: number;
    open: number;
    inProgress: number;
    done: number;
    overdue: number;
    dueSoon: number;
  };
  byAssignee: Array<{
    assignee: string;
    total: number;
    open: number;
    inProgress: number;
    done: number;
    overdue: number;
    dueSoon: number;
  }>;
  topOverdue: Array<{
    id: string;
    summary: string;
    assignee: string;
    dueDate?: string;
    overdueDays: number;
    status: 'open' | 'in_progress' | 'done';
  }>;
};

export type PreflightTicketActivity = {
  id: string;
  ticketId: string;
  action: 'created' | 'status_changed' | 'commented';
  comment?: string;
  fromStatus?: 'open' | 'in_progress' | 'done';
  toStatus?: 'open' | 'in_progress' | 'done';
  operator: {
    id: string;
    name: string;
    role: string;
  };
  createdAt: string;
};

type PreflightHistorySnapshot = {
  version: 1 | 2;
  records: PreflightHistoryRecord[];
  tickets?: PreflightRemediationTicket[];
};

const persistenceEnabled = process.env.PREFLIGHT_HISTORY_PERSISTENCE !== 'false';
const persistenceFile = process.env.PREFLIGHT_HISTORY_STATE_FILE
  || join(process.cwd(), '.runtime', 'platform-preflight-history.json');
const maxHistory = Math.max(Number(process.env.PREFLIGHT_HISTORY_MAX || 100), 1);

class PreflightHistoryService {
  private records: PreflightHistoryRecord[] = [];
  private tickets: PreflightRemediationTicket[] = [];

  constructor() {
    const snapshot = this.loadFromDisk();
    this.records = snapshot.records;
    this.tickets = snapshot.tickets;
  }

  list(limit: number = 20): PreflightHistoryRecord[] {
    return this.records.slice(0, Math.max(limit, 1)).map((record) => ({ ...record }));
  }

  query(filter: PreflightHistoryFilter): PreflightHistoryRecord[] {
    const limit = Math.max(filter.limit || 20, 1);
    const requestedBy = (filter.requestedBy || '').trim();
    const fromTs = filter.from ? Date.parse(filter.from) : Number.NaN;
    const toTs = filter.to ? Date.parse(filter.to) : Number.NaN;

    const filtered = this.records.filter((record) => {
      if (requestedBy) {
        const keyword = requestedBy.toLowerCase();
        const hit =
          record.requestedBy.name.toLowerCase().includes(keyword)
          || record.requestedBy.id.toLowerCase().includes(keyword);
        if (!hit) {
          return false;
        }
      }

      if (filter.status === 'passed' && record.summary.failed > 0) {
        return false;
      }
      if (filter.status === 'failed' && record.summary.failed === 0) {
        return false;
      }

      const createdAt = Date.parse(record.createdAt);
      if (Number.isFinite(fromTs) && createdAt < fromTs) {
        return false;
      }
      if (Number.isFinite(toTs) && createdAt > toTs) {
        return false;
      }

      return true;
    });

    return filtered.slice(0, limit).map((record) => ({ ...record }));
  }

  getById(id: string): PreflightHistoryRecord | undefined {
    const record = this.records.find((item) => item.id === id);
    return record ? { ...record } : undefined;
  }

  add(
    report: RealPreflightReport,
    requestedBy: PreflightHistoryRecord['requestedBy'],
    options: RunRealPreflightOptions
  ): PreflightHistoryRecord {
    const record: PreflightHistoryRecord = {
      id: uuidv4(),
      createdAt: new Date().toISOString(),
      requestedBy,
      options: {
        namespace: options.namespace,
        enableWrite: options.enableWrite === true,
        image: options.image,
      },
      summary: report.summary,
      report,
    };

    this.records.unshift(record);
    if (this.records.length > maxHistory) {
      this.records = this.records.slice(0, maxHistory);
    }
    this.persistToDisk();
    return { ...record };
  }

  compare(leftId: string, rightId: string): PreflightComparisonReport | undefined {
    const left = this.records.find((item) => item.id === leftId);
    const right = this.records.find((item) => item.id === rightId);
    if (!left || !right) {
      return undefined;
    }

    const stepNames = new Set<string>([
      ...left.report.results.map((item) => item.name),
      ...right.report.results.map((item) => item.name),
    ]);

    const resolveStatus = (
      report: RealPreflightReport,
      stepName: string
    ): ComparableStepStatus => report.results.find((item) => item.name === stepName)?.status || 'missing';

    const changedSteps = Array.from(stepNames)
      .map((name) => {
        const leftStatus = resolveStatus(left.report, name);
        const rightStatus = resolveStatus(right.report, name);
        return { name, leftStatus, rightStatus };
      })
      .filter((item) => item.leftStatus !== item.rightStatus);

    return {
      left: {
        id: left.id,
        createdAt: left.createdAt,
        requestedBy: left.requestedBy.name,
        summary: left.summary,
      },
      right: {
        id: right.id,
        createdAt: right.createdAt,
        requestedBy: right.requestedBy.name,
        summary: right.summary,
      },
      delta: {
        total: right.summary.total - left.summary.total,
        passed: right.summary.passed - left.summary.passed,
        skipped: right.summary.skipped - left.summary.skipped,
        failed: right.summary.failed - left.summary.failed,
      },
      changedSteps,
    };
  }

  listTickets(filter: PreflightTicketFilter = {}): PreflightRemediationTicket[] {
    const limit = Math.max(filter.limit || 20, 1);
    const assignee = (filter.assignee || '').trim().toLowerCase();

    const filtered = this.tickets.filter((ticket) => {
      if (filter.status && ticket.status !== filter.status) {
        return false;
      }
      if (assignee && !ticket.assignee.toLowerCase().includes(assignee)) {
        return false;
      }
      return true;
    });

    return filtered.slice(0, limit).map((item) => ({ ...item }));
  }

  getTicketSlaReport(now = new Date()): PreflightTicketSlaReport {
    const nowTs = now.getTime();
    const oneDayMs = 1000 * 60 * 60 * 24;
    const active = this.tickets.filter((ticket) => ticket.status !== 'done');

    const getOverdueDays = (dueDate?: string) => {
      if (!dueDate) return 0;
      const dueTs = Date.parse(dueDate);
      if (!Number.isFinite(dueTs) || dueTs >= nowTs) return 0;
      return Math.floor((nowTs - dueTs) / oneDayMs) + 1;
    };
    const isDueSoon = (dueDate?: string) => {
      if (!dueDate) return false;
      const dueTs = Date.parse(dueDate);
      if (!Number.isFinite(dueTs) || dueTs < nowTs) return false;
      return dueTs - nowTs <= 3 * oneDayMs;
    };

    const overdueCount = active.filter((ticket) => getOverdueDays(ticket.dueDate) > 0).length;
    const dueSoonCount = active.filter((ticket) => isDueSoon(ticket.dueDate)).length;

    const byAssigneeMap = new Map<string, {
      assignee: string;
      total: number;
      open: number;
      inProgress: number;
      done: number;
      overdue: number;
      dueSoon: number;
    }>();

    this.tickets.forEach((ticket) => {
      const key = ticket.assignee || '未分配';
      const current = byAssigneeMap.get(key) || {
        assignee: key,
        total: 0,
        open: 0,
        inProgress: 0,
        done: 0,
        overdue: 0,
        dueSoon: 0,
      };
      current.total += 1;
      if (ticket.status === 'open') current.open += 1;
      if (ticket.status === 'in_progress') current.inProgress += 1;
      if (ticket.status === 'done') current.done += 1;
      if (ticket.status !== 'done' && getOverdueDays(ticket.dueDate) > 0) current.overdue += 1;
      if (ticket.status !== 'done' && isDueSoon(ticket.dueDate)) current.dueSoon += 1;
      byAssigneeMap.set(key, current);
    });

    const topOverdue = active
      .map((ticket) => ({
        id: ticket.id,
        summary: ticket.summary,
        assignee: ticket.assignee,
        dueDate: ticket.dueDate,
        overdueDays: getOverdueDays(ticket.dueDate),
        status: ticket.status,
      }))
      .filter((item) => item.overdueDays > 0)
      .sort((a, b) => b.overdueDays - a.overdueDays)
      .slice(0, 5);

    return {
      generatedAt: new Date().toISOString(),
      summary: {
        total: this.tickets.length,
        open: this.tickets.filter((ticket) => ticket.status === 'open').length,
        inProgress: this.tickets.filter((ticket) => ticket.status === 'in_progress').length,
        done: this.tickets.filter((ticket) => ticket.status === 'done').length,
        overdue: overdueCount,
        dueSoon: dueSoonCount,
      },
      byAssignee: Array.from(byAssigneeMap.values()).sort((a, b) => b.overdue - a.overdue || b.total - a.total),
      topOverdue,
    };
  }

  createTicket(input: {
    preflightRecordId: string;
    stepName: string;
    summary: string;
    assignee: string;
    dueDate?: string;
    note?: string;
    createdBy: {
      id: string;
      name: string;
      role: string;
    };
  }): PreflightRemediationTicket {
    const ticket: PreflightRemediationTicket = {
      id: uuidv4(),
      preflightRecordId: input.preflightRecordId,
      stepName: input.stepName,
      summary: input.summary,
      assignee: input.assignee,
      dueDate: input.dueDate,
      note: input.note,
      status: 'open',
      createdAt: new Date().toISOString(),
      createdBy: input.createdBy,
      updatedAt: new Date().toISOString(),
      activities: [],
    };
    ticket.activities.unshift({
      id: uuidv4(),
      ticketId: ticket.id,
      action: 'created',
      comment: input.note || '工单已创建',
      operator: input.createdBy,
      createdAt: ticket.createdAt,
    });

    this.tickets.unshift(ticket);
    if (this.tickets.length > maxHistory * 2) {
      this.tickets = this.tickets.slice(0, maxHistory * 2);
    }
    this.persistToDisk();
    return { ...ticket };
  }

  updateTicketStatus(
    id: string,
    status: PreflightRemediationTicket['status'],
    operator: PreflightRemediationTicket['createdBy']
  ): PreflightRemediationTicket | undefined {
    const index = this.tickets.findIndex((item) => item.id === id);
    if (index < 0) {
      return undefined;
    }
    const previousStatus = this.tickets[index].status;
    this.tickets[index] = {
      ...this.tickets[index],
      status,
      updatedAt: new Date().toISOString(),
      activities: [
        {
          id: uuidv4(),
          ticketId: this.tickets[index].id,
          action: 'status_changed',
          fromStatus: previousStatus,
          toStatus: status,
          operator,
          createdAt: new Date().toISOString(),
        },
        ...this.tickets[index].activities,
      ],
    };
    this.persistToDisk();
    return { ...this.tickets[index] };
  }

  addTicketComment(
    id: string,
    comment: string,
    operator: PreflightRemediationTicket['createdBy']
  ): PreflightRemediationTicket | undefined {
    const index = this.tickets.findIndex((item) => item.id === id);
    if (index < 0) {
      return undefined;
    }
    this.tickets[index] = {
      ...this.tickets[index],
      updatedAt: new Date().toISOString(),
      activities: [
        {
          id: uuidv4(),
          ticketId: this.tickets[index].id,
          action: 'commented',
          comment,
          operator,
          createdAt: new Date().toISOString(),
        },
        ...this.tickets[index].activities,
      ],
    };
    this.persistToDisk();
    return { ...this.tickets[index] };
  }

  private loadFromDisk(): { records: PreflightHistoryRecord[]; tickets: PreflightRemediationTicket[] } {
    if (!persistenceEnabled || !existsSync(persistenceFile)) {
      return { records: [], tickets: [] };
    }

    try {
      const payload = readFileSync(persistenceFile, 'utf-8');
      const parsed = JSON.parse(payload) as PreflightHistorySnapshot;
      if (!parsed || !Array.isArray(parsed.records)) {
        return { records: [], tickets: [] };
      }
      const tickets = Array.isArray(parsed.tickets)
        ? parsed.tickets.map((ticket) => ({
            ...ticket,
            activities: Array.isArray(ticket.activities) ? ticket.activities : [],
          }))
        : [];
      return {
        records: parsed.records,
        tickets,
      };
    } catch (error) {
      console.error('Failed to load preflight history:', error);
      return { records: [], tickets: [] };
    }
  }

  private persistToDisk() {
    if (!persistenceEnabled) {
      return;
    }

    try {
      const directory = dirname(persistenceFile);
      if (!existsSync(directory)) {
        mkdirSync(directory, { recursive: true });
      }
      const snapshot: PreflightHistorySnapshot = {
        version: 2,
        records: this.records,
        tickets: this.tickets,
      };
      const tempFile = `${persistenceFile}.tmp`;
      writeFileSync(tempFile, JSON.stringify(snapshot, null, 2), 'utf-8');
      renameSync(tempFile, persistenceFile);
    } catch (error) {
      console.error('Failed to persist preflight history:', error);
    }
  }
}

export const preflightHistoryService = new PreflightHistoryService();
