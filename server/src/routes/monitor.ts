import { Router, Response } from 'express';
import { AuthRequest, requireRole } from '../middleware/auth';
import { store } from '../services/store';
import { ApiResponse } from '../types';
import { monitorService } from '../services/monitor';
import { requestMetricsService } from '../services/requestMetrics';
import { canAccessProject } from '../services/accessControl';
import { canReadDeployment, canWriteDeployment } from './deployments/shared';
import { k8sService } from '../services/k8s';
import type { Notification } from '../types';

const router = Router();

async function visibleDeploymentIds(req: AuthRequest): Promise<Set<string> | undefined> {
  if (req.user?.role === 'admin') return undefined;
  const deployments = await k8sService.listDeployments();
  return new Set(deployments.filter((deployment) => canReadDeployment(req.user, deployment)).map((item) => item.id));
}

function canReadNotification(req: AuthRequest, notification: Notification): boolean {
  if (req.user?.role === 'admin') return true;
  if (notification.userId) return notification.userId === req.user?.id;
  return Boolean(notification.projectId && canAccessProject(req.user!, notification.projectId, 'read'));
}

// Get dashboard stats
router.get('/dashboard', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  monitorService.getDashboardStats({ visibleDeploymentIds: await visibleDeploymentIds(req) }).then((stats) => {
    res.json({
      success: true,
      data: stats,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch dashboard stats',
    } as ApiResponse);
  });
});

router.get('/request-metrics', requireRole('admin'), (req: AuthRequest, res: Response) => {
  const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : 50;
  res.json({
    success: true,
    data: requestMetricsService.getSnapshot(limit),
  } as ApiResponse);
});

// Get app metrics
router.get('/metrics/:deploymentId', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  const deployment = await k8sService.getDeploymentById(req.params.deploymentId);
  if (deployment && !canReadDeployment(req.user, deployment)) {
    return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
  }
  monitorService.getDeploymentMetrics(req.params.deploymentId).then((metrics) => {
    if (!metrics) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }
    res.json({
      success: true,
      data: metrics,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch metrics',
    } as ApiResponse);
  });
});

router.get('/anomalies/:deploymentId', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  const deployment = await k8sService.getDeploymentById(req.params.deploymentId);
  if (deployment && !canReadDeployment(req.user, deployment)) {
    return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
  }
  monitorService.getDeploymentAnomalyReport(req.params.deploymentId).then((report) => {
    if (!report) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }
    return res.json({
      success: true,
      data: report,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to evaluate deployment anomalies',
    } as ApiResponse);
  });
});

// Get activity logs
router.get('/activities', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  try {
    const visibleIds = await visibleDeploymentIds(req);
    const limit = parseInt(req.query.limit as string) || 20;
    const resource = typeof req.query.resource === 'string' ? req.query.resource : undefined;
    const resourceId = typeof req.query.resourceId === 'string' ? req.query.resourceId : undefined;
    const type = req.query.type;
    const from = typeof req.query.from === 'string' ? req.query.from : undefined;
    const to = typeof req.query.to === 'string' ? req.query.to : undefined;
    const userId = typeof req.query.userId === 'string' ? req.query.userId : undefined;
    const logs = store.getActivityLogs(limit, {
      resource,
      resourceId,
      type: type === 'info' || type === 'success' || type === 'warning' || type === 'error'
        ? type
        : undefined,
      from,
      to,
      userId,
    }).filter((log) => !visibleIds || log.userId === req.user?.id || visibleIds.has(log.resourceId));
    res.json({
      success: true,
      data: logs,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch activity logs',
    } as ApiResponse);
  }
});

// Get notifications
router.get('/notifications', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  monitorService.getNotifications({ visibleDeploymentIds: await visibleDeploymentIds(req) }).then((notifications) => {
    res.json({
      success: true,
      data: notifications.filter((notification) => canReadNotification(req, notification)),
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch notifications',
    } as ApiResponse);
  });
});

router.get('/release-alerts', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  const visibleIds = await visibleDeploymentIds(req);
  const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 10;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : 10;
  monitorService.getReleaseRollbackAlerts(limit, visibleIds).then((alerts) => {
    res.json({
      success: true,
      data: alerts,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch release rollback alerts',
    } as ApiResponse);
  });
});

