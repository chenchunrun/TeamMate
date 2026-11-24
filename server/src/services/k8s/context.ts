import * as k8s from '@kubernetes/client-node';
import { existsSync } from 'fs';

export type K8sProviderMode = 'mock' | 'real';

export class K8sContext {
readonly mode: K8sProviderMode;
readonly kc?: k8s.KubeConfig;
readonly appsApi?: k8s.AppsV1Api;
readonly batchApi?: k8s.BatchV1Api;
readonly coreApi?: k8s.CoreV1Api;
readonly networkingApi?: k8s.NetworkingV1Api;
readonly customObjectsApi?: k8s.CustomObjectsApi;
readonly missingConfig: string[];
readonly initError?: string;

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
}
