import YAML from 'yaml';
import type { DockerInventoryResult, MigrationPlanData, MigrationRisk, MigrationServicePlan } from './types';

const SENSITIVE_ENV = /(PASS(WORD)?|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY)/i;

function normalizeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'migration-app';
}

function portsFromDocker(value: Record<string, unknown> | undefined): number[] {
  return Object.keys(value || {}).map((item) => Number(item.split('/')[0]))
    .filter((item) => Number.isInteger(item) && item > 0 && item <= 65535);
}

function portsFromCompose(value: Array<string | number> | undefined): number[] {
  return (value || []).map((item) => {
    const match = String(item).match(/(?:^|:)(\d+)(?:\/(?:tcp|udp))?$/);
    return match ? Number(match[1]) : 0;
  }).filter((item) => Number.isInteger(item) && item > 0 && item <= 65535);
}

function serviceFromContainer(container: DockerInventoryResult['containers'][number]): MigrationServicePlan {
  return {
    name: normalizeName(container.name),
    image: container.image,
    ports: portsFromDocker(container.ports),
    envKeys: container.envKeys || [],
    dependencies: [],
    mounts: (container.mounts || []).map((mount, index) => ({
      name: normalizeName(mount.name || `data-${index + 1}`),
      destination: mount.destination || '/data',
      persistent: mount.type !== 'bind',
    })),
  };
}

function serviceFromCompose(service: DockerInventoryResult['composeProjects'][number]['config']['services'][string], name: string): MigrationServicePlan {
  return {
    name: normalizeName(name),
    image: service.image || '',
    ports: portsFromCompose(service.ports),
    envKeys: service.environment || [],
    dependencies: service.dependsOn || [],
    mounts: (service.volumes || []).map((volume, index) => {
      const text = typeof volume === 'string' ? volume : JSON.stringify(volume);
      const parts = text.split(':');
      const source = parts[0] || `data-${index + 1}`;
      return {
        name: normalizeName(source.replace(/[^a-zA-Z0-9-]/g, '-')),
        destination: parts[1] || '/data',
        persistent: !/^[./~]/.test(source),
      };
    }),
  };
}

function manifestFor(service: MigrationServicePlan, namespace: string) {
  const persistentMounts = service.mounts.filter((mount) => mount.persistent);
  const documents: Array<Record<string, unknown>> = [];
  for (const mount of persistentMounts) {
    documents.push({
      apiVersion: 'v1',
      kind: 'PersistentVolumeClaim',
      metadata: { name: `${service.name}-${mount.name}`, namespace: namespace },
      spec: {
        accessModes: ['ReadWriteOnce'],
        resources: { requests: { storage: '1Gi' } },
      },
    });
  }
  documents.push({
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name: service.name, namespace: namespace },
    spec: {
      replicas: 1,
      selector: { matchLabels: { app: service.name } },
      template: {
        metadata: { labels: { app: service.name } },
        spec: {
          containers: [{
            name: service.name,
            image: service.image,
            ports: service.ports.map((containerPort) => ({ containerPort })),
            volumeMounts: persistentMounts.map((mount) => ({
              name: mount.name,
              mountPath: mount.destination,
            })),
          }],
          volumes: persistentMounts.map((mount) => ({
            name: mount.name,
            persistentVolumeClaim: { claimName: `${service.name}-${mount.name}` },
          })),
        },
      },
    },
  });
  if (service.ports.length) {
    documents.push({
      apiVersion: 'v1',
      kind: 'Service',
      metadata: { name: service.name, namespace: namespace },
      spec: {
        selector: { app: service.name },
        type: 'ClusterIP',
        ports: service.ports.map((port) => ({ port, targetPort: port })),
      },
    });
  }
  return documents;
}

export function buildMigrationPlan(inventory: DockerInventoryResult, targetNamespace = 'default'): MigrationPlanData {
  const services = inventory.containers.map(serviceFromContainer);
  if (!services.length) {
    for (const project of inventory.composeProjects) {
      for (const [name, service] of Object.entries(project.config.services)) {
        services.push(serviceFromCompose(service, name));
      }
    }
  }
  const risks: MigrationRisk[] = [];
  if (!services.length) risks.push({ code: 'empty-inventory', message: '未发现可迁移的 Docker 服务', blocking: true });
  for (const service of services) {
    if (!service.image) risks.push({ code: 'image-missing', message: `${service.name} 缺少镜像`, blocking: true });
    if (service.mounts.some((mount) => !mount.persistent)) {
      risks.push({ code: 'host-bind', message: `${service.name} 包含宿主机目录绑定，需要人工转换存储`, blocking: true });
    }
    if (service.envKeys.some((name) => SENSITIVE_ENV.test(name))) {
      risks.push({ code: 'secrets-required', message: `${service.name} 包含敏感环境变量，必须人工配置 Secret 引用`, blocking: true });
    } else if (service.envKeys.length) {
      risks.push({ code: 'environment-values-required', message: `${service.name} 的普通环境变量值不会从 Docker 自动迁移，请复核`, blocking: false });
    }
  }
  const documents = services.flatMap((service) => manifestFor(service, targetNamespace));
  const checks = services.flatMap((service) => [
    ...service.ports.slice(0, 1).map(() => ({ type: 'http', service: service.name, path: '/', expectedStatus: 200 })),
    ...service.mounts.filter((mount) => mount.persistent).map((mount) => ({
      type: 'pvc', claimName: `${service.name}-${mount.name}`,
    })),
  ]);
  return {
    services,
    risks: [...risks, ...inventory.warnings.map((message) => ({ code: 'inventory-warning', message, blocking: false }))],
    manifest: documents.map((document) => YAML.stringify(document)).join('---\n'),
    checks,
  };
}
