import * as k8s from '@kubernetes/client-node';
import { existsSync } from 'fs';
import YAML from 'yaml';
import { runtimeConfig } from '../config/platform';
import { store } from './store';
import { buildPlatformOfficeIngressManifest, PlatformIngressManifestOptions } from './platformIngressManifest';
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
} from '../types';

type K8sProviderMode = 'mock' | 'real';

export interface PlatformOfficeIngressApplyResult {
  mode: K8sProviderMode;
  namespace: string;
  appName: string;
  ingressHost?: string;
  resources: {
    namespace: 'created' | 'updated' | 'skipped';
    deployment: 'created' | 'updated' | 'skipped';
    service: 'created' | 'updated' | 'skipped';
    ingress: 'created' | 'updated' | 'skipped';
  };
  verification: {
    namespace: {
      status: 'ready' | 'pending' | 'failed' | 'skipped';
      detail: string;
    };
    deployment: {
      status: 'ready' | 'pending' | 'failed' | 'skipped';
      detail: string;
    };
    service: {
      status: 'ready' | 'pending' | 'failed' | 'skipped';
      detail: string;
    };
    ingress: {
      status: 'ready' | 'pending' | 'failed' | 'skipped';
      detail: string;
    };
  };
}

export interface PlatformOfficeIngressVerifyResult {
  mode: K8sProviderMode;
  namespace: string;
  appName: string;
  ingressHost?: string;
  verification: PlatformOfficeIngressApplyResult['verification'];
}

class K8sService {
  private readonly mode: K8sProviderMode;
  private readonly kc?: k8s.KubeConfig;
  private readonly appsApi?: k8s.AppsV1Api;
  private readonly batchApi?: k8s.BatchV1Api;
  private readonly coreApi?: k8s.CoreV1Api;
  private readonly networkingApi?: k8s.NetworkingV1Api;
  private readonly customObjectsApi?: k8s.CustomObjectsApi;
  private readonly missingConfig: string[];
  private readonly initError?: string;

  constructor() {
    this.mode = (process.env.K8S_PROVIDER || 'mock') as K8sProviderMode;
    this.missingConfig =
      this.mode === 'real' && process.env.KUBECONFIG && !existsSync(process.env.KUBECONFIG)
        ? ['KUBECONFIG']
        : [];

    if (this.mode === 'real') {
      try {
        this.kc = new k8s.KubeConfig();
        if (process.env.KUBECONFIG) {
          this.kc.loadFromFile(process.env.KUBECONFIG);
        } else {
          this.kc.loadFromDefault();
        }
        this.appsApi = this.kc.makeApiClient(k8s.AppsV1Api);
        this.batchApi = this.kc.makeApiClient(k8s.BatchV1Api);
        this.coreApi = this.kc.makeApiClient(k8s.CoreV1Api);
        this.networkingApi = this.kc.makeApiClient(k8s.NetworkingV1Api);
        this.customObjectsApi = this.kc.makeApiClient(k8s.CustomObjectsApi);
      } catch (error) {
        this.initError = error instanceof Error ? error.message : 'Failed to initialize Kubernetes client';
      }
    }
  }

  getRuntimeStatus() {
    return {
      provider: this.mode,
      configured: this.mode === 'mock' || (!this.initError && this.missingConfig.length === 0),
      missingConfig: this.missingConfig,
      initError: this.initError || null,
      clusterName: runtimeConfig.clusterName,
      clusterVersion: runtimeConfig.clusterVersion,
      kubeconfig: this.mode === 'real' ? process.env.KUBECONFIG || 'default' : null,
    };
  }

  async getClusterInfo(): Promise<K8sCluster> {
    if (this.mode === 'mock' || !this.coreApi) {
      return store.getK8sCluster();
    }

    const [nodes, pods, services, ingresses] = await Promise.all([
      this.listNodes(),
      this.coreApi.listPodForAllNamespaces(),
      this.coreApi.listServiceForAllNamespaces(),
      this.networkingApi!.listIngressForAllNamespaces(),
    ]);

    return {
      name: runtimeConfig.clusterName,
      version: runtimeConfig.clusterVersion,
      nodes,
      totalPods: pods.body.items.length,
      totalServices: services.body.items.length,
      totalIngresses: ingresses.body.items.length,
    };
  }

  async listNodes(): Promise<K8sNode[]> {
    if (this.mode === 'mock' || !this.coreApi) {
      return store.getK8sCluster().nodes;
    }

    const response = await this.coreApi.listNode();
    return response.body.items.map((node: k8s.V1Node) => {
      const cpu = node.status?.capacity?.cpu || '0';
      const memory = node.status?.capacity?.memory || '0';
      const statusCondition = node.status?.conditions?.find((condition: k8s.V1NodeCondition) => condition.type === 'Ready');
      return {
        name: node.metadata?.name || 'unknown',
        role: node.metadata?.labels?.['node-role.kubernetes.io/control-plane'] ? 'master' : 'worker',
        status: statusCondition?.status === 'True' ? 'Ready' : 'NotReady',
        cpu: { current: 0, total: this.parseCpu(cpu), unit: 'm' },
        memory: { current: 0, total: this.parseMemory(memory), unit: 'Gi' },
        pods: 0,
        version: node.status?.nodeInfo?.kubeletVersion || runtimeConfig.clusterVersion,
      };
    });
  }

  async listNamespaces(): Promise<K8sNamespace[]> {
    if (this.mode === 'mock' || !this.coreApi) {
      return [
        { name: 'default', status: 'Active' },
        { name: 'production', status: 'Active' },
        { name: 'staging', status: 'Active' },
        { name: 'ai-platform', status: 'Active' },
        { name: 'data-science', status: 'Active' },
        { name: 'training', status: 'Active' },
        { name: 'kube-system', status: 'Active' },
      ];
    }

    const response = await this.coreApi.listNamespace();
    return response.body.items.map((item: k8s.V1Namespace) => ({
      name: item.metadata?.name || 'default',
      status: item.status?.phase || 'Unknown',
    }));
  }

  async listPods(namespace: string): Promise<K8sPodSummary[]> {
    if (this.mode === 'mock' || !this.coreApi) {
      const deployments = store.getDeployments().filter((item) => item.namespace === namespace);
      return deployments.flatMap((deployment) =>
        Array.from({ length: deployment.replicas }).map((_, index) => ({
          name: `${deployment.name}-${index + 1}`,
          namespace: deployment.namespace,
          deployment: deployment.name,
          status: deployment.status === 'running' ? 'Running' : 'Pending',
          restarts: 0,
          age: '1d',
          node: `worker-${(index % 3) + 1}`,
          ip: `10.244.0.${10 + index}`,
        }))
      );
    }

    const response = await this.coreApi.listNamespacedPod(namespace);
    return response.body.items.map((pod: k8s.V1Pod) => ({
      name: pod.metadata?.name || 'unknown',
      namespace: pod.metadata?.namespace || namespace,
      deployment:
        pod.metadata?.ownerReferences?.find((owner: k8s.V1OwnerReference) => owner.kind === 'ReplicaSet')?.name?.split('-').slice(0, -1).join('-') ||
        pod.metadata?.labels?.app ||
        'unknown',
      status: pod.status?.phase || 'Unknown',
      restarts: pod.status?.containerStatuses?.reduce((sum: number, container: k8s.V1ContainerStatus) => sum + (container.restartCount || 0), 0) || 0,
      age: this.toAge(pod.metadata?.creationTimestamp),
      node: pod.spec?.nodeName || 'unknown',
      ip: pod.status?.podIP,
    }));
  }

  async listPodUsageMetrics(namespace: string): Promise<
    Array<{
      name: string;
      namespace: string;
      cpuMilli: number;
      memoryGi: number;
      timestamp?: string;
    }>
  > {
    if (this.mode === 'mock' || !this.customObjectsApi) {
      return [];
    }

    try {
      const response = await this.customObjectsApi.listNamespacedCustomObject(
        'metrics.k8s.io',
        'v1beta1',
        namespace,
        'pods'
      );
      const body = response.body as {
        items?: Array<{
          metadata?: { name?: string; namespace?: string };
          timestamp?: string;
          containers?: Array<{ usage?: { cpu?: string; memory?: string } }>;
        }>;
      };

      return (body.items || []).map((item) => {
        const cpuMilli = (item.containers || []).reduce((sum, container) => {
          return sum + this.parseCpuUsageToMilli(container.usage?.cpu);
        }, 0);
        const memoryGi = (item.containers || []).reduce((sum, container) => {
          return sum + this.parseMemoryUsageToGi(container.usage?.memory);
        }, 0);

        return {
          name: item.metadata?.name || 'unknown',
          namespace: item.metadata?.namespace || namespace,
          cpuMilli: Number(cpuMilli.toFixed(2)),
          memoryGi: Number(memoryGi.toFixed(4)),
          timestamp: item.timestamp,
        };
      });
    } catch {
      return [];
    }
  }

