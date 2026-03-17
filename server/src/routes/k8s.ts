import { Router, Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import { store } from '../services/store';
import { ApiResponse } from '../types';

const router = Router();

// Get cluster info
router.get('/cluster', (req: AuthRequest, res: Response) => {
  try {
    const cluster = store.getK8sCluster();
    res.json({
      success: true,
      data: cluster,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch cluster info',
    } as ApiResponse);
  }
});

// Get nodes
router.get('/nodes', (req: AuthRequest, res: Response) => {
  try {
    const cluster = store.getK8sCluster();
    res.json({
      success: true,
      data: cluster.nodes,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch nodes',
    } as ApiResponse);
  }
});

// Get namespaces
router.get('/namespaces', (req: AuthRequest, res: Response) => {
  const namespaces = [
    { name: 'default', status: 'Active' },
    { name: 'production', status: 'Active' },
    { name: 'staging', status: 'Active' },
    { name: 'ai-platform', status: 'Active' },
    { name: 'data-science', status: 'Active' },
    { name: 'training', status: 'Active' },
    { name: 'kube-system', status: 'Active' },
  ];

  res.json({
    success: true,
    data: namespaces,
  } as ApiResponse);
});

// Get pods for a namespace
router.get('/namespaces/:namespace/pods', (req: AuthRequest, res: Response) => {
  try {
    const deployments = store.getDeployments().filter(d => d.namespace === req.params.namespace);
    const pods: any[] = [];

    deployments.forEach(deployment => {
      for (let i = 0; i < deployment.replicas; i++) {
        pods.push({
          name: `${deployment.name}-${Math.random().toString(36).substr(2, 9)}-${Math.random().toString(36).substr(2, 5)}`,
          namespace: deployment.namespace,
          deployment: deployment.name,
          status: deployment.status === 'running' ? 'Running' : 'Pending',
          restarts: Math.floor(Math.random() * 3),
          age: `${Math.floor(Math.random() * 10) + 1}d`,
          node: `worker-${Math.floor(Math.random() * 3) + 1}`,
          ip: `10.244.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}`,
        });
      }
    });

    res.json({
      success: true,
      data: pods,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch pods',
    } as ApiResponse);
  }
});

// Get services for a namespace
router.get('/namespaces/:namespace/services', (req: AuthRequest, res: Response) => {
  try {
    const deployments = store.getDeployments().filter(d => d.namespace === req.params.namespace);
    const services = deployments.map(d => ({
      name: d.name,
      namespace: d.namespace,
      type: 'ClusterIP',
      clusterIP: `10.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}`,
      ports: d.ports,
      age: `${Math.floor(Math.random() * 10) + 1}d`,
    }));

    res.json({
      success: true,
      data: services,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch services',
    } as ApiResponse);
  }
});

// Get ingresses for a namespace
router.get('/namespaces/:namespace/ingresses', (req: AuthRequest, res: Response) => {
  try {
    const deployments = store.getDeployments().filter(
      d => d.namespace === req.params.namespace && d.ingressEnabled
    );
    const ingresses = deployments.map(d => ({
      name: `${d.name}-ingress`,
      namespace: d.namespace,
      host: d.ingressHost,
      path: '/',
      backend: {
        serviceName: d.name,
        servicePort: d.ports[0]?.servicePort || 80,
      },
      age: `${Math.floor(Math.random() * 10) + 1}d`,
    }));

    res.json({
      success: true,
      data: ingresses,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch ingresses',
    } as ApiResponse);
  }
});

export default router;