router.get('/ops-audits', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  const visibleIds = await visibleDeploymentIds(req);
  const deploymentId = typeof req.query.deploymentId === 'string' ? req.query.deploymentId : undefined;
  const actionType =
    req.query.actionType === 'restart' || req.query.actionType === 'stop' || req.query.actionType === 'rollback'
      ? req.query.actionType
      : req.query.actionType === 'all'
      ? 'all'
      : undefined;
  const operator = typeof req.query.operator === 'string' ? req.query.operator : undefined;
  const from = typeof req.query.from === 'string' ? req.query.from : undefined;
  const to = typeof req.query.to === 'string' ? req.query.to : undefined;
  const pageRaw = typeof req.query.page === 'string' ? Number(req.query.page) : 1;
  const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 10;
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : 10;

  monitorService.getOpsAuditPage({
    deploymentId,
    actionType,
    operator,
    from,
    to,
    page,
    limit,
    visibleDeploymentIds: visibleIds,
  }).then((payload) => {
    res.json({
      success: true,
      data: payload,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch operation audits',
    } as ApiResponse);
  });
});

router.get('/ops-audits/export', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  const visibleIds = await visibleDeploymentIds(req);
  const deploymentId = typeof req.query.deploymentId === 'string' ? req.query.deploymentId : undefined;
  const actionType =
    req.query.actionType === 'restart' || req.query.actionType === 'stop' || req.query.actionType === 'rollback'
      ? req.query.actionType
      : req.query.actionType === 'all'
      ? 'all'
      : undefined;
  const operator = typeof req.query.operator === 'string' ? req.query.operator : undefined;
  const from = typeof req.query.from === 'string' ? req.query.from : undefined;
  const to = typeof req.query.to === 'string' ? req.query.to : undefined;

  monitorService.exportOpsAuditCsv({
    deploymentId,
    actionType,
    operator,
    from,
    to,
    visibleDeploymentIds: visibleIds,
  }).then((content) => {
    if (!req.user?.id) {
      throw new Error('User not authenticated');
    }
    store.addActivityLog({
      userId: req.user.id,
      userName: req.user.name || '未知用户',
      action: '导出运维联动审计',
      resource: '部署',
      resourceId: deploymentId || 'all',
      details: '导出重启/停止/回滚运维动作审计清单',
      type: 'info',
    });
    const filename = `ops-audit-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.status(200).send(content);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to export operation audits',
    } as ApiResponse);
  });
});

router.get('/audit-digest-verifications', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  const visibleIds = await visibleDeploymentIds(req);
  const deploymentId = typeof req.query.deploymentId === 'string' ? req.query.deploymentId : undefined;
  const result =
    req.query.result === 'passed' ||
    req.query.result === 'failed' ||
    req.query.result === 'error' ||
    req.query.result === 'missing_digest'
      ? req.query.result
      : req.query.result === 'all'
      ? 'all'
      : undefined;
  const taskId = typeof req.query.taskId === 'string' ? req.query.taskId : undefined;
  const operator = typeof req.query.operator === 'string' ? req.query.operator : undefined;
  const from = typeof req.query.from === 'string' ? req.query.from : undefined;
  const to = typeof req.query.to === 'string' ? req.query.to : undefined;
  const pageRaw = typeof req.query.page === 'string' ? Number(req.query.page) : 1;
  const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 10;
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : 10;

  monitorService.getAuditDigestVerificationPage({
    deploymentId,
    result,
    taskId,
    operator,
    from,
    to,
    page,
    limit,
    visibleDeploymentIds: visibleIds,
  }).then((payload) => {
    res.json({
      success: true,
      data: payload,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch audit digest verifications',
    } as ApiResponse);
  });
});

router.get('/audit-digest-verifications/export', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  const visibleIds = await visibleDeploymentIds(req);
  const deploymentId = typeof req.query.deploymentId === 'string' ? req.query.deploymentId : undefined;
  const result =
    req.query.result === 'passed' ||
    req.query.result === 'failed' ||
    req.query.result === 'error' ||
    req.query.result === 'missing_digest'
      ? req.query.result
      : req.query.result === 'all'
      ? 'all'
      : undefined;
  const taskId = typeof req.query.taskId === 'string' ? req.query.taskId : undefined;
  const operator = typeof req.query.operator === 'string' ? req.query.operator : undefined;
  const from = typeof req.query.from === 'string' ? req.query.from : undefined;
  const to = typeof req.query.to === 'string' ? req.query.to : undefined;

  monitorService.exportAuditDigestVerificationCsv({
    deploymentId,
    result,
    taskId,
    operator,
    from,
    to,
    visibleDeploymentIds: visibleIds,
  }).then((content) => {
    if (!req.user?.id) {
      throw new Error('User not authenticated');
    }
    store.addActivityLog({
      userId: req.user.id,
      userName: req.user.name || '未知用户',
      action: '导出摘要校验审计',
      resource: '部署',
      resourceId: deploymentId || 'all',
      details: '导出审计摘要校验记录清单',
      type: 'info',
    });
    const filename = `audit-digest-verifications-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.status(200).send(content);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to export audit digest verifications',
    } as ApiResponse);
  });
});

