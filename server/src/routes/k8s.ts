import { Router, Response } from 'express';
import { AuthRequest, requireRole } from '../middleware/auth';
import { ApiResponse } from '../types';
import { k8sService } from '../services/k8s';
import { getVisibleProjects } from '../services/accessControl';

const router = Router();

function canReadNamespace(req: AuthRequest, namespace: string): boolean {
  if (req.user?.role === 'admin') return true;
  return getVisibleProjects(req.user!).some((project) => project.namespaces.includes(namespace));
}

// Get cluster info
router.get('/cluster', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  k8sService.getClusterInfo().then((cluster) => {
    res.json({
      success: true,
      data: cluster,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch cluster info',
    } as ApiResponse);
  });
});

router.get('/diagnostics', requireRole('admin', 'developer'), async (_req: AuthRequest, res: Response) => {
  try {
    const runtime = k8sService.getRuntimeStatus();
    const cluster = await k8sService.getClusterInfo();
    const namespaces = (await k8sService.listNamespaces()).filter((namespace) => canReadNamespace(_req, namespace.name));

    const namespaceDiagnostics = await Promise.all(
      namespaces.map(async (namespace) => {
        const [pods, services, ingresses] = await Promise.all([
          k8sService.listPods(namespace.name),
          k8sService.listServices(namespace.name),
          k8sService.listIngresses(namespace.name),
        ]);

        return {
          namespace: namespace.name,
          status: namespace.status,
          podCount: pods.length,
          serviceCount: services.length,
          ingressCount: ingresses.length,
        };
      })
    );

    res.json({
      success: true,
      data: {
        runtime,
        summary: {
          nodeCount: cluster.nodes.length,
          namespaceCount: namespaces.length,
          podCount: cluster.totalPods,
          serviceCount: cluster.totalServices,
          ingressCount: cluster.totalIngresses,
          unhealthyNodeCount: cluster.nodes.filter((node) => node.status !== 'Ready').length,
        },
        namespaces: namespaceDiagnostics,
      },
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to fetch Kubernetes diagnostics',
    } as ApiResponse);
  }
});

// Get nodes
router.get('/nodes', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  k8sService.listNodes().then((nodes) => {
    res.json({
      success: true,
      data: nodes,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch nodes',
    } as ApiResponse);
  });
});

// Get namespaces
router.get('/namespaces', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  k8sService.listNamespaces().then((namespaces) => {
    res.json({
      success: true,
      data: namespaces.filter((namespace) => canReadNamespace(req, namespace.name)),
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch namespaces',
    } as ApiResponse);
  });
});

// Get pods for a namespace
router.get('/namespaces/:namespace/pods', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  if (!canReadNamespace(req, req.params.namespace)) {
    return res.status(403).json({ success: false, error: 'Namespace access denied' } as ApiResponse);
  }
  k8sService.listPods(req.params.namespace).then((pods) => {
    res.json({
      success: true,
      data: pods,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch pods',
    } as ApiResponse);
  });
});

router.get('/namespaces/:namespace/pods/:pod/logs', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  if (!canReadNamespace(req, req.params.namespace)) {
    return res.status(403).json({ success: false, error: 'Namespace access denied' } as ApiResponse);
  }
  const tailLines = Number(req.query.tailLines) || 200;
  const container = typeof req.query.container === 'string' ? req.query.container : undefined;

  k8sService.getPodLogs(req.params.namespace, req.params.pod, { container, tailLines }).then((logs) => {
    res.json({
      success: true,
      data: logs,
    } as ApiResponse);
  }).catch((error) => {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to fetch pod logs',
    } as ApiResponse);
  });
});

// Get services for a namespace
router.get('/namespaces/:namespace/services', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  if (!canReadNamespace(req, req.params.namespace)) {
    return res.status(403).json({ success: false, error: 'Namespace access denied' } as ApiResponse);
  }
  k8sService.listServices(req.params.namespace).then((services) => {
    res.json({
      success: true,
      data: services,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch services',
    } as ApiResponse);
  });
});

// Get ingresses for a namespace
router.get('/namespaces/:namespace/ingresses', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  if (!canReadNamespace(req, req.params.namespace)) {
    return res.status(403).json({ success: false, error: 'Namespace access denied' } as ApiResponse);
  }
  k8sService.listIngresses(req.params.namespace).then((ingresses) => {
    res.json({
      success: true,
      data: ingresses,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch ingresses',
    } as ApiResponse);
  });
});

export default router;