  async probePodMetricsApi(namespace: string): Promise<{
    available: boolean;
    detail: string;
    sampleCount: number;
  }> {
    if (this.mode === 'mock') {
      return {
        available: false,
        detail: 'mock 模式下未启用 metrics.k8s.io',
        sampleCount: 0,
      };
    }
    if (!this.customObjectsApi) {
      return {
        available: false,
        detail: 'Kubernetes CustomObjectsApi 未初始化',
        sampleCount: 0,
      };
    }

    try {
      const response = await this.customObjectsApi.listNamespacedCustomObject(
        'metrics.k8s.io',
        'v1beta1',
        namespace,
        'pods'
      );
      const body = response.body as { items?: unknown[] };
      const sampleCount = (body.items || []).length;
      return {
        available: true,
        detail: sampleCount > 0 ? `已获取 ${sampleCount} 条 Pod 指标样本` : 'metrics API 可访问，但当前无 Pod 指标样本',
        sampleCount,
      };
    } catch (error) {
      return {
        available: false,
        detail: error instanceof Error ? error.message : '读取 metrics.k8s.io 失败',
        sampleCount: 0,
      };
    }
  }

  async listServices(namespace: string): Promise<K8sServiceSummary[]> {
    if (this.mode === 'mock' || !this.coreApi) {
      return store
        .getDeployments()
        .filter((item) => item.namespace === namespace)
        .map((deployment) => ({
          name: deployment.name,
          namespace: deployment.namespace,
          type: 'ClusterIP',
          clusterIP: '10.0.0.1',
          ports: deployment.ports,
          age: this.toAge(deployment.createdAt),
        }));
    }

    const response = await this.coreApi.listNamespacedService(namespace);
    return response.body.items.map((service: k8s.V1Service) => ({
      name: service.metadata?.name || 'unknown',
      namespace: service.metadata?.namespace || namespace,
      type: service.spec?.type || 'ClusterIP',
      clusterIP: service.spec?.clusterIP,
      ports: (service.spec?.ports || []).map((port: k8s.V1ServicePort) => ({
        containerPort: Number(port.targetPort) || port.port || 80,
        servicePort: port.port || 80,
        protocol: (port.protocol as 'TCP' | 'UDP') || 'TCP',
      })),
      age: this.toAge(service.metadata?.creationTimestamp),
    }));
  }

  async getPodLogs(namespace: string, podName: string, options?: { container?: string; tailLines?: number }): Promise<K8sPodLog> {
    const tailLines = options?.tailLines || 200;

    if (this.mode === 'mock' || !this.coreApi) {
      return {
        podName,
        namespace,
        container: options?.container,
        tailLines,
        fetchedAt: new Date().toISOString(),
        content: [
          `[${new Date().toISOString()}] INFO Booting pod ${podName}`,
          `[${new Date().toISOString()}] INFO Namespace ${namespace}`,
          `[${new Date().toISOString()}] INFO Container ready`,
          `[${new Date().toISOString()}] WARN Mock mode enabled, returning simulated logs`,
        ].join('\n'),
      };
    }

    const response = await this.coreApi.readNamespacedPodLog(
      podName,
      namespace,
      options?.container,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      tailLines,
      true
    );

    return {
      podName,
      namespace,
      container: options?.container,
      tailLines,
      fetchedAt: new Date().toISOString(),
      content: response.body as string,
    };
  }

  async getDeploymentEvents(id: string): Promise<K8sEventSummary[]> {
    const deployment = await this.getDeploymentById(id);
    if (!deployment) {
      return [];
    }

    if (this.mode === 'mock' || !this.coreApi) {
      const baseEvents: K8sEventSummary[] = [
        {
          id: `${deployment.id}-scheduled`,
          namespace: deployment.namespace,
          involvedKind: 'Deployment',
          involvedName: deployment.name,
          type: 'Normal',
          reason: 'ScalingReplicaSet',
          message: `Scaled deployment ${deployment.name} to ${deployment.replicas} replicas.`,
          hint: this.buildEventHint('ScalingReplicaSet', `Scaled deployment ${deployment.name} to ${deployment.replicas} replicas.`),
          count: 1,
          lastTimestamp: deployment.updatedAt,
        },
      ];

      if (deployment.status === 'pending') {
        baseEvents.unshift({
          id: `${deployment.id}-pending`,
          namespace: deployment.namespace,
          involvedKind: 'Pod',
          involvedName: `${deployment.name}-1`,
          type: 'Warning',
          reason: 'ImagePullBackOff',
          message: `Pod ${deployment.name}-1 is waiting for image pull.`,
          hint: this.buildEventHint('ImagePullBackOff', `Pod ${deployment.name}-1 is waiting for image pull.`),
          count: 3,
          lastTimestamp: deployment.updatedAt,
        });
      }

      if (deployment.status === 'failed') {
        baseEvents.unshift({
          id: `${deployment.id}-failed`,
          namespace: deployment.namespace,
          involvedKind: 'Pod',
          involvedName: `${deployment.name}-1`,
          type: 'Warning',
          reason: 'CrashLoopBackOff',
          message: `Pod ${deployment.name}-1 is restarting repeatedly.`,
          hint: this.buildEventHint('CrashLoopBackOff', `Pod ${deployment.name}-1 is restarting repeatedly.`),
          count: 5,
          lastTimestamp: deployment.updatedAt,
        });
      }

      return baseEvents;
    }

    const response = await this.coreApi.listNamespacedEvent(deployment.namespace);
    const relatedNames = new Set<string>([
      deployment.name,
      ...(
        await this.listPods(deployment.namespace)
      )
        .filter((pod) => pod.deployment === deployment.name || pod.name.startsWith(`${deployment.name}-`))
        .map((pod) => pod.name),
    ]);

    return response.body.items
      .filter((event: k8s.CoreV1Event) => {
        const involvedName = event.involvedObject?.name;
        return involvedName ? relatedNames.has(involvedName) : false;
      })
      .map((event: k8s.CoreV1Event, index: number) => ({
        id: event.metadata?.uid || `${deployment.id}-event-${index}`,
        namespace: event.metadata?.namespace || deployment.namespace,
        involvedKind: event.involvedObject?.kind || 'Unknown',
        involvedName: event.involvedObject?.name || 'unknown',
        type: event.type || 'Normal',
        reason: event.reason || 'Unknown',
        message: event.message || '',
        hint: this.buildEventHint(event.reason || 'Unknown', event.message || ''),
        count: event.count || 1,
        lastTimestamp:
          event.lastTimestamp?.toString() ||
          event.eventTime?.toString() ||
          event.metadata?.creationTimestamp?.toString() ||
          new Date().toISOString(),
      }))
      .sort((left, right) => new Date(right.lastTimestamp).getTime() - new Date(left.lastTimestamp).getTime());
  }

  async listIngresses(namespace: string): Promise<K8sIngressSummary[]> {
    if (this.mode === 'mock' || !this.networkingApi) {
      return store
        .getDeployments()
        .filter((item) => item.namespace === namespace && item.ingressEnabled)
        .map((deployment) => ({
          name: `${deployment.name}-ingress`,
          namespace: deployment.namespace,
          host: deployment.ingressHost,
          path: '/',
          backend: {
            serviceName: deployment.name,
            servicePort: deployment.ports[0]?.servicePort || 80,
          },
          age: this.toAge(deployment.createdAt),
        }));
    }

    const response = await this.networkingApi.listNamespacedIngress(namespace);
    return response.body.items.flatMap((ingress: k8s.V1Ingress) =>
      (ingress.spec?.rules || []).map((rule: k8s.V1IngressRule) => ({
        name: ingress.metadata?.name || 'unknown',
        namespace: ingress.metadata?.namespace || namespace,
        host: rule.host,
        path: rule.http?.paths?.[0]?.path || '/',
        backend: {
          serviceName: rule.http?.paths?.[0]?.backend.service?.name || 'unknown',
          servicePort: rule.http?.paths?.[0]?.backend.service?.port?.number || 80,
        },
        age: this.toAge(ingress.metadata?.creationTimestamp),
      }))
    );
  }

