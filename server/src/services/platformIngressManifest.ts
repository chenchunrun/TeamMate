import YAML from 'yaml';
import { runtimeConfig } from '../config/platform';

type AnyRecord = Record<string, any>;

export interface PlatformIngressManifestOptions {
  namespace?: string;
  appName?: string;
  image?: string;
  replicas?: number;
  ingressHost?: string;
  containerPort?: number;
  healthPath?: string;
}

function normalizeReplicas(value: number | undefined) {
  if (!Number.isFinite(value) || (value || 0) <= 0) {
    return 1;
  }
  return Math.floor(value as number);
}

export function buildPlatformOfficeIngressManifest(options: PlatformIngressManifestOptions = {}) {
  const namespace = options.namespace || process.env.PLATFORM_NAMESPACE || 'teamwork-system';
  const appName = options.appName || process.env.PLATFORM_APP_NAME || 'teamwork-platform';
  const image =
    options.image || process.env.PLATFORM_IMAGE || `${runtimeConfig.harborEndpoint}/platform/teamwork-platform:latest`;
  const replicas = normalizeReplicas(options.replicas ?? Number(process.env.PLATFORM_REPLICAS || 1));
  const ingressHost = options.ingressHost || process.env.PLATFORM_INGRESS_HOST || `platform.${runtimeConfig.ingressDomain}`;
  const containerPortRaw = options.containerPort ?? Number(process.env.PLATFORM_CONTAINER_PORT || 3001);
  const containerPort = Number.isFinite(containerPortRaw) && (containerPortRaw as number) > 0
    ? Math.floor(containerPortRaw as number)
    : 3001;
  const healthPathRaw = options.healthPath || process.env.PLATFORM_HEALTH_PATH || '/health';
  const healthPath = healthPathRaw.trim().startsWith('/') ? healthPathRaw.trim() : '/health';

  const labels = {
    'app.kubernetes.io/name': appName,
    'app.kubernetes.io/part-of': 'teamwork',
    'teamwork/office-network-only': 'true',
  };

  const ns: AnyRecord = {
    apiVersion: 'v1',
    kind: 'Namespace',
    metadata: {
      name: namespace,
      labels: {
        'teamwork/managed-by': 'teamwork-platform',
      },
    },
  };

  const deployment: AnyRecord = {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: {
      name: appName,
      namespace,
      labels,
    },
    spec: {
      replicas,
      selector: {
        matchLabels: labels,
      },
      template: {
        metadata: {
          labels,
        },
        spec: {
          containers: [
            {
              name: appName,
              image,
              imagePullPolicy: 'IfNotPresent',
              ports: [{ containerPort, name: 'http' }],
              readinessProbe: {
                httpGet: { path: healthPath, port: containerPort },
                initialDelaySeconds: 5,
                periodSeconds: 10,
              },
              livenessProbe: {
                httpGet: { path: healthPath, port: containerPort },
                initialDelaySeconds: 15,
                periodSeconds: 20,
              },
              resources: {
                requests: { cpu: '100m', memory: '128Mi' },
                limits: { cpu: '1000m', memory: '1024Mi' },
              },
            },
          ],
        },
      },
    },
  };

  const service: AnyRecord = {
    apiVersion: 'v1',
    kind: 'Service',
    metadata: {
      name: appName,
      namespace,
      labels,
    },
    spec: {
      type: 'ClusterIP',
      selector: labels,
      ports: [{ name: 'http', port: 80, targetPort: containerPort, protocol: 'TCP' }],
    },
  };

  const ingress: AnyRecord = {
    apiVersion: 'networking.k8s.io/v1',
    kind: 'Ingress',
    metadata: {
      name: `${appName}-ingress`,
      namespace,
      labels,
      annotations: {
        'kubernetes.io/ingress.class': runtimeConfig.ingressClassName,
        'nginx.ingress.kubernetes.io/whitelist-source-range': runtimeConfig.officeNetworkCidrs,
        'teamwork/office-network-only': 'true',
      },
    },
    spec: {
      ingressClassName: runtimeConfig.ingressClassName,
      rules: [
        {
          host: ingressHost,
          http: {
            paths: [
              {
                path: '/',
                pathType: 'Prefix',
                backend: {
                  service: {
                    name: appName,
                    port: { number: 80 },
                  },
                },
              },
            ],
          },
        },
      ],
    },
  };

  return [ns, deployment, service, ingress];
}

export function buildPlatformOfficeIngressManifestYaml(options: PlatformIngressManifestOptions = {}) {
  const docs = buildPlatformOfficeIngressManifest(options);
  return docs.map((doc) => YAML.stringify(doc).trimEnd()).join('\n---\n') + '\n';
}
