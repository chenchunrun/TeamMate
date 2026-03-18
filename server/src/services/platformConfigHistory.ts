import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { v4 as uuidv4 } from 'uuid';
import type { PlatformProfile } from '../types';

export type PlatformConfigHistoryRecord = {
  id: string;
  createdAt: string;
  action: 'update' | 'rollback';
  requestedBy: {
    id: string;
    name: string;
    role: string;
  };
  changedKeys: string[];
  restartRequired: boolean;
  before: PlatformProfile;
  after: PlatformProfile;
};

type PlatformConfigHistorySnapshot = {
  version: 1;
  records: PlatformConfigHistoryRecord[];
};

const persistenceEnabled = process.env.PLATFORM_CONFIG_HISTORY_PERSISTENCE !== 'false';
const persistenceFile = process.env.PLATFORM_CONFIG_HISTORY_STATE_FILE
  || join(process.cwd(), '.runtime', 'platform-config-history.json');
const maxHistory = Math.max(Number(process.env.PLATFORM_CONFIG_HISTORY_MAX || 120), 1);

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

class PlatformConfigHistoryService {
  private records: PlatformConfigHistoryRecord[] = [];

  constructor() {
    this.records = this.loadFromDisk();
  }

  list(limit = 20): PlatformConfigHistoryRecord[] {
    return this.records.slice(0, Math.max(1, limit)).map((item) => clone(item));
  }

  getById(id: string): PlatformConfigHistoryRecord | undefined {
    const item = this.records.find((record) => record.id === id);
    return item ? clone(item) : undefined;
  }

  add(input: Omit<PlatformConfigHistoryRecord, 'id' | 'createdAt'>): PlatformConfigHistoryRecord {
    const record: PlatformConfigHistoryRecord = {
      id: uuidv4(),
      createdAt: new Date().toISOString(),
      action: input.action,
      requestedBy: clone(input.requestedBy),
      changedKeys: [...input.changedKeys],
      restartRequired: input.restartRequired,
      before: clone(input.before),
      after: clone(input.after),
    };
    this.records.unshift(record);
    if (this.records.length > maxHistory) {
      this.records = this.records.slice(0, maxHistory);
    }
    this.persistToDisk();
    return clone(record);
  }

  private loadFromDisk(): PlatformConfigHistoryRecord[] {
    if (!persistenceEnabled || !existsSync(persistenceFile)) {
      return [];
    }
    try {
      const payload = readFileSync(persistenceFile, 'utf-8');
      const parsed = JSON.parse(payload) as PlatformConfigHistorySnapshot;
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.records)) {
        return [];
      }
      return parsed.records
        .filter((record) => record && typeof record === 'object' && typeof record.id === 'string')
        .slice(0, maxHistory)
        .map((record) => clone(record));
    } catch {
      return [];
    }
  }

  private persistToDisk() {
    if (!persistenceEnabled) return;
    const directory = dirname(persistenceFile);
    if (!existsSync(directory)) {
      mkdirSync(directory, { recursive: true });
    }
    const snapshot: PlatformConfigHistorySnapshot = {
      version: 1,
      records: this.records.map((record) => clone(record)),
    };
    const tmp = `${persistenceFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf-8');
    renameSync(tmp, persistenceFile);
  }
}

export const platformConfigHistoryService = new PlatformConfigHistoryService();