  async listDeployments(): Promise<Deployment[]> {
    if (this.mode === 'mock' || !this.appsApi) {
      return store.getDeployments();
    }

    const [deployments, services, ingresses, pvcs] = await Promise.all([
      this.appsApi.listDeploymentForAllNamespaces(),
      this.coreApi!.listServiceForAllNamespaces(),
      this.networkingApi!.listIngressForAllNamespaces(),
      this.coreApi!.listPersistentVolumeClaimForAllNamespaces(),
    ]);
    const pvcMap = new Map<string, k8s.V1PersistentVolumeClaim>();
    pvcs.body.items.forEach((item) => {
      const namespace = item.metadata?.namespace;
      const name = item.metadata?.name;
      if (!namespace || !name) {
        return;
      }
      pvcMap.set(`${namespace}/${name}`, item);
    });

    return deployments.body.items.map((deployment: k8s.V1Deployment) => {
      const namespace = deployment.metadata?.namespace || 'default';
      const name = deployment.metadata?.name || 'unknown';
      const container = deployment.spec?.template.spec?.containers?.[0];
      const persistenceVolume = deployment.spec?.template.spec?.volumes?.find(
        (volume) => volume.persistentVolumeClaim?.claimName
      );
      const claimName = persistenceVolume?.persistentVolumeClaim?.claimName;
      const pvc = claimName ? pvcMap.get(`${namespace}/${claimName}`) : undefined;
      const mountPath = container?.volumeMounts?.find((mount) => mount.name === persistenceVolume?.name)?.mountPath;
      const matchedService = services.body.items.find(
        (service: k8s.V1Service) => service.metadata?.namespace === namespace && service.metadata?.name === name
      );
      const matchedIngress = ingresses.body.items.find((ingress: k8s.V1Ingress) =>
        ingress.metadata?.namespace === namespace &&
        ingress.spec?.rules?.some((rule: k8s.V1IngressRule) =>
          rule.http?.paths?.some((path: k8s.V1HTTPIngressPath) => path.backend.service?.name === name)
        )
      );
      const envEntries = (container?.env || []).flatMap((envVar: k8s.V1EnvVar) => {
        if (!envVar.name) {
          return [];
        }
        if (typeof envVar.value === 'string') {
          return [[envVar.name, envVar.value] as const];
        }
        return [];
      });
      const envSecrets = (container?.env || []).flatMap((envVar: k8s.V1EnvVar) => {
        const secretRef = envVar.valueFrom?.secretKeyRef;
        if (!envVar.name || !secretRef?.name || !secretRef.key) {
          return [];
        }
        return [{
          envName: envVar.name,
          secretName: secretRef.name,
          secretKey: secretRef.key,
        }];
      });
      const normalizedEnvEntries = new Map(envEntries);
      const normalizedEnvSecrets = [...envSecrets];
      const knownSecretEnvNames = new Set(normalizedEnvSecrets.map((item) => item.envName));
      for (const [envName] of normalizedEnvEntries.entries()) {
        if (!['DB_PASSWORD', 'MYSQL_PASSWORD', 'MYSQL_ROOT_PASSWORD', 'POSTGRES_PASSWORD', 'REDIS_PASSWORD'].includes(envName)) {
          continue;
        }
        if (!knownSecretEnvNames.has(envName)) {
          normalizedEnvSecrets.push({
            envName,
            secretName: `${name}-credentials`,
            secretKey:
              envName === 'DB_PASSWORD'
                ? 'db-password'
                : envName === 'MYSQL_ROOT_PASSWORD'
                ? 'root-password'
                : envName === 'REDIS_PASSWORD'
                ? 'redis-password'
                : 'password',
          });
        }
        normalizedEnvEntries.delete(envName);
      }

      return {
        id: deployment.metadata?.uid || `${namespace}:${name}`,
        name,
        namespace,
        image: container?.image || '',
        replicas: deployment.spec?.replicas || 0,
        availableReplicas: deployment.status?.availableReplicas || 0,
        ports: (matchedService?.spec?.ports || []).map((port: k8s.V1ServicePort) => ({
          containerPort: Number(port.targetPort) || port.port || 80,
          servicePort: port.port || 80,
          protocol: (port.protocol as 'TCP' | 'UDP') || 'TCP',
        })),
        ingressEnabled: Boolean(matchedIngress),
        ingressHost: matchedIngress?.spec?.rules?.[0]?.host,
        status: this.resolveDeploymentStatus(deployment.status?.availableReplicas, deployment.spec?.replicas),
        createdAt: deployment.metadata?.creationTimestamp?.toString() || new Date().toISOString(),
        updatedAt: deployment.metadata?.creationTimestamp?.toString() || new Date().toISOString(),
        labels: deployment.metadata?.labels || {},
        env: Object.fromEntries(normalizedEnvEntries),
        envSecrets: normalizedEnvSecrets,
        createdBy: deployment.metadata?.annotations?.['teamwork/created-by'] || 'system',
        persistence: claimName
          ? {
              enabled: true,
              pvcName: claimName,
              mountPath: mountPath || '/data',
              size: pvc?.spec?.resources?.requests?.storage?.toString() || '10Gi',
              storageClassName: pvc?.spec?.storageClassName || undefined,
              accessMode: (pvc?.spec?.accessModes?.[0] as 'ReadWriteOnce' | 'ReadWriteMany' | 'ReadOnlyMany' | undefined) || 'ReadWriteOnce',
            }
          : undefined,
      };
    });
  }

  async getDeploymentById(id: string): Promise<Deployment | undefined> {
    const deployments = await this.listDeployments();
    return deployments.find((deployment) => deployment.id === id);
  }