router.get('/audit-digest-alerts', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  const visibleIds = await visibleDeploymentIds(req);
  const status =
    req.query.status === 'open' || req.query.status === 'handled'
      ? req.query.status
      : req.query.status === 'all'
      ? 'all'
      : undefined;
  const deploymentId = typeof req.query.deploymentId === 'string' ? req.query.deploymentId : undefined;
  const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 20;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : 20;

  monitorService.getAuditDigestGovernanceAlerts({
    status,
    deploymentId,
    limit,
    visibleDeploymentIds: visibleIds,
  }).then((payload) => {
    res.json({
      success: true,
      data: payload,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch audit digest governance alerts',
    } as ApiResponse);
  });
});

router.post('/audit-digest-alerts/:id/handle', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  if (!req.user?.id) {
    return res.status(401).json({
      success: false,
      error: 'Authentication required',
    } as ApiResponse);
  }
  const actor = req.user;
  monitorService.markAuditDigestGovernanceAlertHandled(req.params.id, {
    id: actor.id,
    name: actor.name || '未知用户',
  }).then(async (alert) => {
    if (!alert) {
      return res.status(404).json({
        success: false,
        error: 'Alert not found',
      } as ApiResponse);
    }
    const deployment = await k8sService.getDeploymentById(alert.deploymentId);
    if (!deployment || !canWriteDeployment(req.user, deployment)) {
      return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
    }
    store.addActivityLog({
      userId: actor.id,
      userName: actor.name || '未知用户',
      action: '确认摘要连败告警',
      resource: '部署',
      resourceId: alert.deploymentId,
      details: `告警 ${alert.id} 已确认处理`,
      type: 'info',
    });
    return res.status(200).json({
      success: true,
      data: alert,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to handle audit digest governance alert',
    } as ApiResponse);
  });
});

router.post('/audit-digest-alerts/:id/reopen', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  if (!req.user?.id) {
    return res.status(401).json({
      success: false,
      error: 'Authentication required',
    } as ApiResponse);
  }
  const actor = req.user;
  monitorService.reopenAuditDigestGovernanceAlert(req.params.id).then(async (alert) => {
    if (!alert) {
      return res.status(404).json({
        success: false,
        error: 'Alert not found',
      } as ApiResponse);
    }
    const deployment = await k8sService.getDeploymentById(alert.deploymentId);
    if (!deployment || !canWriteDeployment(req.user, deployment)) {
      return res.status(403).json({ success: false, error: 'Project access denied' } as ApiResponse);
    }
    store.addActivityLog({
      userId: actor.id,
      userName: actor.name || '未知用户',
      action: '重新打开摘要连败告警',
      resource: '部署',
      resourceId: alert.deploymentId,
      details: `告警 ${alert.id} 已重新打开`,
      type: 'warning',
    });
    return res.status(200).json({
      success: true,
      data: alert,
    } as ApiResponse);
  }).catch(() => {
    res.status(500).json({
      success: false,
      error: 'Failed to reopen audit digest governance alert',
    } as ApiResponse);
  });
});

// Mark notification as read
router.post('/notifications/:id/read', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  try {
    const notification = store.getNotifications().find((item) => item.id === req.params.id);
    if (!notification || !canReadNotification(req, notification)) {
      return res.status(403).json({ success: false, error: 'Notification access denied' } as ApiResponse);
    }
    const success = store.markNotificationAsRead(req.params.id);
    if (!success) {
      return res.status(404).json({
        success: false,
        error: 'Notification not found',
      } as ApiResponse);
    }
    res.json({
      success: true,
      message: 'Notification marked as read',
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to mark notification as read',
    } as ApiResponse);
  }
});

// Clear all notifications
router.post('/notifications/clear', requireRole('admin'), (req: AuthRequest, res: Response) => {
  try {
    store.clearNotifications();
    res.json({
      success: true,
      message: 'All notifications cleared',
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to clear notifications',
    } as ApiResponse);
  }
});

export default router;
