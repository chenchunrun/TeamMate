import YAML from 'yaml';
import { runtimeConfig } from '../../config/platform';
import type { DeploymentPersistence } from '../../types';
import type { ApplicationEnvironment } from '../operations/types';

function accessAuthorizeUrl(): string {
  return process.env.PLATFORM_ACCESS_AUTHORIZE_URL || '';
}

export interface UatEnvSecretRef {
  envName: string;
  secretName?: string;
  secretKey: string;
}

export interface UatApplicationConfig {
  appName: string;
  port: number;
  replicas: number;
  healthPath: string;
  protocol: 'http' | 'tcp';
  env?: Record<string, string>;
  envSecrets?: UatEnvSecretRef[];
  persistence?: DeploymentPersistence;
  initJob?: { name: string; image: string; command?: string[] };
}

function sanitizeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/--+/g, '-').replace(/^-|-$/g, '');
}

/**
 * The image as deployed. A pushed image is recorded with its tag, or pinned by
 * its digest; a bare name gets the version's tag.
 */
function imageReference(version: { image: string; tag: string }): string {
  const repository = version.image.split('@')[0];
  const tagged = version.image.includes('@') || repository.slice(repository.lastIndexOf('/') + 1).includes(':');
  return tagged ? version.image : `${version.image}:${version.tag}`;
}

function plainEnvEntries(config: UatApplicationConfig): Array<Record<string, unknown>> {
  const secretEnvNames = new Set((config.envSecrets || []).map((ref) => ref.envName));
  return Object.entries(config.env || {})
    .filter(([key]) => !secretEnvNames.has(key))
    .map(([key, value]) => ({ name: key, value }));
}

export function buildUatHost(environment: ApplicationEnvironment): string {
  if (environment.officeHost) return environment.officeHost;
  const projectId = environment.projectId || '';
  const base = projectId ? `uat-${projectId.slice(0, 8)}` : sanitizeName(environment.name || 'uat');
  return `${base}.${runtimeConfig.ingressDomain}`;
}

