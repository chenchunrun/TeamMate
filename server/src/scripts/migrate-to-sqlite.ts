import 'dotenv/config';
import { join } from 'path';
import {
  DOCUMENT_NAMES,
  isSqliteBackend,
  legacyFileName,
  migrateLegacyFile,
  readDbDocument,
} from '../services/persistence/documentStore';

function main() {
  if (!isSqliteBackend()) {
    console.log('[data:migrate] STORE_BACKEND=json，无需迁移。');
    return;
  }

  const runtimeDir = join(process.cwd(), '.runtime');
  let migrated = 0;
  let skipped = 0;

  for (const name of DOCUMENT_NAMES) {
    const existing = readDbDocument(name);
    if (existing !== null) {
      console.log(`[data:migrate] 跳过 ${name}（库中已存在）`);
      skipped += 1;
      continue;
    }
    const legacyPath = join(runtimeDir, legacyFileName(name));
    if (migrateLegacyFile(name, legacyPath)) {
      console.log(`[data:migrate] 已迁移 ${name} <= ${legacyPath}`);
      migrated += 1;
    } else {
      console.log(`[data:migrate] 跳过 ${name}（无遗留 JSON 文件）`);
      skipped += 1;
    }
  }

  console.log(`[data:migrate] 完成：迁移 ${migrated}，跳过 ${skipped}。`);
}

main();