  async createDeployment(config: DeploymentConfig, createdBy: string): Promise<Deployment> {
    const secretEnvNames = new Set((config.envSecrets || []).map((item) => item.envName));
    const persistedEnv = Object.fromEntries(
      Object.entries(config.env || {}).filter(([name]) => !secretEnvNames.has(name))
    );

    if (this.mode === 'mock' || !this.appsApi || !this.coreApi) {
      return store.createDeployment({
        name: config.name,
        namespace: config.namespace,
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
          await this.coreApi.createNamespacedSecret(config.namespace, secretPayload);
        } catch (error) {
          if (error instanceof k8s.HttpError && error.statusCode === 409) {
            await this.coreApi.replaceNamespacedSecret(secretName, config.namespace, secretPayload);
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
        await this.coreApi.createNamespacedPersistentVolumeClaim(config.namespace, pvcPayload);
      } catch (error) {
        if (!(error instanceof k8s.HttpError) || error.statusCode !== 409) {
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

    await this.appsApi.createNamespacedDeployment(config.namespace, {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: {
          name: config.name,
          namespace: config.namespace,
          annotations: {
            'teamwork/created-by': createdBy,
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
      });

    await this.coreApi.createNamespacedService(config.namespace, {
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
      });

    if (config.ingressEnabled && this.networkingApi) {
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
      await this.networkingApi.createNamespacedIngress(config.namespace, {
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
        });
    }

    const deployment = await this.findDeploymentByName(config.namespace, config.name);
    if (!deployment) {
      throw new Error('Deployment created but not found');
    }
    return deployment;
  }

  async applyDeploymentManifestBundle(
    manifest: string,
    createdBy: string
  ): Promise<DeploymentManifestImportResult> {
    const documents = YAML.parseAllDocuments(manifest)
      .map((doc) => doc.toJSON() as Record<string, unknown> | null)
      .filter((doc): doc is Record<string, unknown> => Boolean(doc));
    const applied: DeploymentManifestImportResult['applied'] = [];
    const skipped: DeploymentManifestImportResult['skipped'] = [];
    const warnings: string[] = [];

    if (!documents.length) {
      return {
        mode: this.mode,
        applied,
        skipped: [{ kind: 'Unknown', namespace: 'default', name: '-', reason: '未解析到有效 YAML 文档' }],
        warnings: ['请提供至少一个 Kubernetes 资源文档。'],
        deployments: [],
      };
    }

    if (this.mode === 'mock' || !this.appsApi || !this.coreApi) {
      return this.applyManifestInMock(documents, createdBy);
    }

    const deploymentRefs: Array<{ namespace: string; name: string }> = [];
    for (const item of documents) {
      const kind = String(item.kind || '').trim();
      const metadata = (item.metadata || {}) as Record<string, unknown>;
      const name = String(metadata.name || '').trim();
      const namespace = String(metadata.namespace || 'default').trim() || 'default';
      if (!kind || !name) {
        skipped.push({ kind: kind || 'Unknown', namespace, name: name || '-', reason: '缺少 kind 或 metadata.name' });
        continue;
      }

      try {
        if (kind === 'Namespace') {
          const action = await this.createOrPatchNamespace(item as unknown as k8s.V1Namespace);
          if (action === 'created' || action === 'updated') applied.push({ kind, namespace: '-', name, action });
          continue;
        }
        if (kind === 'PersistentVolumeClaim') {
          const action = await this.createOrPatchPersistentVolumeClaim(namespace, name, item as unknown as k8s.V1PersistentVolumeClaim);
          if (action === 'created' || action === 'updated') applied.push({ kind, namespace, name, action });
          continue;
        }
        if (kind === 'ConfigMap') {
          const action = await this.createOrPatchConfigMap(namespace, name, item as unknown as k8s.V1ConfigMap);
          if (action === 'created' || action === 'updated') applied.push({ kind, namespace, name, action });
          continue;
        }
        if (kind === 'Deployment') {
          const deploymentDoc = item as unknown as k8s.V1Deployment;
          deploymentDoc.metadata = {
            ...(deploymentDoc.metadata || {}),
            annotations: {
              ...(deploymentDoc.metadata?.annotations || {}),
              'teamwork/created-by': createdBy,
            },
          };
          const action = await this.createOrPatchDeployment(namespace, name, deploymentDoc);
          if (action === 'created' || action === 'updated') applied.push({ kind, namespace, name, action });
          deploymentRefs.push({ namespace, name });
          continue;
        }
        if (kind === 'Service') {
          const action = await this.createOrPatchService(namespace, name, item as unknown as k8s.V1Service);
          if (action === 'created' || action === 'updated') applied.push({ kind, namespace, name, action });
          continue;
        }
        if (kind === 'Job') {
          const action = await this.createOrReplaceJob(namespace, name, item as unknown as k8s.V1Job);
          if (action === 'created' || action === 'updated') applied.push({ kind, namespace, name, action });
          continue;
        }
        if (kind === 'Ingress') {
          const hosts = this.collectIngressHosts(item as unknown as k8s.V1Ingress);
          const invalidHosts = hosts.filter((host) => !this.isOfficeIngressHost(host));
          if (invalidHosts.length > 0) {
            skipped.push({
              kind,
              namespace,
              name,
              reason: `Ingress host 非办公网域: ${invalidHosts.join(', ')}`,
            });
            warnings.push(`已拒绝 Ingress ${namespace}/${name}，仅允许 ${runtimeConfig.ingressDomain} 域名`);
            continue;
          }
          const action = await this.createOrPatchIngress(namespace, name, item as unknown as k8s.V1Ingress);
          if (action === 'created' || action === 'updated') applied.push({ kind, namespace, name, action });
          continue;
        }
        skipped.push({ kind, namespace, name, reason: `当前不支持导入 ${kind}` });
      } catch (error) {
        skipped.push({
          kind,
          namespace,
          name,
          reason: error instanceof Error ? error.message : '处理失败',
        });
      }
    }

    const deployments = await Promise.all(
      deploymentRefs.map(async (ref) => this.findDeploymentByName(ref.namespace, ref.name))
    );

    return {
      mode: this.mode,
      applied,
      skipped,
      warnings,
      deployments: deployments.filter((item): item is Deployment => Boolean(item)),
    };
  }

  validateDeploymentManifestBundle(manifest: string): DeploymentManifestValidationResult {
    const documents = YAML.parseAllDocuments(manifest)
      .map((doc) => doc.toJSON() as Record<string, unknown> | null)
      .filter((doc): doc is Record<string, unknown> => Boolean(doc));
    const skipped: DeploymentManifestValidationResult['skipped'] = [];
    const warnings: string[] = [];
    let applicableDocuments = 0;
    const supportedKinds = new Set([
      'Namespace',
      'PersistentVolumeClaim',
      'ConfigMap',
      'Deployment',
      'Service',
      'Job',
      'Ingress',
    ]);

    if (!documents.length) {
      return {
        mode: this.mode,
        valid: false,
        parsedDocuments: 0,
        applicableDocuments: 0,
        skipped: [
          {
            kind: 'Unknown',
            namespace: 'default',
            name: '-',
            reason: '未解析到有效 YAML 文档',
          },
        ],
        warnings: ['请提供至少一个 Kubernetes 资源文档。'],
      };
    }

    documents.forEach((item) => {
      const kind = String(item.kind || '').trim();
      const metadata = (item.metadata || {}) as Record<string, unknown>;
      const name = String(metadata.name || '').trim();
      const namespace = String(metadata.namespace || 'default').trim() || 'default';

      if (!kind || !name) {
        skipped.push({
          kind: kind || 'Unknown',
          namespace,
          name: name || '-',
          reason: '缺少 kind 或 metadata.name',
        });
        return;
      }

      if (!supportedKinds.has(kind)) {
        skipped.push({
          kind,
          namespace,
          name,
          reason: `当前不支持导入 ${kind}`,
        });
        return;
      }

      if (kind === 'Ingress') {
        const hosts = this.collectIngressHosts(item as unknown as k8s.V1Ingress);
        const invalidHosts = hosts.filter((host) => !this.isOfficeIngressHost(host));
        if (invalidHosts.length > 0) {
          skipped.push({
            kind,
            namespace,
            name,
            reason: `Ingress host 非办公网域: ${invalidHosts.join(', ')}`,
          });
          warnings.push(`仅允许 ${runtimeConfig.ingressDomain} 域名，已标记 ${namespace}/${name}`);
          return;
        }
      }

      applicableDocuments += 1;
    });

    return {
      mode: this.mode,
      valid: skipped.length === 0 && applicableDocuments > 0,
      parsedDocuments: documents.length,
      applicableDocuments,
      skipped,
      warnings,
    };
  }

  async runDeploymentHealthChecks(
    deploymentIds: string[],
    options: { waitForReady?: boolean; timeoutMs?: number; intervalMs?: number } = {}
  ): Promise<DeploymentHealthCheckReport[]> {
    const reports: DeploymentHealthCheckReport[] = [];
    const waitForReady = options.waitForReady === true;
    const timeoutMs = Number.isFinite(options.timeoutMs) && (options.timeoutMs as number) > 0
      ? Math.floor(options.timeoutMs as number)
      : 60_000;
    const intervalMs = Number.isFinite(options.intervalMs) && (options.intervalMs as number) > 0
      ? Math.floor(options.intervalMs as number)
      : 3_000;

    for (const deploymentId of deploymentIds) {
      let latest = await this.evaluateDeploymentHealth(deploymentId);
      if (waitForReady && latest.level !== 'healthy') {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, intervalMs));
          latest = await this.evaluateDeploymentHealth(deploymentId);
          if (latest.level === 'healthy') {
            break;
          }
        }
      }
      reports.push(latest);
    }
    return reports;
  }

  async restartDeployment(id: string): Promise<Deployment | undefined> {
    if (this.mode === 'mock' || !this.appsApi) {
      const deployment = store.getDeploymentById(id);
      if (!deployment) return undefined;
      return store.updateDeployment(id, {
        status: 'running',
        availableReplicas: deployment.replicas,
      });
    }

    const deployment = await this.getDeploymentById(id);
    if (!deployment) return undefined;
    await this.appsApi.patchNamespacedDeployment(
      deployment.name,
      deployment.namespace,
      {
        spec: {
          template: {
            metadata: {
              annotations: {
                'kubectl.kubernetes.io/restartedAt': new Date().toISOString(),
              },
            },
          },
        },
      },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        headers: { 'Content-Type': 'application/merge-patch+json' },
      }
    );
    return this.findDeploymentByName(deployment.namespace, deployment.name);
  }

  async stopDeployment(id: string): Promise<Deployment | undefined> {
    if (this.mode === 'mock' || !this.appsApi) {
      return store.updateDeployment(id, {
        status: 'stopped',
        availableReplicas: 0,
      });
    }

    const deployment = await this.getDeploymentById(id);
    if (!deployment) return undefined;
    await this.appsApi.patchNamespacedDeploymentScale(
      deployment.name,
      deployment.namespace,
      {
        spec: {
          replicas: 0,
        },
      },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        headers: { 'Content-Type': 'application/merge-patch+json' },
      }
    );
    return this.findDeploymentByName(deployment.namespace, deployment.name);
  }

  async rolloutDeploymentImage(id: string, image: string): Promise<Deployment | undefined> {
    if (this.mode === 'mock' || !this.appsApi) {
      const deployment = store.getDeploymentById(id);
      if (!deployment) return undefined;
      return store.updateDeployment(id, {
        image,
        status: 'running',
        availableReplicas: deployment.replicas,
      });
    }

    const deployment = await this.getDeploymentById(id);
    if (!deployment) return undefined;

    await this.appsApi.patchNamespacedDeployment(
      deployment.name,
      deployment.namespace,
      {
        spec: {
          template: {
            spec: {
              containers: [
                {
                  name: deployment.name,
                  image,
                },
              ],
            },
          },
        },
      },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        headers: { 'Content-Type': 'application/strategic-merge-patch+json' },
      }
    );

    return this.findDeploymentByName(deployment.namespace, deployment.name);
  }

  async verifyDeploymentRollout(
    id: string,
    expectedImage: string,
    options: { timeoutMs?: number; intervalMs?: number } = {}
  ): Promise<{ passed: boolean; detail: string }> {
    const timeoutMs = Number.isFinite(options.timeoutMs) && (options.timeoutMs as number) > 0
      ? Math.floor(options.timeoutMs as number)
      : 45_000;
    const intervalMs = Number.isFinite(options.intervalMs) && (options.intervalMs as number) > 0
      ? Math.floor(options.intervalMs as number)
      : 3_000;

    if (this.mode === 'mock' || !this.appsApi) {
      const deployment = store.getDeploymentById(id);
      if (!deployment) {
        return { passed: false, detail: 'Deployment not found' };
      }
      const imageMatched = deployment.image === expectedImage;
      const ready = deployment.status === 'running' && deployment.availableReplicas >= deployment.replicas;
      return {
        passed: imageMatched && ready,
        detail: imageMatched && ready
          ? 'mock 模式下镜像变更已生效且副本可用'
          : `mock 模式校验失败: image=${deployment.image}, available=${deployment.availableReplicas}/${deployment.replicas}, status=${deployment.status}`,
      };
    }

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const deployment = await this.getDeploymentById(id);
      if (!deployment) {
        return { passed: false, detail: 'Deployment not found' };
      }
      const imageMatched = deployment.image === expectedImage;
      const ready = deployment.availableReplicas >= deployment.replicas && deployment.replicas > 0;
      if (imageMatched && ready) {
        return {
          passed: true,
          detail: `镜像已切换到 ${expectedImage}，副本就绪 ${deployment.availableReplicas}/${deployment.replicas}`,
        };
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }

    const latest = await this.getDeploymentById(id);
    if (!latest) {
      return { passed: false, detail: 'Deployment not found after rollout timeout' };
    }
    return {
      passed: false,
      detail: `发布超时，当前 image=${latest.image}，就绪副本 ${latest.availableReplicas}/${latest.replicas}`,
    };
  }

  async deleteDeployment(id: string): Promise<boolean> {
    if (this.mode === 'mock' || !this.appsApi || !this.coreApi) {
      return store.deleteDeployment(id);
    }

    const deployment = await this.getDeploymentById(id);
    if (!deployment) return false;

    await this.appsApi.deleteNamespacedDeployment(deployment.name, deployment.namespace);
    await this.coreApi.deleteNamespacedService(deployment.name, deployment.namespace).catch(() => undefined);
    await this.networkingApi?.deleteNamespacedIngress(`${deployment.name}-ingress`, deployment.namespace).catch(() => undefined);
    return true;
  }

  async applyPlatformOfficeIngress(
    options: PlatformIngressManifestOptions = {}
  ): Promise<PlatformOfficeIngressApplyResult> {
    const [namespaceDoc, deploymentDoc, serviceDoc, ingressDoc] = buildPlatformOfficeIngressManifest(options);
    const namespace = namespaceDoc.metadata?.name || 'teamwork-system';
    const appName = deploymentDoc.metadata?.name || 'teamwork-platform';
    const ingressHost = ingressDoc.spec?.rules?.[0]?.host;

    if (this.mode === 'mock' || !this.coreApi || !this.appsApi || !this.networkingApi) {
      return {
        mode: this.mode,
        namespace,
        appName,
        ingressHost,
        resources: {
          namespace: 'skipped',
          deployment: 'skipped',
          service: 'skipped',
          ingress: 'skipped',
        },
        verification: {
          namespace: { status: 'skipped', detail: 'mock 模式未执行真实校验。' },
          deployment: { status: 'skipped', detail: 'mock 模式未执行真实校验。' },
          service: { status: 'skipped', detail: 'mock 模式未执行真实校验。' },
          ingress: { status: 'skipped', detail: 'mock 模式未执行真实校验。' },
        },
      };
    }

    let namespaceResult: 'created' | 'updated' | 'skipped';
    let deploymentResult: 'created' | 'updated' | 'skipped';
    let serviceResult: 'created' | 'updated' | 'skipped';
    let ingressResult: 'created' | 'updated' | 'skipped';

    try {
      namespaceResult = await this.createOrPatchNamespace(namespaceDoc as k8s.V1Namespace);
    } catch (error) {
      throw new Error(`平台入口下发失败(namespace): ${this.toK8sErrorMessage(error)}`);
    }
    try {
      deploymentResult = await this.createOrPatchDeployment(
        namespace,
        appName,
        deploymentDoc as k8s.V1Deployment
      );
    } catch (error) {
      throw new Error(`平台入口下发失败(deployment): ${this.toK8sErrorMessage(error)}`);
    }
    try {
      serviceResult = await this.createOrPatchService(
        namespace,
        appName,
        serviceDoc as k8s.V1Service
      );
    } catch (error) {
      throw new Error(`平台入口下发失败(service): ${this.toK8sErrorMessage(error)}`);
    }
    try {
      ingressResult = await this.createOrPatchIngress(
        namespace,
        ingressDoc.metadata?.name || `${appName}-ingress`,
        ingressDoc as k8s.V1Ingress
      );
    } catch (error) {
      throw new Error(`平台入口下发失败(ingress): ${this.toK8sErrorMessage(error)}`);
    }
    const verification = await this.verifyPlatformOfficeIngressResources(
      namespace,
      appName,
      ingressDoc.metadata?.name || `${appName}-ingress`,
      ingressHost
    );

    return {
      mode: this.mode,
      namespace,
      appName,
      ingressHost,
      resources: {
        namespace: namespaceResult,
        deployment: deploymentResult,
        service: serviceResult,
        ingress: ingressResult,
      },
      verification,
    };
  }

  async verifyPlatformOfficeIngress(options: PlatformIngressManifestOptions = {}): Promise<PlatformOfficeIngressVerifyResult> {
    const [namespaceDoc, deploymentDoc, , ingressDoc] = buildPlatformOfficeIngressManifest(options);
    const namespace = namespaceDoc.metadata?.name || 'teamwork-system';
    const appName = deploymentDoc.metadata?.name || 'teamwork-platform';
    const ingressHost = ingressDoc.spec?.rules?.[0]?.host;
    const ingressName = ingressDoc.metadata?.name || `${appName}-ingress`;

    if (this.mode === 'mock' || !this.coreApi || !this.appsApi || !this.networkingApi) {
      return {
        mode: this.mode,
        namespace,
        appName,
        ingressHost,
        verification: {
          namespace: { status: 'skipped', detail: 'mock 模式未执行真实校验。' },
          deployment: { status: 'skipped', detail: 'mock 模式未执行真实校验。' },
          service: { status: 'skipped', detail: 'mock 模式未执行真实校验。' },
          ingress: { status: 'skipped', detail: 'mock 模式未执行真实校验。' },
        },
      };
    }

    return {
      mode: this.mode,
      namespace,
      appName,
      ingressHost,
      verification: await this.verifyPlatformOfficeIngressResources(namespace, appName, ingressName, ingressHost),
    };
  }

  private async findDeploymentByName(namespace: string, name: string) {
    const deployments = await this.listDeployments();
    return deployments.find((deployment) => deployment.namespace === namespace && deployment.name === name);
  }

  private resolveDeploymentStatus(availableReplicas = 0, replicas = 0): Deployment['status'] {
    if (replicas === 0) return 'stopped';
    if (availableReplicas >= replicas) return 'running';
    if (availableReplicas > 0) return 'pending';
    return 'pending';
  }

  private parseCpu(value: string) {
    if (value.endsWith('m')) return Number(value.replace('m', ''));
    return Number(value) * 1000;
  }

  private parseMemory(value: string) {
    if (value.endsWith('Ki')) return Math.round(Number(value.replace('Ki', '')) / 1024 / 1024);
    if (value.endsWith('Mi')) return Math.round(Number(value.replace('Mi', '')) / 1024);
    if (value.endsWith('Gi')) return Number(value.replace('Gi', ''));
    return Number(value);
  }

  private parseCpuUsageToMilli(value?: string) {
    if (!value) {
      return 0;
    }
    const normalized = value.trim();
    if (normalized.endsWith('n')) {
      return Number(normalized.slice(0, -1)) / 1_000_000;
    }
    if (normalized.endsWith('u')) {
      return Number(normalized.slice(0, -1)) / 1_000;
    }
    if (normalized.endsWith('m')) {
      return Number(normalized.slice(0, -1));
    }
    const cores = Number(normalized);
    return Number.isFinite(cores) ? cores * 1000 : 0;
  }

  private parseMemoryUsageToGi(value?: string) {
    if (!value) {
      return 0;
    }
    const bytes = this.parseMemoryQuantityToBytes(value);
    if (!Number.isFinite(bytes) || bytes <= 0) {
      return 0;
    }
    return bytes / (1024 * 1024 * 1024);
  }

  private parseMemoryQuantityToBytes(value: string) {
    const normalized = value.trim();
    const matched = normalized.match(/^([0-9]+(?:\.[0-9]+)?)([a-zA-Z]+)?$/);
    if (!matched) {
      return Number.NaN;
    }
    const amount = Number(matched[1]);
    const unit = matched[2] || '';
    if (!Number.isFinite(amount)) {
      return Number.NaN;
    }
    const factors: Record<string, number> = {
      Ki: 1024,
      Mi: 1024 ** 2,
      Gi: 1024 ** 3,
      Ti: 1024 ** 4,
      Pi: 1024 ** 5,
      Ei: 1024 ** 6,
      K: 1000,
      M: 1000 ** 2,
      G: 1000 ** 3,
      T: 1000 ** 4,
      P: 1000 ** 5,
      E: 1000 ** 6,
      '': 1,
    };
    const factor = factors[unit];
    if (!factor) {
      return Number.NaN;
    }
    return amount * factor;
  }

  private toAge(value?: string | Date) {
    if (!value) return 'unknown';
    const createdAt = new Date(value);
    const diffMs = Date.now() - createdAt.getTime();
    const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    if (days > 0) return `${days}d`;
    const hours = Math.floor(diffMs / (1000 * 60 * 60));
    if (hours > 0) return `${hours}h`;
    const minutes = Math.floor(diffMs / (1000 * 60));
    return `${Math.max(minutes, 1)}m`;
  }

  private buildEventHint(reason: string, message: string) {
    const normalizedReason = reason.toLowerCase();
    const normalizedMessage = message.toLowerCase();

    if (
      normalizedReason.includes('failedscheduling') ||
      normalizedMessage.includes('insufficient') ||
      normalizedMessage.includes('taint')
    ) {
      return '建议先检查节点可用资源、污点容忍和调度约束。';
    }

    if (
      normalizedReason.includes('failed') &&
      (normalizedMessage.includes('image') || normalizedMessage.includes('pull'))
    ) {
      return '建议检查 Harbor 镜像名称、Tag、拉取凭据和节点到仓库的连通性。';
    }

    if (
      normalizedReason.includes('imagepullbackoff') ||
      normalizedReason.includes('errimagepull') ||
      normalizedMessage.includes('image pull')
    ) {
      return '建议检查 Harbor 镜像名称、Tag、拉取凭据和节点到仓库的连通性。';
    }

    if (
      normalizedReason.includes('backoff') ||
      normalizedMessage.includes('crashloopbackoff') ||
      normalizedMessage.includes('back-off')
    ) {
      return '建议先查看容器启动日志、环境变量和探针配置。';
    }

    if (
      normalizedReason.includes('unhealthy') ||
      normalizedMessage.includes('readiness') ||
      normalizedMessage.includes('liveness')
    ) {
      return '建议检查健康检查探针、端口监听和应用启动耗时。';
    }

    return '建议结合最近事件与 Pod 日志进一步定位。';
  }

  private async createOrPatchNamespace(doc: k8s.V1Namespace): Promise<'created' | 'updated' | 'skipped'> {
    if (!this.coreApi) {
      return 'skipped';
    }
    const name = doc.metadata?.name;
    if (!name) {
      return 'skipped';
    }

    try {
      await this.coreApi.readNamespace(name);
      await this.coreApi.patchNamespace(
        name,
        { metadata: { labels: doc.metadata?.labels || {} } },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { headers: { 'Content-Type': 'application/merge-patch+json' } }
      );
      return 'updated';
    } catch (error) {
      if (this.isNotFoundError(error)) {
        await this.coreApi.createNamespace(doc);
        return 'created';
      }
      throw error;
    }
  }

  private async createOrPatchDeployment(
    namespace: string,
    name: string,
    doc: k8s.V1Deployment
  ): Promise<'created' | 'updated' | 'skipped'> {
    if (!this.appsApi) {
      return 'skipped';
    }

    try {
      const existing = await this.appsApi.readNamespacedDeployment(name, namespace);
      const replaceDoc: k8s.V1Deployment = {
        ...doc,
        metadata: {
          ...(doc.metadata || {}),
          name,
          namespace,
          resourceVersion: existing.body.metadata?.resourceVersion,
        },
      };
      await this.appsApi.replaceNamespacedDeployment(
        name,
        namespace,
        replaceDoc
      );
      return 'updated';
    } catch (error) {
      if (this.isNotFoundError(error)) {
        await this.appsApi.createNamespacedDeployment(namespace, doc);
        return 'created';
      }
      throw error;
    }
  }

  private async createOrPatchService(
    namespace: string,
    name: string,
    doc: k8s.V1Service
  ): Promise<'created' | 'updated' | 'skipped'> {
    if (!this.coreApi) {
      return 'skipped';
    }

    try {
      await this.coreApi.readNamespacedService(name, namespace);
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
      await this.coreApi.patchNamespacedService(
        name,
        namespace,
        safePatch,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { headers: { 'Content-Type': 'application/merge-patch+json' } }
      );
      return 'updated';
    } catch (error) {
      if (this.isNotFoundError(error)) {
        await this.coreApi.createNamespacedService(namespace, doc);
        return 'created';
      }
      throw error;
    }
  }

  private async createOrPatchIngress(
    namespace: string,
    name: string,
    doc: k8s.V1Ingress
  ): Promise<'created' | 'updated' | 'skipped'> {
    if (!this.networkingApi) {
      return 'skipped';
    }

    try {
      await this.networkingApi.readNamespacedIngress(name, namespace);
      await this.networkingApi.patchNamespacedIngress(
        name,
        namespace,
        doc,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { headers: { 'Content-Type': 'application/strategic-merge-patch+json' } }
      );
      return 'updated';
    } catch (error) {
      if (this.isNotFoundError(error)) {
        await this.networkingApi.createNamespacedIngress(namespace, doc);
        return 'created';
      }
      throw error;
    }
  }

  private async createOrPatchPersistentVolumeClaim(
    namespace: string,
    name: string,
    doc: k8s.V1PersistentVolumeClaim
  ): Promise<'created' | 'updated' | 'skipped'> {
    if (!this.coreApi) {
      return 'skipped';
    }
    try {
      await this.coreApi.readNamespacedPersistentVolumeClaim(name, namespace);
      await this.coreApi.patchNamespacedPersistentVolumeClaim(
        name,
        namespace,
        doc,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { headers: { 'Content-Type': 'application/strategic-merge-patch+json' } }
      );
      return 'updated';
    } catch (error) {
      if (this.isNotFoundError(error)) {
        await this.coreApi.createNamespacedPersistentVolumeClaim(namespace, doc);
        return 'created';
      }
      throw error;
    }
  }

  private async createOrPatchConfigMap(
    namespace: string,
    name: string,
    doc: k8s.V1ConfigMap
  ): Promise<'created' | 'updated' | 'skipped'> {
    if (!this.coreApi) {
      return 'skipped';
    }
    try {
      await this.coreApi.readNamespacedConfigMap(name, namespace);
      await this.coreApi.patchNamespacedConfigMap(
        name,
        namespace,
        doc,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { headers: { 'Content-Type': 'application/strategic-merge-patch+json' } }
      );
      return 'updated';
    } catch (error) {
      if (this.isNotFoundError(error)) {
        await this.coreApi.createNamespacedConfigMap(namespace, doc);
        return 'created';
      }
      throw error;
    }
  }

  private async createOrReplaceJob(
    namespace: string,
    name: string,
    doc: k8s.V1Job
  ): Promise<'created' | 'updated' | 'skipped'> {
    if (!this.batchApi) {
      return 'skipped';
    }
    try {
      await this.batchApi.readNamespacedJob(name, namespace);
      try {
        await this.batchApi.deleteNamespacedJob(
          name,
          namespace,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { propagationPolicy: 'Background' }
        );
      } catch (error) {
        if (!this.isNotFoundError(error)) {
          throw error;
        }
      }
      await this.batchApi.createNamespacedJob(namespace, doc);
      return 'updated';
    } catch (error) {
      if (this.isNotFoundError(error)) {
        await this.batchApi.createNamespacedJob(namespace, doc);
        return 'created';
      }
      throw error;
    }
  }

  private applyManifestInMock(
    documents: Array<Record<string, unknown>>,
    createdBy: string
  ): DeploymentManifestImportResult {
    const applied: DeploymentManifestImportResult['applied'] = [];
    const skipped: DeploymentManifestImportResult['skipped'] = [];
    const warnings: string[] = [];
    const pvcDefs = new Map<string, { size: string; storageClassName?: string; accessMode?: 'ReadWriteOnce' | 'ReadWriteMany' | 'ReadOnlyMany' }>();
    const ingressByService = new Map<string, string>();

    documents.forEach((item) => {
      const kind = String(item.kind || '').trim();
      const metadata = (item.metadata || {}) as Record<string, unknown>;
      const name = String(metadata.name || '').trim();
      const namespace = String(metadata.namespace || 'default').trim() || 'default';
      if (!kind || !name) {
        return;
      }
      if (kind === 'PersistentVolumeClaim') {
        const spec = (item.spec || {}) as Record<string, unknown>;
        const resources = (spec.resources || {}) as Record<string, unknown>;
        const requests = (resources.requests || {}) as Record<string, unknown>;
        const accessModes = Array.isArray(spec.accessModes) ? spec.accessModes : [];
        pvcDefs.set(`${namespace}/${name}`, {
          size: String(requests.storage || '10Gi'),
          storageClassName: spec.storageClassName ? String(spec.storageClassName) : undefined,
          accessMode: (accessModes[0] as 'ReadWriteOnce' | 'ReadWriteMany' | 'ReadOnlyMany' | undefined) || 'ReadWriteOnce',
        });
      }
      if (kind === 'ConfigMap' || kind === 'Job' || kind === 'Namespace' || kind === 'Service') {
        applied.push({ kind, namespace, name, action: 'created' });
      }
      if (kind === 'Ingress') {
        const spec = (item.spec || {}) as Record<string, unknown>;
        const rules = Array.isArray(spec.rules) ? spec.rules : [];
        const invalidHosts: string[] = [];
        rules.forEach((rule) => {
          const ruleObj = (rule || {}) as Record<string, unknown>;
          const host = String(ruleObj.host || '').trim();
          if (host && !this.isOfficeIngressHost(host)) {
            invalidHosts.push(host);
            return;
          }
          const http = (ruleObj.http || {}) as Record<string, unknown>;
          const paths = Array.isArray(http.paths) ? http.paths : [];
          paths.forEach((path) => {
            const pathObj = (path || {}) as Record<string, unknown>;
            const backend = (pathObj.backend || {}) as Record<string, unknown>;
            const service = (backend.service || {}) as Record<string, unknown>;
            const serviceName = String(service.name || '').trim();
            if (serviceName && host) {
              ingressByService.set(`${namespace}/${serviceName}`, host);
            }
          });
        });
        if (invalidHosts.length > 0) {
          skipped.push({
            kind,
            namespace,
            name,
            reason: `Ingress host 非办公网域: ${invalidHosts.join(', ')}`,
          });
          warnings.push(`mock 模式已拒绝 Ingress ${namespace}/${name}，仅允许 ${runtimeConfig.ingressDomain} 域名`);
        }
      }
    });

    const importedDeployments: Deployment[] = [];
    documents.forEach((item) => {
      const kind = String(item.kind || '').trim();
      const metadata = (item.metadata || {}) as Record<string, unknown>;
      const name = String(metadata.name || '').trim();
      const namespace = String(metadata.namespace || 'default').trim() || 'default';
      if (!kind || !name) {
        skipped.push({ kind: kind || 'Unknown', namespace, name: name || '-', reason: '缺少 kind 或 metadata.name' });
        return;
      }
      if (kind !== 'Deployment') {
        if (!['Service', 'Ingress', 'PersistentVolumeClaim', 'Namespace', 'ConfigMap', 'Job'].includes(kind)) {
          skipped.push({ kind, namespace, name, reason: 'mock 模式仅跟踪 Deployment/Service/Ingress/PVC/ConfigMap/Job' });
        }
        return;
      }

      const spec = (item.spec || {}) as Record<string, unknown>;
      const template = (spec.template || {}) as Record<string, unknown>;
      const podSpec = ((template.spec || {}) as Record<string, unknown>);
      const containers = Array.isArray(podSpec.containers) ? podSpec.containers : [];
      const primaryContainer = (containers[0] || {}) as Record<string, unknown>;
      const image = String(primaryContainer.image || '').trim();
      if (!image) {
        skipped.push({ kind, namespace, name, reason: 'Deployment 缺少容器镜像' });
        return;
      }

      const ports = (Array.isArray(primaryContainer.ports) ? primaryContainer.ports : [])
        .map((port) => {
          const portObj = (port || {}) as Record<string, unknown>;
          const containerPort = Number(portObj.containerPort || 0);
          return containerPort > 0
            ? { containerPort, servicePort: containerPort, protocol: 'TCP' as const }
            : null;
        })
        .filter((port): port is { containerPort: number; servicePort: number; protocol: 'TCP' } => Boolean(port));
      const envEntries = (Array.isArray(primaryContainer.env) ? primaryContainer.env : [])
        .map((entry) => {
          const envObj = (entry || {}) as Record<string, unknown>;
          const envName = String(envObj.name || '').trim();
          if (!envName) {
            return null;
          }
          if ('value' in envObj && envObj.value !== undefined) {
            return [envName, String(envObj.value || '')] as const;
          }
          return null;
        })
        .filter((entry): entry is readonly [string, string] => Boolean(entry));
      const envSecrets = (Array.isArray(primaryContainer.env) ? primaryContainer.env : [])
        .map((entry) => {
          const envObj = (entry || {}) as Record<string, unknown>;
          const envName = String(envObj.name || '').trim();
          const valueFrom = (envObj.valueFrom || {}) as Record<string, unknown>;
          const secretKeyRef = (valueFrom.secretKeyRef || {}) as Record<string, unknown>;
          const secretName = String(secretKeyRef.name || '').trim();
          const secretKey = String(secretKeyRef.key || '').trim();
          if (!envName || !secretName || !secretKey) {
            return null;
          }
          return { envName, secretName, secretKey };
        })
        .filter((entry): entry is { envName: string; secretName: string; secretKey: string } => Boolean(entry));
      const replicas = Number(spec.replicas || 1);
      const ingressHost = ingressByService.get(`${namespace}/${name}`);

      const volumes = Array.isArray(podSpec.volumes) ? podSpec.volumes : [];
      const pvcVolume = volumes
        .map((volume) => (volume || {}) as Record<string, unknown>)
        .find((volume) => {
          const pvc = (volume.persistentVolumeClaim || {}) as Record<string, unknown>;
          return Boolean(String(pvc.claimName || '').trim());
        });
      const pvcClaimName = pvcVolume
        ? String(((pvcVolume.persistentVolumeClaim || {}) as Record<string, unknown>).claimName || '').trim()
        : '';
      const volumeMounts = Array.isArray(primaryContainer.volumeMounts) ? primaryContainer.volumeMounts : [];
      const matchedMount = volumeMounts
        .map((mount) => (mount || {}) as Record<string, unknown>)
        .find((mount) => String(mount.name || '') === String(pvcVolume?.name || ''));
      const mountPath = String(matchedMount?.mountPath || '/data');
      const pvcKey = `${namespace}/${pvcClaimName}`;
      const pvcDef = pvcDefs.get(pvcKey);

      const persistence = pvcClaimName
        ? {
            enabled: true,
            pvcName: pvcClaimName,
            mountPath,
            size: pvcDef?.size || '10Gi',
            storageClassName: pvcDef?.storageClassName,
            accessMode: pvcDef?.accessMode || 'ReadWriteOnce',
          }
        : undefined;

      const existed = store.getDeployments().find((deployment) => deployment.name === name && deployment.namespace === namespace);
      const payload = {
        name,
        namespace,
        image,
        replicas: Number.isFinite(replicas) && replicas > 0 ? Math.floor(replicas) : 1,
        ports: ports.length ? ports : [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' as const }],
        ingressEnabled: Boolean(ingressHost),
        ingressHost,
        labels: { app: name },
        env: Object.fromEntries(envEntries),
        envSecrets,
        createdBy,
        persistence,
      };

      const deployment = existed
        ? store.updateDeployment(existed.id, payload)
        : store.createDeployment(payload);
      if (deployment) {
        importedDeployments.push(deployment);
      }

      applied.push({
        kind: 'Deployment',
        namespace,
        name,
        action: existed ? 'updated' : 'created',
      });
    });

    if (!applied.length) {
      warnings.push('未在编排文档中识别到可导入的 Deployment。');
    }
    return {
      mode: this.mode,
      applied,
      skipped,
      warnings,
      deployments: importedDeployments,
    };
  }

  private collectIngressHosts(doc: k8s.V1Ingress): string[] {
    return (doc.spec?.rules || [])
      .map((rule) => String(rule.host || '').trim())
      .filter((host) => Boolean(host));
  }

  private isOfficeIngressHost(host: string): boolean {
    if (host === runtimeConfig.ingressDomain || host.endsWith(`.${runtimeConfig.ingressDomain}`)) {
      return true;
    }
    return this.isPrivateIPv4(host);
  }

  private isPrivateIPv4(host: string): boolean {
    const segments = host.split('.');
    if (segments.length !== 4 || !segments.every((segment) => /^\d+$/.test(segment))) {
      return false;
    }
    const [a, b, c, d] = segments.map((segment) => Number(segment));
    if ([a, b, c, d].some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
      return false;
    }
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }

  private async evaluateDeploymentHealth(deploymentId: string): Promise<DeploymentHealthCheckReport> {
    const deployment = await this.getDeploymentById(deploymentId);
    if (!deployment) {
      return {
        deploymentId,
        deploymentName: 'unknown',
        namespace: 'unknown',
        checkedAt: new Date().toISOString(),
        level: 'critical',
        checks: [
          {
            id: 'deployment-exists',
            name: '部署存在性',
            status: 'failed',
            detail: 'Deployment not found',
          },
        ],
      };
    }

    const checks: DeploymentHealthCheckReport['checks'] = [];
    const running = deployment.status === 'running' && deployment.availableReplicas >= deployment.replicas;
    checks.push({
      id: 'deployment-ready',
      name: 'Deployment 副本就绪',
      status: running ? 'passed' : 'failed',
      detail: `状态 ${deployment.status}，就绪副本 ${deployment.availableReplicas}/${deployment.replicas}`,
    });

    const services = await this.listServices(deployment.namespace);
    const service = services.find((item) => item.name === deployment.name);
    checks.push({
      id: 'service-exists',
      name: 'Service 可用',
      status: service ? 'passed' : 'failed',
      detail: service ? `端口 ${service.ports.map((port) => String(port.servicePort)).join(', ')}` : '未找到同名 Service',
    });

    if (deployment.ingressEnabled) {
      const ingresses = await this.listIngresses(deployment.namespace);
      const ingress = ingresses.find((item) => item.backend.serviceName === deployment.name);
      const host = ingress?.host || deployment.ingressHost || '';
      if (!ingress) {
        checks.push({
          id: 'ingress-exists',
          name: 'Ingress 存在性',
          status: 'failed',
          detail: '未找到关联 Ingress',
        });
      } else if (!host) {
        checks.push({
          id: 'ingress-host',
          name: 'Ingress Host 配置',
          status: 'warning',
          detail: 'Ingress 未配置 host',
        });
      } else if (!this.isOfficeIngressHost(host)) {
        checks.push({
          id: 'ingress-office-domain',
          name: 'Ingress 办公网域',
          status: 'failed',
          detail: `Host ${host} 不在办公网域 ${runtimeConfig.ingressDomain} 内`,
        });
      } else {
        checks.push({
          id: 'ingress-office-domain',
          name: 'Ingress 办公网域',
          status: 'passed',
          detail: `Host ${host}`,
        });
      }
    }

    if (deployment.persistence?.enabled && deployment.persistence.pvcName) {
      if (this.mode === 'mock' || !this.coreApi) {
        checks.push({
          id: 'pvc-bound',
          name: 'PVC 绑定状态',
          status: 'passed',
          detail: `mock 模式按已配置处理: ${deployment.persistence.pvcName}`,
        });
      } else {
        try {
          const pvc = await this.coreApi.readNamespacedPersistentVolumeClaim(
            deployment.persistence.pvcName,
            deployment.namespace
          );
          const phase = pvc.body.status?.phase || 'Unknown';
          checks.push({
            id: 'pvc-bound',
            name: 'PVC 绑定状态',
            status: phase === 'Bound' ? 'passed' : 'warning',
            detail: `PVC ${deployment.persistence.pvcName} phase=${phase}`,
          });
        } catch (error) {
          checks.push({
            id: 'pvc-bound',
            name: 'PVC 绑定状态',
            status: 'failed',
            detail: error instanceof Error ? error.message : '读取 PVC 失败',
          });
        }
      }
    }

    const hasFailed = checks.some((item) => item.status === 'failed');
    const hasWarning = checks.some((item) => item.status === 'warning');
    return {
      deploymentId: deployment.id,
      deploymentName: deployment.name,
      namespace: deployment.namespace,
      checkedAt: new Date().toISOString(),
      level: hasFailed ? 'critical' : hasWarning ? 'warning' : 'healthy',
      checks,
    };
  }

  private isNotFoundError(error: unknown) {
    const statusCode = (error as { statusCode?: number })?.statusCode;
    const code = (error as { body?: { code?: number } })?.body?.code;
    return statusCode === 404 || code === 404;
  }

  private toK8sErrorMessage(error: unknown) {
    if (error instanceof Error) {
      const statusCode = (error as { statusCode?: number })?.statusCode;
      const body = (error as { body?: unknown })?.body;
      if (statusCode && body) {
        try {
          return `${error.message} (status=${statusCode}, body=${JSON.stringify(body)})`;
        } catch {
          return `${error.message} (status=${statusCode})`;
        }
      }
      if (statusCode) {
        return `${error.message} (status=${statusCode})`;
      }
      return error.message;
    }
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }

  private async verifyPlatformOfficeIngressResources(
    namespace: string,
    appName: string,
    ingressName: string,
    ingressHost?: string
  ): Promise<PlatformOfficeIngressApplyResult['verification']> {
    if (!this.coreApi || !this.appsApi || !this.networkingApi) {
      return {
        namespace: { status: 'skipped', detail: 'K8s 客户端未初始化，跳过校验。' },
        deployment: { status: 'skipped', detail: 'K8s 客户端未初始化，跳过校验。' },
        service: { status: 'skipped', detail: 'K8s 客户端未初始化，跳过校验。' },
        ingress: { status: 'skipped', detail: 'K8s 客户端未初始化，跳过校验。' },
      };
    }

    const namespaceCheck = await this.safeVerify(async () => {
      const result = await this.coreApi!.readNamespace(namespace);
      const phase = result.body.status?.phase || 'Unknown';
      if (phase === 'Active') {
        return { status: 'ready' as const, detail: `Namespace ${namespace} 已处于 Active。` };
      }
      return { status: 'pending' as const, detail: `Namespace ${namespace} 当前状态: ${phase}。` };
    });

    const deploymentCheck = await this.safeVerify(async () => {
      const result = await this.appsApi!.readNamespacedDeployment(appName, namespace);
      const desired = result.body.spec?.replicas || 0;
      const available = result.body.status?.availableReplicas || 0;
      if (desired > 0 && available >= desired) {
        return { status: 'ready' as const, detail: `Deployment 就绪副本 ${available}/${desired}。` };
      }
      return { status: 'pending' as const, detail: `Deployment 副本就绪中 ${available}/${desired}。` };
    });

    const serviceCheck = await this.safeVerify(async () => {
      const result = await this.coreApi!.readNamespacedService(appName, namespace);
      const clusterIP = result.body.spec?.clusterIP;
      if (clusterIP && clusterIP !== 'None') {
        return { status: 'ready' as const, detail: `Service ClusterIP: ${clusterIP}。` };
      }
      return { status: 'pending' as const, detail: 'Service 已创建，等待分配可用 ClusterIP。' };
    });

    const ingressCheck = await this.safeVerify(async () => {
      const result = await this.networkingApi!.readNamespacedIngress(ingressName, namespace);
      const hosts = (result.body.spec?.rules || []).map((rule) => rule.host).filter(Boolean) as string[];
      const hasHost = ingressHost ? hosts.includes(ingressHost) : hosts.length > 0;
      const className = result.body.spec?.ingressClassName || result.body.metadata?.annotations?.['kubernetes.io/ingress.class'];
      const whitelist = result.body.metadata?.annotations?.['nginx.ingress.kubernetes.io/whitelist-source-range'];
      if (hasHost && className === runtimeConfig.ingressClassName && whitelist === runtimeConfig.officeNetworkCidrs) {
        return { status: 'ready' as const, detail: `Ingress 校验通过，host: ${hosts.join(', ')}。` };
      }
      return {
        status: 'pending' as const,
        detail: `Ingress 已创建，等待配置完全生效（class=${className || 'n/a'}, host=${hosts.join(', ') || 'n/a'}）。`,
      };
    });

    return {
      namespace: namespaceCheck,
      deployment: deploymentCheck,
      service: serviceCheck,
      ingress: ingressCheck,
    };
  }

  private async safeVerify(
    reader: () => Promise<{ status: 'ready' | 'pending'; detail: string }>
  ): Promise<{ status: 'ready' | 'pending' | 'failed'; detail: string }> {
    try {
      return await reader();
    } catch (error) {
      return {
        status: 'failed',
        detail: error instanceof Error ? error.message : '校验失败',
      };
    }
  }
}

export const k8sService = new K8sService();
