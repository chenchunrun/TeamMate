import { K8sContext } from './k8s/context';
import type {
  AuthUser,
  Deployment,
  DeploymentConfig,
  DeploymentHealthCheckReport,
  DeploymentManifestImportResult,
  DeploymentManifestValidationResult,
  K8sCluster,
  K8sEventSummary,
  K8sIngressSummary,
  K8sNamespace,
  K8sNode,
  K8sPodLog,
  K8sPodSummary,
  K8sServiceSummary,
} from '../types';
import type { PlatformIngressManifestOptions } from './platformIngressManifest';
import type { PlatformOfficeIngressApplyResult, PlatformOfficeIngressVerifyResult } from './k8s/ingress';
import { getClusterInfo as getClusterInfoImpl, getRuntimeStatus as getRuntimeStatusImpl, listNamespaces as listNamespacesImpl, listNodes as listNodesImpl, listPodUsageMetrics as listPodUsageMetricsImpl, probePodMetricsApi as probePodMetricsApiImpl } from './k8s/client';
import { getDeploymentById as getDeploymentByIdImpl, getDeploymentEvents as getDeploymentEventsImpl, getPodLogs as getPodLogsImpl, findDeploymentByName as findDeploymentByNameImpl, listDeployments as listDeploymentsImpl, listPods as listPodsImpl, listServices as listServicesImpl } from './k8s/workloads';
import { applyPlatformOfficeIngress as applyPlatformOfficeIngressImpl, listIngresses as listIngressesImpl, verifyPlatformOfficeIngress as verifyPlatformOfficeIngressImpl } from './k8s/ingress';
import { createDeployment as createDeploymentImpl } from './k8s/create';
import { applyDeploymentManifestBundle as applyDeploymentManifestBundleImpl, runDeploymentHealthChecks as runDeploymentHealthChecksImpl, validateDeploymentManifestBundle as validateDeploymentManifestBundleImpl } from './k8s/manifests';
import { attachServiceEndpoints as attachServiceEndpointsImpl, deleteDeployment as deleteDeploymentImpl, detachServiceEndpoints as detachServiceEndpointsImpl, restartDeployment as restartDeploymentImpl, rolloutDeploymentImage as rolloutDeploymentImageImpl, stopDeployment as stopDeploymentImpl, verifyDeploymentRollout as verifyDeploymentRolloutImpl } from './k8s/rollout';
import type { ManifestOwnership } from './k8s/policy';
export type { PlatformOfficeIngressApplyResult, PlatformOfficeIngressVerifyResult } from './k8s/ingress';

class K8sService {
  private readonly ctx = new K8sContext();

  getRuntimeStatus(){
    return getRuntimeStatusImpl(this.ctx);
  }

  async getClusterInfo(): Promise<K8sCluster>{
    return getClusterInfoImpl(this.ctx);
  }

  async listNodes(): Promise<K8sNode[]>{
    return listNodesImpl(this.ctx);
  }

  async listNamespaces(): Promise<K8sNamespace[]>{
    return listNamespacesImpl(this.ctx);
  }

  async listPods(namespace: string): Promise<K8sPodSummary[]>{
    return listPodsImpl(this.ctx, namespace);
  }

  async listPodUsageMetrics(namespace: string): Promise<
    Array<{
      name: string;
      namespace: string;
      cpuMilli: number;
      memoryGi: number;
      timestamp?: string;
    }>
  >{
    return listPodUsageMetricsImpl(this.ctx, namespace);
  }

  async probePodMetricsApi(namespace: string): Promise<{
    available: boolean;
    detail: string;
    sampleCount: number;
  }>{
    return probePodMetricsApiImpl(this.ctx, namespace);
  }

  async listServices(namespace: string): Promise<K8sServiceSummary[]>{
    return listServicesImpl(this.ctx, namespace);
  }

  async getPodLogs(namespace: string, podName: string, options?: { container?: string; tailLines?: number }): Promise<K8sPodLog>{
    return getPodLogsImpl(this.ctx, namespace, podName, options);
  }

  async getDeploymentEvents(id: string): Promise<K8sEventSummary[]>{
    return getDeploymentEventsImpl(this.ctx, id);
  }

  async listIngresses(namespace: string): Promise<K8sIngressSummary[]>{
    return listIngressesImpl(this.ctx, namespace);
  }

  async listDeployments(): Promise<Deployment[]>{
    return listDeploymentsImpl(this.ctx);
  }

  async getDeploymentById(id: string): Promise<Deployment | undefined>{
    return getDeploymentByIdImpl(this.ctx, id);
  }

  async findDeploymentByName(namespace: string, name: string): Promise<Deployment | undefined>{
    return findDeploymentByNameImpl(this.ctx, namespace, name);
  }

  async createDeployment(config: DeploymentConfig, createdBy: string): Promise<Deployment>{
    return createDeploymentImpl(this.ctx, config, createdBy);
  }

  async applyDeploymentManifestBundle(
    manifest: string,
    createdBy: string,
    projectId: string,
    user: AuthUser,
    options: { ownership?: ManifestOwnership; stopOnError?: boolean } = {}
  ): Promise<DeploymentManifestImportResult>{
    return applyDeploymentManifestBundleImpl(this.ctx, manifest, createdBy, projectId, user, options);
  }

  validateDeploymentManifestBundle(manifest: string, projectId: string, user: AuthUser): DeploymentManifestValidationResult{
    return validateDeploymentManifestBundleImpl(this.ctx, manifest, projectId, user);
  }

  async runDeploymentHealthChecks(
    deploymentIds: string[],
    options: { waitForReady?: boolean; timeoutMs?: number; intervalMs?: number } = {}
  ): Promise<DeploymentHealthCheckReport[]>{
    return runDeploymentHealthChecksImpl(this.ctx, deploymentIds, options);
  }

  async restartDeployment(id: string): Promise<Deployment | undefined>{
    return restartDeploymentImpl(this.ctx, id);
  }

  async stopDeployment(id: string): Promise<Deployment | undefined>{
    return stopDeploymentImpl(this.ctx, id);
  }

  async detachServiceEndpoints(name: string, namespace: string): Promise<void>{
    return detachServiceEndpointsImpl(this.ctx, name, namespace);
  }

  async attachServiceEndpoints(name: string, namespace: string): Promise<void>{
    return attachServiceEndpointsImpl(this.ctx, name, namespace);
  }

  async rolloutDeploymentImage(id: string, image: string): Promise<Deployment | undefined>{
    return rolloutDeploymentImageImpl(this.ctx, id, image);
  }

  async verifyDeploymentRollout(
    id: string,
    expectedImage: string,
    options: { timeoutMs?: number; intervalMs?: number } = {}
  ): Promise<{ passed: boolean; detail: string }>{
    return verifyDeploymentRolloutImpl(this.ctx, id, expectedImage, options);
  }

  async deleteDeployment(id: string): Promise<boolean>{
    return deleteDeploymentImpl(this.ctx, id);
  }

  async applyPlatformOfficeIngress(
    options: PlatformIngressManifestOptions = {}
  ): Promise<PlatformOfficeIngressApplyResult>{
    return applyPlatformOfficeIngressImpl(this.ctx, options);
  }

  async verifyPlatformOfficeIngress(options: PlatformIngressManifestOptions = {}): Promise<PlatformOfficeIngressVerifyResult>{
    return verifyPlatformOfficeIngressImpl(this.ctx, options);
  }
}

export const k8sService = new K8sService();
