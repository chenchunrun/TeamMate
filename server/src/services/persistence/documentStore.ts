import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import Database from 'better-sqlite3';

export const DOCUMENT_NAMES = [
  'store-state',
  'deployment-governance-state',
  'image-push-requests-state',
  'platform-preflight-history',
  'platform-config-rollback-approvals',
  'platform-config-history',
  'reliable-operations-state',
  'api-access-tokens',
  'agent-access-keys',
  'application-access-state',
  'public-exposure-state',
] as const;

export type DocumentName = (typeof DOCUMENT_NAMES)[number];

const LEGACY_FILE_NAMES: Record<DocumentName, string> = {
  'store-state': 'store-state.json',
  'deployment-governance-state': 'deployment-governance-state.json',
  'image-push-requests-state': 'image-push-requests-state.json',
  'platform-preflight-history': 'platform-preflight-history.json',
  'platform-config-rollback-approvals': 'platform-config-rollback-approvals.json',
  'platform-config-history': 'platform-config-history.json',
  'reliable-operations-state': 'reliable-operations-state.json',
  'api-access-tokens': 'api-access-tokens.json',
  'agent-access-keys': 'agent-access-keys.json',
  'application-access-state': 'application-access-state.json',
  'public-exposure-state': 'public-exposure-state.json',
};

export function legacyFileName(name: DocumentName): string {
  return LEGACY_FILE_NAMES[name];
}

function resolveDefaultDbFile(): string {
  if (process.env.STORE_DB_FILE) {
    return process.env.STORE_DB_FILE;
  }
  const cwd = process.cwd();
  const cwdDb = join(cwd, '.runtime', 'teamwork.db');
  const parentDb = join(cwd, '..', '.runtime', 'teamwork.db');
  if (existsSync(cwdDb)) {
    return cwdDb;
  }
  if (existsSync(parentDb)) {
    return parentDb;
  }
  const fromServerDir = /(?:^|[\\/])server$/.test(cwd);
  return fromServerDir ? parentDb : cwdDb;
}

let db: Database.Database | undefined;

function getDb(): Database.Database {
  if (!db) {
    const file = resolveDefaultDbFile();
    mkdirSync(dirname(file), { recursive: true });
    db = new Database(file);
    db.pragma('journal_mode = WAL');
    db.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        name TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
  }
  return db;
}

export function readDbDocument(name: DocumentName): string | null {
  const row = getDb()
    .prepare('SELECT data FROM documents WHERE name = ?')
    .get(name) as { data: string } | undefined;
  return row ? row.data : null;
}

export function writeDbDocument(name: DocumentName, data: string): void {
  getDb()
    .prepare(
      'INSERT INTO documents (name, data, updated_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT(name) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at'
    )
    .run(name, data, new Date().toISOString());
}

export function readJsonFileDocument(filePath: string): string | null {
  if (!existsSync(filePath)) {
    return null;
  }
  try {
    return readFileSync(filePath, 'utf-8');
  } catch (error) {
    console.error(`Failed to read document file ${filePath}:`, error);
    return null;
  }
}

export function writeJsonFileDocument(filePath: string, data: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, data, 'utf-8');
  renameSync(tmp, filePath);
}

export function migrateLegacyFile(name: DocumentName, filePath: string): boolean {
  const raw = readJsonFileDocument(filePath);
  if (raw === null) {
    return false;
  }
  writeDbDocument(name, raw);
  return true;
}

const backend = (process.env.STORE_BACKEND || 'sqlite').trim().toLowerCase();

export function isSqliteBackend(): boolean {
  return backend !== 'json';
}

export function loadDocument(name: DocumentName, legacyFilePath: string): string | null {
  if (!isSqliteBackend()) {
    return readJsonFileDocument(legacyFilePath);
  }
  const existing = readDbDocument(name);
  if (existing !== null) {
    return existing;
  }
  if (migrateLegacyFile(name, legacyFilePath)) {
    return readDbDocument(name);
  }
  return null;
}

export function saveDocument(name: DocumentName, data: string, legacyFilePath: string): void {
  if (!isSqliteBackend()) {
    writeJsonFileDocument(legacyFilePath, data);
    return;
  }
  writeDbDocument(name, data);
}
