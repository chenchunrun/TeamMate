#!/usr/bin/env node

import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const reportsDir = resolve(process.cwd(), process.env.E2E_REPORTS_DIR || '.runtime/reports');
const outputPath = resolve(
  process.cwd(),
  process.env.E2E_COMPARE_OUTPUT || '.runtime/reports/workflow-smoke-compare-latest.md'
);
const includeDetailOnly = String(process.env.E2E_COMPARE_INCLUDE_DETAIL || '').toLowerCase() === 'true';

function loadReports() {
  const files = readdirSync(reportsDir)
    .filter((name) => name.startsWith('workflow-smoke-') && name.endsWith('.json') && !name.includes('latest'))
    .sort();
  if (files.length < 2) {
    throw new Error(`reports not enough in ${reportsDir}, need >=2`);
  }
  const prevFile = files[files.length - 2];
  const currFile = files[files.length - 1];
  const prev = JSON.parse(readFileSync(join(reportsDir, prevFile), 'utf-8'));
  const curr = JSON.parse(readFileSync(join(reportsDir, currFile), 'utf-8'));
  return { prevFile, currFile, prev, curr };
}

function byName(steps = []) {
  const map = new Map();
  for (const s of steps) map.set(s.name, s);
  return map;
}

function renderDiff(prev, curr) {
  const prevMap = byName(prev.steps);
  const currMap = byName(curr.steps);
  const names = Array.from(new Set([...prevMap.keys(), ...currMap.keys()]));
  const statusChanged = [];
  const detailChanged = [];

  for (const name of names) {
    const a = prevMap.get(name);
    const b = currMap.get(name);
    if (!a || !b) {
      statusChanged.push({
        name,
        from: a ? a.status : 'missing',
        to: b ? b.status : 'missing',
        detail: b?.detail || a?.detail || '',
      });
      continue;
    }
    if (a.status !== b.status) {
      statusChanged.push({
        name,
        from: a.status,
        to: b.status,
        detail: b.detail,
      });
    } else if (a.detail !== b.detail) {
      detailChanged.push({
        name,
        from: a.status,
        to: b.status,
        detail: b.detail,
      });
    }
  }
  return { statusChanged, detailChanged };
}

function main() {
  const { prevFile, currFile, prev, curr } = loadReports();
  const changed = renderDiff(prev, curr);

  const summary = {
    prev: { file: prevFile, result: prev.result, failed: prev.failed, warning: prev.warning, total: prev.total },
    curr: { file: currFile, result: curr.result, failed: curr.failed, warning: curr.warning, total: curr.total },
    delta: {
      failed: (curr.failed || 0) - (prev.failed || 0),
      warning: (curr.warning || 0) - (prev.warning || 0),
      total: (curr.total || 0) - (prev.total || 0),
    },
    statusChangedCount: changed.statusChanged.length,
    detailChangedCount: changed.detailChanged.length,
  };

  const markdown = [
    '# TeamWork Workflow Smoke Compare',
    '',
    `- Prev: ${summary.prev.file} (result=${summary.prev.result}, failed=${summary.prev.failed}, warning=${summary.prev.warning})`,
    `- Curr: ${summary.curr.file} (result=${summary.curr.result}, failed=${summary.curr.failed}, warning=${summary.curr.warning})`,
    `- Delta: failed=${summary.delta.failed}, warning=${summary.delta.warning}, total=${summary.delta.total}`,
    `- Status Changed Steps: ${summary.statusChangedCount}`,
    `- Detail Changed Steps: ${summary.detailChangedCount}`,
    '',
    '## Status Changed Steps',
    ...(changed.statusChanged.length
      ? changed.statusChanged.map((item) => `- ${item.name}: ${item.from} -> ${item.to} (${item.detail})`)
      : ['- 无状态变化']),
    ...(includeDetailOnly
      ? [
          '',
          '## Detail Changed Steps',
          ...(changed.detailChanged.length
            ? changed.detailChanged.map((item) => `- ${item.name}: ${item.from} -> ${item.to} (${item.detail})`)
            : ['- 无 detail 变化']),
        ]
      : []),
    '',
  ].join('\n');

  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, markdown, 'utf-8');

  console.log(`compare output: ${outputPath}`);
  console.log(JSON.stringify(summary, null, 2));
}

main();
