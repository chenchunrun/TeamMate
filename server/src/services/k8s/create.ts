import * as k8s from '@kubernetes/client-node';
import YAML from 'yaml';
import { runtimeConfig } from '../../config/platform';
import { store } from '../store';
import { buildPlatformOfficeIngressManifest, PlatformIngressManifestOptions } from '../platformIngressManifest';
import type {
  Deployment,
  DeploymentHealthCheckReport,
  DeploymentManifestImportResult,
  DeploymentManifestValidationResult,
  DeploymentConfig,
  K8sCluster,
  K8sEventSummary,
  K8sIngressSummary,
  K8sNamespace,
  K8sNode,
  K8sPodLog,
  K8sPodSummary,
  K8sServiceSummary,
  PortMapping,
} from '../../types';
import type { K8sProviderMode } from './context';
import type { K8sContext } from './context';
import { findDeploymentByName } from './workloads';
import { isNotFoundError, k8sPatchOptions } from './helpers';

export async function createDeployment(ctx: K8sContext, config: DeploymentConfig, createdBy: string): Promise<Deployment> {
    const secretEnvNames = new Set((config.envSecrets || []).map((item) => item.envName));
    const persistedEnv = Object.fromEntries(
      Object.entries(config.env || {}).filter(([name]) => !secretEnvNames.has(name))
    );

    if (ctx.mode === 'mock' || !ctx.appsApi || !ctx.coreApi) {
      return store.createDeployment({
        name: config.name,
        namespace: config.namespace,
        projectId: config.projectId,
        image: config.image,
        replicas: config.replicas,
        ports: config.ports || [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' }],
        ingressEnabled: config.ingressEnabled || false,
        ingressHost: config.ingressHost,
        labels: { app: config.name },
        env: persistedEnv,
        envSecrets: config.envSecrets || [],
        createdBy,
        persistence: config.persistence?.enabled ? config.persistence : undefined,
      });
    }

    if (config.envSecrets?.length) {
      const secretMap = new Map<string, Record<string, string>>();
      for (const ref of config.envSecrets) {
        const value = config.env?.[ref.envName];
        if (typeof value !== 'string' || !value.length) {
          continue;
        }
        const current = secretMap.get(ref.secretName) || {};
        current[ref.secretKey] = value;
        secretMap.set(ref.secretName, current);
      }

      for (const [secretName, stringData] of secretMap.entries()) {
        const secretPayload: k8s.V1Secret = {
          apiVersion: 'v1',
          kind: 'Secret',
          metadata: {
            name: secretName,
            namespace: config.namespace,
            labels: {
              app: config.name,
              'teamwork-managed': 'true',
            },
          },
          type: 'Opaque',
          stringData,
        };
        try {
          await ctx.coreApi.createNamespacedSecret({ namespace: config.namespace, body: secretPayload });
        } catch (error) {
          if (error instanceof k8s.ApiException && error.code === 409) {
            await ctx.coreApi.replaceNamespacedSecret({ name: secretName, namespace: config.namespace, body: secretPayload });
          } else {
            throw error;
          }
        }
      }
    }

    if (config.persistence?.enabled) {
      const pvcPayload: k8s.V1PersistentVolumeClaim = {
        apiVersion: 'v1',
        kind: 'PersistentVolumeClaim',
        metadata: {
          name: config.persistence.pvcName,
          namespace: config.namespace,
          labels: {
            app: config.name,
            'teamwork-managed': 'true',
          },
        },
        spec: {
          accessModes: [config.persistence.accessMode || 'ReadWriteOnce'],
          resources: {
            requests: {
              storage: config.persistence.size,
            },
          },
          storageClassName: config.persistence.storageClassName || undefined,
        },
      };
      try {
        await ctx.coreApi.createNamespacedPersistentVolumeClaim({ namespace: config.namespace, body: pvcPayload });
      } catch (error) {
        if (!(error instanceof k8s.ApiException) || error.code !== 409) {
          throw error;
        }
      }
    }

    const persistenceVolumeName = config.persistence?.enabled ? 'app-data' : undefined;
    const containerEnv = [
      ...Object.entries(config.env || {})
        .filter(([name]) => !secretEnvNames.has(name))
        .map(([name, value]) => ({ name, value })),
      ...(config.envSecrets || []).map((item) => ({
        name: item.envName,
        valueFrom: {
          secretKeyRef: {
            name: item.secretName,
            key: item.secretKey,
          },
        },
      })),
    ];

    await ctx.appsApi.createNamespacedDeployment({ namespace: config.namespace, body: {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: {
          name: config.name,
          namespace: config.namespace,
          annotations: {
            'teamwork/created-by': createdBy,
            ...(config.projectId ? { 'teamwork/project-id': config.projectId } : {}),
          },
          labels: { app: config.name },
        },
        spec: {
          replicas: config.replicas,
          selector: { matchLabels: { app: config.name } },
          template: {
            metadata: { labels: { app: config.name } },
            spec: {
              containers: [
                {
                  name: config.name,
                  image: config.image,
                  ports: (config.ports || []).map((port) => ({ containerPort: port.containerPort, protocol: port.protocol })),
                  env: containerEnv,
                  volumeMounts: persistenceVolumeName
                    ? [
                        {
                          name: persistenceVolumeName,
                          mountPath: config.persistence?.mountPath || '/data',
                        },
                      ]
                    : undefined,
                },
              ],
              volumes: persistenceVolumeName
                ? [
                    {
                      name: persistenceVolumeName,
                      persistentVolumeClaim: {
                        claimName: config.persistence?.pvcName || '',
                      },
                    },
                  ]
                : undefined,
            },
          },
        },
      } });

    await ctx.coreApi.createNamespacedService({ namespace: config.namespace, body: {
        apiVersion: 'v1',
        kind: 'Service',
        metadata: { name: config.name, namespace: config.namespace },
        spec: {
          selector: { app: config.name },
          type: 'ClusterIP',
          ports: (config.ports || []).map((port) => ({
            port: port.servicePort,
            targetPort: port.containerPort,
            protocol: port.protocol,
          })),
        },
      } });

    if (config.ingressEnabled && ctx.networkingApi) {
      const pathRule: k8s.V1IngressRule = {
        http: {
          paths: [
            {
              path: '/',
              pathType: 'Prefix',
              backend: {
                service: {
                  name: config.name,
                  port: { number: config.ports?.[0]?.servicePort || 80 },
                },
              },
            },
          ],
        },
      };
      if (config.ingressHost) {
        pathRule.host = config.ingressHost;
      }
      await ctx.networkingApi.createNamespacedIngress({ namespace: config.namespace, body: {
          apiVersion: 'networking.k8s.io/v1',
          kind: 'Ingress',
          metadata: {
            name: `${config.name}-ingress`,
            namespace: config.namespace,
            annotations: {
              'kubernetes.io/ingress.class': runtimeConfig.ingressClassName,
              'nginx.ingress.kubernetes.io/whitelist-source-range': runtimeConfig.officeNetworkCidrs,
              'teamwork/office-network-only': 'true',
            },
          },
          spec: {
            ingressClassName: runtimeConfig.ingressClassName,
            rules: [pathRule],
          },
        } });
    }

    const deployment = await findDeploymentByName(ctx, config.namespace, config.name);
    if (!deployment) {
      throw new Error('Deployment created but not found');
    }
    return deployment;
  }

export async function createOrPatchNamespace(ctx: K8sContext, doc: k8s.V1Namespace): Promise<'created' | 'updated' | 'skipped'> {
    if (!ctx.coreApi) return 'skipped';
    const name = doc.metadata?.name;
    if (!name) return 'skipped';

    try {
      await ctx.coreApi.readNamespace({ name });
      await ctx.coreApi.patchNamespace(
        { name, body: { metadata: { labels: doc.metadata?.labels || {} } } },
        k8sPatchOptions('application/merge-patch+json')
      );
      return 'updated';
    } catch (error) {
      if (isNotFoundError(ctx, error)) {
        await ctx.coreApi.createNamespace({ body: doc });
        return 'created';
      }
      throw error;
    }
  }

export async function createOrPatchDeployment(ctx: K8sContext, 
    namespace: string,
    name: string,
    doc: k8s.V1Deployment
  ): Promise<'created' | 'updated' | 'skipped'> {
    if (!ctx.appsApi) {
      return 'skipped';
    }

    try {
      const existing = await ctx.appsApi.readNamespacedDeployment({ name, namespace });
      const replaceDoc: k8s.V1Deployment = {
        ...doc,
        metadata: {
          ...(doc.metadata || {}),
          name,
          namespace,
          resourceVersion: existing.metadata?.resourceVersion,
        },
      };
      await ctx.appsApi.replaceNamespacedDeployment({ name, namespace, body: replaceDoc });
      return 'updated';
    } catch (error) {
      if (isNotFoundError(ctx, error)) {
        await ctx.appsApi.createNamespacedDeployment({ namespace, body: doc });
        return 'created';
      }
      throw error;
    }
  }

export async function createOrPatchService(ctx: K8sContext, 
    namespace: string,
    name: string,
    doc: k8s.V1Service
  ): Promise<'created' | 'updated' | 'skipped'> {
    if (!ctx.coreApi) {
      return 'skipped';
    }

    try {
      await ctx.coreApi.readNamespacedService({ name, namespace });
      const safePatch: Partial<k8s.V1Service> = {
        metadata: {
          labels: doc.metadata?.labels || {},
          annotations: doc.metadata?.annotations || {},
        },
        spec: {
          type: doc.spec?.type || 'ClusterIP',
          selector: doc.spec?.selector || {},
          ports: doc.spec?.ports || [],
        },
      };
      await ctx.coreApi.patchNamespacedService(
        { name, namespace, body: safePatch },
        k8sPatchOptions('application/merge-patch+json')
      );
      return 'updated';
    } catch (error) {
      if (isNotFoundError(ctx, error)) {
        await ctx.coreApi.createNamespacedService({ namespace, body: doc });
        return 'created';
      }
      throw error;
    }
  }

export async function createOrPatchIngress(ctx: K8sContext, 
    namespace: string,
    name: string,
    doc: k8s.V1Ingress
  ): Promise<'created' | 'updated' | 'skipped'> {
    if (!ctx.networkingApi) {
      return 'skipped';
    }

    try {
      await ctx.networkingApi.readNamespacedIngress({ name, namespace });
      await ctx.networkingApi.patchNamespacedIngress(
        { name, namespace, body: doc },
        k8sPatchOptions('application/strategic-merge-patch+json')
      );
      return 'updated';
    } catch (error) {
      if (isNotFoundError(ctx, error)) {
        await ctx.networkingApi.createNamespacedIngress({ namespace, body: doc });
        return 'created';
      }
      throw error;
    }
  }

export async function createOrPatchPersistentVolumeClaim(ctx: K8sContext, 
    namespace: string,
    name: string,
    doc: k8s.V1PersistentVolumeClaim
  ): Promise<'created' | 'updated' | 'skipped'> {
    if (!ctx.coreApi) {
      return 'skipped';
    }
    try {
      await ctx.coreApi.readNamespacedPersistentVolumeClaim({ name, namespace });
      await ctx.coreApi.patchNamespacedPersistentVolumeClaim(
        { name, namespace, body: doc },
        k8sPatchOptions('application/strategic-merge-patch+json')
      );
      return 'updated';
    } catch (error) {
      if (isNotFoundError(ctx, error)) {
        await ctx.coreApi.createNamespacedPersistentVolumeClaim({ namespace, body: doc });
        return 'created';
      }
      throw error;
    }
  }

export async function createOrPatchConfigMap(ctx: K8sContext, 
    namespace: string,
    name: string,
    doc: k8s.V1ConfigMap
  ): Promise<'created' | 'updated' | 'skipped'> {
    if (!ctx.coreApi) {
      return 'skipped';
    }
    try {
      await ctx.coreApi.readNamespacedConfigMap({ name, namespace });
      await ctx.coreApi.patchNamespacedConfigMap(
        { name, namespace, body: doc },
        k8sPatchOptions('application/strategic-merge-patch+json')
      );
      return 'updated';
    } catch (error) {
      if (isNotFoundError(ctx, error)) {
        await ctx.coreApi.createNamespacedConfigMap({ namespace, body: doc });
        return 'created';
      }
      throw error;
    }
  }

export async function createOrPatchSecret(ctx: K8sContext,
    namespace: string,
    name: string,
    doc: k8s.V1Secret
  ): Promise<'created' | 'updated' | 'skipped'> {
    if (!ctx.coreApi) {
      return 'skipped';
    }
    try {
      await ctx.coreApi.readNamespacedSecret({ name, namespace });
      await ctx.coreApi.patchNamespacedSecret(
        { name, namespace, body: doc },
        k8sPatchOptions('application/strategic-merge-patch+json')
      );
      return 'updated';
    } catch (error) {
      if (isNotFoundError(ctx, error)) {
        await ctx.coreApi.createNamespacedSecret({ namespace, body: doc });
        return 'created';
      }
      throw error;
    }
  }

export async function createOrReplaceJob(ctx: K8sContext, 
    namespace: string,
    name: string,
    doc: k8s.V1Job
  ): Promise<'created' | 'updated' | 'skipped'> {
    if (!ctx.batchApi) {
      return 'skipped';
    }
    try {
      await ctx.batchApi.readNamespacedJob({ name, namespace });
      try {
        await ctx.batchApi.deleteNamespacedJob({ name, namespace, propagationPolicy: 'Background' });
      } catch (error) {
        if (!isNotFoundError(ctx, error)) {
          throw error;
        }
      }
      await ctx.batchApi.createNamespacedJob({ namespace, body: doc });
      return 'updated';
    } catch (error) {
      if (isNotFoundError(ctx, error)) {
        await ctx.batchApi.createNamespacedJob({ namespace, body: doc });
        return 'created';
      }
      throw error;
    }
  }
