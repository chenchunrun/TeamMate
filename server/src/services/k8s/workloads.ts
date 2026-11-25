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
import { buildEventHint, resolveDeploymentStatus, toAge } from './helpers';

export async function listPods(ctx: K8sContext, namespace: string): Promise<K8sPodSummary[]> {
    if (ctx.mode === 'mock' || !ctx.coreApi) {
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

    const response = await ctx.coreApi.listNamespacedPod({ namespace });
    return response.items.map((pod: k8s.V1Pod) => ({
      name: pod.metadata?.name || 'unknown',
      namespace: pod.metadata?.namespace || namespace,
      deployment:
        pod.metadata?.ownerReferences?.find((owner: k8s.V1OwnerReference) => owner.kind === 'ReplicaSet')?.name?.split('-').slice(0, -1).join('-') ||
        pod.metadata?.labels?.app ||
        'unknown',
      status: pod.status?.phase || 'Unknown',
      restarts: pod.status?.containerStatuses?.reduce((sum: number, container: k8s.V1ContainerStatus) => sum + (container.restartCount || 0), 0) || 0,
      age: toAge(ctx, pod.metadata?.creationTimestamp),
      node: pod.spec?.nodeName || 'unknown',
      ip: pod.status?.podIP,
    }));
  }

export async function listServices(ctx: K8sContext, namespace: string): Promise<K8sServiceSummary[]> {
    if (ctx.mode === 'mock' || !ctx.coreApi) {
      return store
        .getDeployments()
        .filter((item) => item.namespace === namespace)
        .map((deployment) => ({
          name: deployment.name,
          namespace: deployment.namespace,
          type: 'ClusterIP',
          clusterIP: '10.0.0.1',
          ports: deployment.ports,
          age: toAge(ctx, deployment.createdAt),
        }));
    }

    const response = await ctx.coreApi.listNamespacedService({ namespace });
    return response.items.map((service: k8s.V1Service) => ({
      name: service.metadata?.name || 'unknown',
      namespace: service.metadata?.namespace || namespace,
      type: service.spec?.type || 'ClusterIP',
      clusterIP: service.spec?.clusterIP,
      ports: (service.spec?.ports || []).map((port: k8s.V1ServicePort) => ({
        containerPort: Number(port.targetPort) || port.port || 80,
        servicePort: port.port || 80,
        protocol: (port.protocol as 'TCP' | 'UDP') || 'TCP',
      })),
      age: toAge(ctx, service.metadata?.creationTimestamp),
    }));
  }

export async function getPodLogs(ctx: K8sContext, namespace: string, podName: string, options?: { container?: string; tailLines?: number }): Promise<K8sPodLog> {
    const tailLines = options?.tailLines || 200;

    if (ctx.mode === 'mock' || !ctx.coreApi) {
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

    const response = await ctx.coreApi.readNamespacedPodLog({
      name: podName,
      namespace,
      container: options?.container,
      follow: false,
      tailLines,
      timestamps: true,
    });

    return {
      podName,
      namespace,
      container: options?.container,
      tailLines,
      fetchedAt: new Date().toISOString(),
      content: response,
    };
  }

export async function getDeploymentEvents(ctx: K8sContext, id: string): Promise<K8sEventSummary[]> {
    const deployment = await getDeploymentById(ctx, id);
    if (!deployment) {
      return [];
    }

    if (ctx.mode === 'mock' || !ctx.coreApi) {
      const baseEvents: K8sEventSummary[] = [
        {
          id: `${deployment.id}-scheduled`,
          namespace: deployment.namespace,
          involvedKind: 'Deployment',
          involvedName: deployment.name,
          type: 'Normal',
          reason: 'ScalingReplicaSet',
          message: `Scaled deployment ${deployment.name} to ${deployment.replicas} replicas.`,
          hint: buildEventHint(ctx, 'ScalingReplicaSet', `Scaled deployment ${deployment.name} to ${deployment.replicas} replicas.`),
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
          hint: buildEventHint(ctx, 'ImagePullBackOff', `Pod ${deployment.name}-1 is waiting for image pull.`),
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
          hint: buildEventHint(ctx, 'CrashLoopBackOff', `Pod ${deployment.name}-1 is restarting repeatedly.`),
          count: 5,
          lastTimestamp: deployment.updatedAt,
        });
      }

      return baseEvents;
    }

    const response = await ctx.coreApi.listNamespacedEvent({ namespace: deployment.namespace });
    const relatedNames = new Set<string>([
      deployment.name,
      ...(
        await listPods(ctx, deployment.namespace)
      )
        .filter((pod) => pod.deployment === deployment.name || pod.name.startsWith(`${deployment.name}-`))
        .map((pod) => pod.name),
    ]);

    return response.items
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
        hint: buildEventHint(ctx, event.reason || 'Unknown', event.message || ''),
        count: event.count || 1,
        lastTimestamp:
          event.lastTimestamp?.toString() ||
          event.eventTime?.toString() ||
          event.metadata?.creationTimestamp?.toString() ||
          new Date().toISOString(),
      }))
      .sort((left, right) => new Date(right.lastTimestamp).getTime() - new Date(left.lastTimestamp).getTime());
  }

export async function listDeployments(ctx: K8sContext): Promise<Deployment[]> {
    if (ctx.mode === 'mock' || !ctx.appsApi) {
      return store.getDeployments();
    }

    const [deployments, services, ingresses, pvcs] = await Promise.all([
      ctx.appsApi.listDeploymentForAllNamespaces(),
      ctx.coreApi!.listServiceForAllNamespaces(),
      ctx.networkingApi!.listIngressForAllNamespaces(),
      ctx.coreApi!.listPersistentVolumeClaimForAllNamespaces(),
    ]);
    const pvcMap = new Map<string, k8s.V1PersistentVolumeClaim>();
    pvcs.items.forEach((item) => {
      const namespace = item.metadata?.namespace;
      const name = item.metadata?.name;
      if (!namespace || !name) {
        return;
      }
      pvcMap.set(`${namespace}/${name}`, item);
    });

    return deployments.items.map((deployment: k8s.V1Deployment) => {
      const namespace = deployment.metadata?.namespace || 'default';
      const name = deployment.metadata?.name || 'unknown';
      const container = deployment.spec?.template.spec?.containers?.[0];
      const persistenceVolume = deployment.spec?.template.spec?.volumes?.find(
        (volume) => volume.persistentVolumeClaim?.claimName
      );
      const claimName = persistenceVolume?.persistentVolumeClaim?.claimName;
      const pvc = claimName ? pvcMap.get(`${namespace}/${claimName}`) : undefined;
      const mountPath = container?.volumeMounts?.find((mount) => mount.name === persistenceVolume?.name)?.mountPath;
      const matchedService = services.items.find(
        (service: k8s.V1Service) => service.metadata?.namespace === namespace && service.metadata?.name === name
      );
      const matchedIngress = ingresses.items.find((ingress: k8s.V1Ingress) =>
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
        projectId: deployment.metadata?.annotations?.['teamwork/project-id'],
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
        status: resolveDeploymentStatus(ctx, deployment.status?.availableReplicas, deployment.spec?.replicas),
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

export async function getDeploymentById(ctx: K8sContext, id: string): Promise<Deployment | undefined> {
    const deployments = await listDeployments(ctx, );
    return deployments.find((deployment) => deployment.id === id);
  }

export async function findDeploymentByName(ctx: K8sContext, namespace: string, name: string) {
    const deployments = await listDeployments(ctx, );
    return deployments.find((deployment) => deployment.namespace === namespace && deployment.name === name);
  }
