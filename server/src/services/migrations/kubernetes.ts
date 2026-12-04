import YAML from 'yaml';
import { applyDeploymentManifestBundle } from '../k8s/manifests';
import { K8sContext } from '../k8s/context';
import { operationOrchestrator } from '../operations/orchestrator';
import { store } from '../store';
import type { DeploymentManifestImportResult } from '../../types';
import type { AuthUser } from '../../types';

const KIND_ORDER = ['Namespace', 'Secret', 'ConfigMap', 'PersistentVolumeClaim', 'Deployment', 'Service', 'Job', 'Ingress'];

function parseDocuments(manifest: string): Array<Record<string, unknown>> {
  return YAML.parseAllDocuments(manifest)
    .map((document) => document.toJSON() as Record<string, unknown> | null)
    .filter((document): document is Record<string, unknown> => Boolean(document));
}

function resourceIdentity(document: Record<string, unknown>): string {
  const metadata = (document.metadata || {}) as { name?: string; namespace?: string };
  return `${document.kind}:${metadata.namespace || 'default'}:${metadata.name || ''}`;
}

export function remainingMigrationManifest(
  manifest: string,
  applied: DeploymentManifestImportResult['applied']
): string {
  const completed = new Set(applied.map((item) => `${item.kind}:${item.namespace}:${item.name}`));
  return parseDocuments(manifest)
    .filter((document) => !completed.has(resourceIdentity(document)))
    .sort((left, right) => KIND_ORDER.indexOf(String(left.kind)) - KIND_ORDER.indexOf(String(right.kind)))
    .map((document) => YAML.stringify(document))
    .join('---\n');
}

export async function applyMigrationManifest(
  ctx: K8sContext,
  manifest: string,
  createdBy: string,
  projectId: string,
  user: AuthUser,
  migrationRunId: string
): Promise<DeploymentManifestImportResult> {
  const ordered = parseDocuments(manifest)
    .sort((left, right) => KIND_ORDER.indexOf(String(left.kind)) - KIND_ORDER.indexOf(String(right.kind)))
    .map((document) => YAML.stringify(document))
    .join('---\n');
  return applyDeploymentManifestBundle(ctx, ordered, createdBy, projectId, user, {
    ownership: { migrationRunId, managed: true },
    stopOnError: true,
  });
}

function assertOwnership(document: Record<string, unknown>, projectId: string, migrationRunId: string): void {
  const metadata = (document.metadata || {}) as { annotations?: Record<string, string> };
  const annotations = metadata.annotations || {};
  if (
    annotations['teamwork/project-id'] !== projectId
    || annotations['teamwork/migration-run-id'] !== migrationRunId
    || annotations['teamwork/managed'] !== 'true'
  ) {
    throw new Error('Resource ownership mismatch');
  }
}

export async function cleanupMigrationResources(
  ctx: K8sContext,
  documents: Array<Record<string, unknown>>,
  projectId: string,
  migrationRunId: string
): Promise<void> {
  for (const document of documents) assertOwnership(document, projectId, migrationRunId);
  if (ctx.mode === 'mock') return;

  for (const document of documents) {
    const metadata = (document.metadata || {}) as { name?: string; namespace?: string };
    const name = metadata.name || '';
    const namespace = metadata.namespace || 'default';
    if (!name) continue;
    switch (document.kind) {
      case 'Deployment':
        await ctx.appsApi?.deleteNamespacedDeployment({ name, namespace });
        break;
      case 'Service':
        await ctx.coreApi?.deleteNamespacedService({ name, namespace });
        break;
      case 'Ingress':
        await ctx.networkingApi?.deleteNamespacedIngress({ name, namespace });
        break;
      case 'Job':
        await ctx.batchApi?.deleteNamespacedJob({ name, namespace });
        break;
      case 'ConfigMap':
        await ctx.coreApi?.deleteNamespacedConfigMap({ name, namespace });
        break;
      case 'Secret':
        await ctx.coreApi?.deleteNamespacedSecret({ name, namespace });
        break;
      case 'PersistentVolumeClaim':
        await ctx.coreApi?.deleteNamespacedPersistentVolumeClaim({ name, namespace });
        break;
      default:
        break;
    }
  }
}

operationOrchestrator.setTypedDispatcher('migration.apply', async (operation) => {
  const user = store.getUserById(operation.createdBy);
  if (!user || !operation.migrationRunId) throw new Error('Migration owner or run id is missing');
  const result = await applyMigrationManifest(
    new K8sContext(),
    String(operation.request.manifest || ''),
    operation.createdBy,
    operation.projectId,
    user,
    operation.migrationRunId
  );
  if (result.skipped.length) {
    await operationOrchestrator.failOperation({
      id: operation.id,
      commandId: operation.commandId,
      error: {
        code: 'migration_apply_failed',
        message: result.skipped.map((item) => `${item.kind}/${item.name}: ${item.reason}`).join(' | '),
        retryable: true,
      },
    });
    return;
  }
  await operationOrchestrator.completeOperation({
    id: operation.id,
    commandId: operation.commandId,
    requestHash: operation.requestHash,
    result: {
      applied: result.applied,
      deployments: result.deployments,
      warnings: result.warnings,
    },
  });
});
