import 'dotenv/config';
import { join } from 'path';
import {
  isSqliteBackend,
  legacyFileName,
  loadDocument,
  saveDocument,
} from '../services/persistence/documentStore';

const E2E_PATTERNS = [/^(?:invite-e2e-|closed-loop-)/i, /联调成员|闭环成员/];

function isE2eText(value: unknown): boolean {
  return typeof value === 'string' && E2E_PATTERNS.some((pattern) => pattern.test(value));
}

function isE2ePerson(person: unknown): boolean {
  if (!person || typeof person !== 'object') {
    return false;
  }
  const record = person as Record<string, unknown>;
  return isE2eText(record.email) || isE2eText(record.name) || record.source === 'e2e';
}

type CleanResult = {
  document: string;
  removed: number;
};

function cleanStoreState(raw: string): CleanResult {
  const snapshot = JSON.parse(raw) as {
    users?: Array<Record<string, unknown> & { id?: string }>;
    teamProjects?: Array<{ members?: string[] } & Record<string, unknown>>;
  };
  let removed = 0;
  if (Array.isArray(snapshot.users)) {
    const removedIds = new Set(
      snapshot.users.filter((user) => isE2ePerson(user)).map((user) => user.id)
    );
    removed = removedIds.size;
    snapshot.users = snapshot.users.filter((user) => !removedIds.has(user.id));
    if (Array.isArray(snapshot.teamProjects)) {
      snapshot.teamProjects = snapshot.teamProjects.map((project) => ({
        ...project,
        members: Array.isArray(project.members)
          ? project.members.filter((memberId) => !removedIds.has(memberId))
          : [],
      }));
    }
  }
  return {
    document: JSON.stringify(snapshot, null, 2),
    removed,
  };
}

function cleanRequestList(raw: string, key: string): CleanResult {
  const snapshot = JSON.parse(raw) as Record<string, unknown>;
  const list = Array.isArray(snapshot[key]) ? (snapshot[key] as Array<Record<string, unknown>>) : null;
  if (!list) {
    return { document: raw, removed: 0 };
  }
  const kept = list.filter(
    (item) => !isE2ePerson(item.requestedBy) && !isE2ePerson(item.operator) && !isE2ePerson(item.user)
  );
  snapshot[key] = kept;
  return {
    document: JSON.stringify(snapshot, null, 2),
    removed: list.length - kept.length,
  };
}

function cleanGovernanceState(raw: string): CleanResult {
  let removed = 0;
  let current = raw;
  for (const key of ['releaseRequests', 'changeRecords', 'auditExportTasks']) {
    const result = cleanRequestList(current, key);
    current = result.document;
    removed += result.removed;
  }
  return { document: current, removed };
}

function main() {
  const runtimeDir = join(process.cwd(), '.runtime');
  const targets: Array<{ name: Parameters<typeof loadDocument>[0]; clean: (raw: string) => CleanResult }> = [
    { name: 'store-state', clean: cleanStoreState },
    { name: 'deployment-governance-state', clean: cleanGovernanceState },
    { name: 'image-push-requests-state', clean: (raw) => cleanRequestList(raw, 'requests') },
  ];

  if (!isSqliteBackend()) {
    console.log('[data:clean-e2e] STORE_BACKEND=json，将直接清理遗留 JSON 文件。');
  }

  let totalRemoved = 0;
  for (const target of targets) {
    const legacyPath = join(runtimeDir, legacyFileName(target.name));
    const raw = loadDocument(target.name, legacyPath);
    if (raw === null) {
      console.log(`[data:clean-e2e] ${target.name}：无数据，跳过。`);
      continue;
    }
    try {
      const result = target.clean(raw);
      if (result.removed > 0) {
        saveDocument(target.name, result.document, legacyPath);
      }
      totalRemoved += result.removed;
      console.log(`[data:clean-e2e] ${target.name}：清理 ${result.removed} 条 e2e 记录。`);
    } catch (error) {
      console.error(`[data:clean-e2e] ${target.name} 清理失败：`, error);
      process.exitCode = 1;
    }
  }

  console.log(`[data:clean-e2e] 完成，共清理 ${totalRemoved} 条 e2e 记录。`);
}

main();