export function buildStableManifest(
  environment: ApplicationEnvironment,
  version: { image: string; tag: string },
  config: UatApplicationConfig
): string {
  const namespace = environment.namespace || 'default';
  const name = environment.name;
  const host = buildUatHost(environment);
  const image = imageReference(version);
  const labels = { app: name, 'teamwork/uat': 'true' };
  const candidateLabels = { ...labels, 'teamwork/version': 'stable' };

  // No Namespace document: the environment lives in a namespace the project
  // already holds, and importing one is an admin's act on this platform. A
  // developer who delivers must not be stopped by it.
  const documents: Array<Record<string, unknown>> = [];

  if (config.persistence?.enabled) {
    documents.push({
      apiVersion: 'v1',
      kind: 'PersistentVolumeClaim',
      metadata: { name: config.persistence.pvcName, namespace },
      spec: {
        accessModes: [config.persistence.accessMode || 'ReadWriteOnce'],
        resources: { requests: { storage: config.persistence.size } },
        storageClassName: config.persistence.storageClassName || undefined,
      },
    });
  }

  const env = plainEnvEntries(config);
  if (config.envSecrets?.length) {
    for (const ref of config.envSecrets) {
      env.push({
        name: ref.envName,
        valueFrom: { secretKeyRef: { name: ref.secretName || `${name}-credentials`, key: ref.secretKey } },
      });
    }
  }

  const volumeName = config.persistence?.enabled ? 'app-data' : undefined;
  const volumes = volumeName
    ? [{ name: volumeName, persistentVolumeClaim: { claimName: config.persistence!.pvcName } }]
    : undefined;
  const volumeMounts = volumeName
    ? [{ name: volumeName, mountPath: config.persistence!.mountPath || '/data' }]
    : undefined;

  documents.push({
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name, namespace, labels: candidateLabels },
    spec: {
      replicas: config.replicas,
      selector: { matchLabels: candidateLabels },
      strategy: { type: 'RollingUpdate', rollingUpdate: { maxSurge: 1, maxUnavailable: 0 } },
      template: {
        metadata: { labels: candidateLabels },
        spec: {
          containers: [
            {
              name: config.appName,
              image,
              ports: [{ containerPort: config.port }],
              env,
              volumeMounts,
            },
          ],
          volumes,
        },
      },
    },
  });

  documents.push({
    apiVersion: 'v1',
    kind: 'Service',
    metadata: { name, namespace, labels: candidateLabels },
    spec: {
      type: 'ClusterIP',
      selector: candidateLabels,
      ports: [{ port: config.port, targetPort: config.port, protocol: 'TCP' }],
    },
  });

  const ingressAnnotations: Record<string, string> = {
    'kubernetes.io/ingress.class': runtimeConfig.ingressClassName,
    'nginx.ingress.kubernetes.io/whitelist-source-range': runtimeConfig.officeNetworkCidrs,
    'teamwork/office-network-only': 'true',
  };
  const authorizeUrl = accessAuthorizeUrl();
  if (authorizeUrl) {
    const signinUrl = authorizeUrl.replace(/\/authorize$/, '/signin');
    ingressAnnotations['nginx.ingress.kubernetes.io/auth-url'] = authorizeUrl;
    ingressAnnotations['nginx.ingress.kubernetes.io/auth-signin'] = signinUrl;
    ingressAnnotations['nginx.ingress.kubernetes.io/auth-response-headers'] = 'Authorization';
  }

  documents.push({
    apiVersion: 'networking.k8s.io/v1',
    kind: 'Ingress',
    metadata: { name: `${name}-ingress`, namespace, labels: candidateLabels, annotations: ingressAnnotations },
    spec: {
      rules: [
        {
          host,
          http: {
            paths: [
              {
                path: '/',
                pathType: 'Prefix',
                backend: {
                  service: { name, port: { number: config.port } },
                },
              },
            ],
          },
        },
      ],
    },
  });

  if (config.initJob) {
    documents.push({
      apiVersion: 'batch/v1',
      kind: 'Job',
      metadata: { name: config.initJob.name, namespace },
      spec: {
        template: {
          spec: {
            restartPolicy: 'OnFailure',
            containers: [
              {
                name: config.initJob.name,
                image: config.initJob.image,
                command: config.initJob.command,
              },
            ],
          },
        },
      },
    });
  }

  return documents.map((document) => YAML.stringify(document)).join('---\n');
}

export function buildCandidateManifest(
  environment: ApplicationEnvironment,
  version: { image: string; tag: string },
  config: UatApplicationConfig
): string {
  const namespace = environment.namespace || 'default';
  const stableName = environment.name;
  const name = `${stableName}-candidate`;
  const image = imageReference(version);
  const labels = { app: stableName, 'teamwork/uat': 'true', 'teamwork/version': 'candidate' };

  const env = plainEnvEntries(config);
  if (config.envSecrets?.length) {
    for (const ref of config.envSecrets) {
      env.push({
        name: ref.envName,
        valueFrom: { secretKeyRef: { name: ref.secretName || `${stableName}-credentials`, key: ref.secretKey } },
      });
    }
  }

  const deployment: Record<string, unknown> = {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name, namespace, labels },
    spec: {
      replicas: config.replicas,
      selector: { matchLabels: labels },
      template: {
        metadata: { labels },
        spec: {
          containers: [
            {
              name: config.appName,
              image,
              ports: [{ containerPort: config.port }],
              env,
            },
          ],
        },
      },
    },
  };

  const service: Record<string, unknown> = {
    apiVersion: 'v1',
    kind: 'Service',
    metadata: { name, namespace, labels },
    spec: {
      type: 'ClusterIP',
      selector: labels,
      ports: [{ port: config.port, targetPort: config.port, protocol: 'TCP' }],
    },
  };

  return [deployment, service].map((document) => YAML.stringify(document)).join('---\n');
}

export function buildRestartPatch(_environment: ApplicationEnvironment): Record<string, unknown> {
  return { spec: { template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } } } } };
}
