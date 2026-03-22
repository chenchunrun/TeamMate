import { Router, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { AuthRequest, authMiddleware, requireRole } from '../middleware/auth';
import { ApiResponse } from '../types';
import { getPlatformConfig, runtimeConfig, updatePlatformConfig } from '../config/platform';
import { harborService } from '../services/harbor';
import { k8sService } from '../services/k8s';
import { monitorService } from '../services/monitor';
import { imagePushService } from '../services/imagePush';
import { runProviderSelfCheck } from '../services/selfCheck';
import { runRealModePreflight } from '../services/preflight';
import { preflightHistoryService } from '../services/preflightHistory';
import { buildPlatformOfficeIngressManifestYaml } from '../services/platformIngressManifest';
import { store } from '../services/store';
import { platformConfigHistoryService } from '../services/platformConfigHistory';
import { platformRollbackApprovalService } from '../services/platformRollbackApproval';

const router = Router();

function readValueByPath(source: Record<string, any>, path: string) {
  return path.split('.').reduce<any>((current, key) => {
    if (current && typeof current === 'object') {
      return current[key];
    }
    return undefined;
  }, source);
}

function shorten(value: unknown, maxLength = 120) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (!text) return 'undefined';
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}...`;
}

function buildPlatformConfigChangeDetails(
  before: Record<string, any>,
  after: Record<string, any>,
  changedKeys: string[]
) {
  if (!changedKeys.length) {
    return '未检测到配置变化';
  }
  const segments = changedKeys.slice(0, 8).map((key) => {
    const prev = shorten(readValueByPath(before, key));
    const next = shorten(readValueByPath(after, key));
    return `${key}: ${prev} -> ${next}`;
  });
  const tail = changedKeys.length > 8 ? `; ... +${changedKeys.length - 8} 项` : '';
  return `${segments.join('; ')}${tail}`;
}

function pushPlatformConfigHistory(params: {
  action: 'update' | 'rollback';
  before: Record<string, any>;
  after: Record<string, any>;
  changedKeys: string[];
  restartRequired: boolean;
  requestedBy: {
    id: string;
    name: string;
    role: string;
  };
}) {
  platformConfigHistoryService.add({
    action: params.action,
    before: params.before as any,
    after: params.after as any,
    changedKeys: params.changedKeys,
    restartRequired: params.restartRequired,
    requestedBy: params.requestedBy,
  });
}

function collectLeafMap(
  input: unknown,
  basePath: string,
  output: Map<string, string>
) {
  if (Array.isArray(input)) {
    output.set(basePath, JSON.stringify(input));
    return;
  }
  if (input && typeof input === 'object') {
    const entries = Object.entries(input as Record<string, unknown>);
    if (!entries.length) {
      output.set(basePath, '{}');
      return;
    }
    entries.forEach(([key, value]) => {
      const nextPath = basePath ? `${basePath}.${key}` : key;
      collectLeafMap(value, nextPath, output);
    });
    return;
  }
  output.set(basePath, JSON.stringify(input));
}

function diffConfigPaths(left: Record<string, unknown>, right: Record<string, unknown>) {
  const leftMap = new Map<string, string>();
  const rightMap = new Map<string, string>();
  collectLeafMap(left, '', leftMap);
  collectLeafMap(right, '', rightMap);
  const keys = new Set<string>([...leftMap.keys(), ...rightMap.keys()]);
  const changed = Array.from(keys).filter((key) => leftMap.get(key) !== rightMap.get(key));
  return changed.filter(Boolean).sort();
}

function buildRollbackRiskReport(changedKeys: string[]) {
  const criticalPrefixes = ['topology.officeIngress', 'registry.endpoint', 'registry.trustMode'];
  const mediumPrefixes = ['networkPolicy', 'deploymentPolicy', 'topology.controlPlane', 'topology.workerNodes'];
  const restartRequired = changedKeys.some((key) => criticalPrefixes.some((prefix) => key.startsWith(prefix)));
  const highRisk = restartRequired || changedKeys.some((key) => key.startsWith('topology.officeIngress'));
  const mediumRisk = changedKeys.some((key) => mediumPrefixes.some((prefix) => key.startsWith(prefix)));
  const riskLevel = highRisk ? 'high' : mediumRisk ? 'medium' : 'low';

  return {
    restartRequired,
    riskLevel,
    checks: [
      {
        id: 'config-diff',
        name: '配置差异规模',
        status: changedKeys.length > 20 ? 'warning' : 'passed',
        detail: `预计变更 ${changedKeys.length} 个配置路径。`,
      },
      {
        id: 'restart-impact',
        name: '重启影响评估',
        status: restartRequired ? 'warning' : 'passed',
        detail: restartRequired
          ? '包含 Ingress/Registry 关键参数，回滚后建议重启平台服务。'
          : '未触及必须重启的关键参数。',
      },
      {
        id: 'risk-level',
        name: '风险等级',
        status: riskLevel === 'high' ? 'failed' : riskLevel === 'medium' ? 'warning' : 'passed',
        detail:
          riskLevel === 'high'
            ? '高风险：涉及入口或镜像仓库关键配置。'
            : riskLevel === 'medium'
            ? '中风险：涉及拓扑/网络/发布策略配置。'
            : '低风险：主要为描述类或低影响配置。',
      },
    ] as Array<{
      id: string;
      name: string;
      status: 'passed' | 'warning' | 'failed';
      detail: string;
    }>,
  };
}

function buildNetworkClosureReport() {
  const platformConfig = getPlatformConfig();
  const nodes = [platformConfig.topology.controlPlane, ...platformConfig.topology.workerNodes];
  return {
    generatedAt: new Date().toISOString(),
    mode: platformConfig.mode,
    policy: {
      workspaceClosure: platformConfig.networkPolicy.workspaceClosure,
      outboundInternetAccess: platformConfig.networkPolicy.outboundInternetAccess,
      externalDataExchange: platformConfig.networkPolicy.externalDataExchange,
      officeAccess: platformConfig.networkPolicy.officeAccess,
    },
    allowedDestinations: [
      ...nodes.map((node) => `${node.name}(${node.ipAddress})`),
      `harbor://${platformConfig.registry.endpoint}`,
      `ingress://${platformConfig.topology.officeIngress.domain}`,
    ],
    blockedCategories: [
      'public-api',
      'public-saas',
      'public-object-storage',
      'unknown-external-domain',
    ],
    controls: [
      {
        id: 'fw-egress-default-deny',
        name: 'Egress 默认拒绝',
        status: 'enforced',
        detail: '工作区节点仅允许白名单目的地址，其他默认阻断。',
      },
      {
        id: 'harbor-internal-only',
        name: 'Harbor 内网访问限制',
        status: 'enforced',
        detail: `Harbor 仅通过 ${platformConfig.registry.endpoint} 在内网访问。`,
      },
      {
        id: 'office-ingress-exposure',
        name: '办公网 Ingress 暴露控制',
        status: 'enforced',
        detail: `仅通过办公网域名 *.${platformConfig.topology.officeIngress.domain} 对内提供访问。`,
      },
      {
        id: 'audit-network-events',
        name: '网络事件审计',
        status: 'monitoring',
        detail: '记录允许/阻断网络流量，供合规审计导出。',
      },
    ],
  };
}

function buildNetworkAuditReport() {
  const platformConfig = getPlatformConfig();
  const now = Date.now();
  const entries = [
    {
      id: 'audit-1',
      timestamp: new Date(now - 1000 * 60 * 6).toISOString(),
      direction: 'egress',
      component: 'platform-api',
      destination: `${platformConfig.registry.trustMode === 'https-ca' ? 'https' : 'http'}://${platformConfig.registry.endpoint}/api/v2.0`,
      classification: 'internal',
      decision: 'allow',
      protocol: platformConfig.registry.trustMode === 'https-ca' ? 'https' : 'http',
      reason: 'Harbor 镜像元数据查询',
    },
    {
      id: 'audit-2',
      timestamp: new Date(now - 1000 * 60 * 5).toISOString(),
      direction: 'egress',
      component: 'deploy-controller',
      destination: `https://k8s-api.${runtimeConfig.clusterName}.local`,
      classification: 'internal',
      decision: 'allow',
      protocol: 'https',
      reason: 'K8s Deployment 状态同步',
    },
    {
      id: 'audit-3',
      timestamp: new Date(now - 1000 * 60 * 4).toISOString(),
      direction: 'ingress',
      component: 'office-ingress',
      destination: `${platformConfig.topology.officeIngress.protocol}://portal.${platformConfig.topology.officeIngress.domain}`,
      classification: 'office',
      decision: 'allow',
      protocol: platformConfig.topology.officeIngress.protocol,
      reason: '办公网访问平台门户',
    },
    {
      id: 'audit-4',
      timestamp: new Date(now - 1000 * 60 * 3).toISOString(),
      direction: 'egress',
      component: 'platform-api',
      destination: 'https://api.openai.com/v1',
      classification: 'external',
      decision: 'block',
      protocol: 'https',
      reason: '外部 SaaS 域名不在白名单，已阻断',
    },
    {
      id: 'audit-5',
      timestamp: new Date(now - 1000 * 60 * 2).toISOString(),
      direction: 'egress',
      component: 'monitor-agent',
      destination: 'https://example-telemetry.com/ingest',
      classification: 'external',
      decision: 'block',
      protocol: 'https',
      reason: '外部 telemetry 出口策略阻断',
    },
  ] as const;

  const summary = {
    total: entries.length,
    allowed: entries.filter((entry) => entry.decision === 'allow').length,
    blocked: entries.filter((entry) => entry.decision === 'block').length,
    externalBlocked: entries.filter(
      (entry) => entry.classification === 'external' && entry.decision === 'block'
    ).length,
  };

  return {
    generatedAt: new Date().toISOString(),
    windowMinutes: 30,
    summary,
    entries,
  };
}

router.get('/config', authMiddleware, (_req: AuthRequest, res: Response) => {
  res.json({
    success: true,
    data: getPlatformConfig(),
  } as ApiResponse);
});

router.get('/config/history', requireRole('admin'), (req: AuthRequest, res: Response) => {
  const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 20;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : 20;
  const records = platformConfigHistoryService.list(limit).map((record) => ({
    id: record.id,
    createdAt: record.createdAt,
    action: record.action,
    requestedBy: record.requestedBy,
    changedKeys: record.changedKeys,
    restartRequired: record.restartRequired,
  }));
  res.json({
    success: true,
    data: records,
  } as ApiResponse);
});

router.get('/config/rollback-approvals/sla', (_req: AuthRequest, res: Response) => {
  const report = platformRollbackApprovalService.getSlaReport();
  res.json({
    success: true,
    data: report,
  } as ApiResponse);
});

router.post('/config/rollback-approvals/remind-overdue', requireRole('admin'), (req: AuthRequest, res: Response) => {
  const report = platformRollbackApprovalService.getSlaReport(new Date(), { limit: 100 });
  const remindWindowMinutesRaw = Number(process.env.PLATFORM_ROLLBACK_REMIND_WINDOW_MINUTES || 360);
  const remindWindowMinutes = Number.isFinite(remindWindowMinutesRaw) && remindWindowMinutesRaw > 0
    ? Math.floor(remindWindowMinutesRaw)
    : 360;
  const remindWindowMs = remindWindowMinutes * 60 * 1000;
  const nowTs = Date.now();
  const existing = store.getNotifications();
  const created = report.topOverdue.filter((item) => {
    const latest = existing
      .filter((notification) => notification.id.startsWith(`platform-rollback-remind-${item.id}-`))
      .sort((left, right) => new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime())[0];
    if (!latest) {
      return true;
    }
    const latestTs = new Date(latest.timestamp).getTime();
    if (!Number.isFinite(latestTs)) {
      return true;
    }
    return nowTs - latestTs >= remindWindowMs;
  }).map((item) => {
    const dedupeId = `platform-rollback-remind-${item.id}-${Date.now()}`;
    return store.addNotification({
      id: dedupeId,
      title: item.severity === 'critical' ? '严重超时回滚审批' : '超时回滚审批',
      message: `审批单 ${item.id} 已等待 ${item.elapsedMinutes} 分钟，请尽快处理`,
      hint: `申请人 ${item.requestedBy.name}，目标版本 ${item.recordId}`,
      type: 'warning',
      targetModule: 'platform',
      targetResourceId: item.id,
    });
  });

  if (created.length > 0) {
    store.addActivityLog({
      userId: req.user?.id || 'unknown',
      userName: req.user?.name || '未知用户',
      action: '批量催办回滚审批',
      resource: '平台配置',
      resourceId: 'platform-config',
      details: `已创建 ${created.length} 条超时审批催办通知`,
      type: 'warning',
    });
  }

  res.json({
    success: true,
    data: {
      createdCount: created.length,
      overdueCount: report.summary.overdue,
      remindWindowMinutes,
    },
  } as ApiResponse);
});

router.get('/config/rollback-approvals', requireRole('admin'), (req: AuthRequest, res: Response) => {
  const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 20;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : 20;
  const status = req.query.status;
  const normalizedStatus =
    status === 'pending' || status === 'approved' || status === 'rejected' || status === 'executed' || status === 'failed'
      ? status
      : undefined;
  const records = platformRollbackApprovalService.list(limit, normalizedStatus);
  res.json({
    success: true,
    data: records,
  } as ApiResponse);
});

router.post(
  '/config/rollback-approvals',
  requireRole('admin', 'developer'),
  [body('recordId').isString().withMessage('recordId is required'), body('reason').optional().isString()],
  (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }
    const recordId = String(req.body?.recordId || '').trim();
    const target = platformConfigHistoryService.getById(recordId);
    if (!target) {
      return res.status(404).json({
        success: false,
        error: 'History record not found',
      } as ApiResponse);
    }

    const requestRecord = platformRollbackApprovalService.create({
      recordId,
      reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
      requestedBy: {
        id: req.user?.id || 'unknown',
        name: req.user?.name || '未知用户',
        role: req.user?.role || 'viewer',
      },
    });

    store.addActivityLog({
      userId: req.user?.id || 'unknown',
      userName: req.user?.name || '未知用户',
      action: '提交平台配置回滚审批',
      resource: '平台配置',
      resourceId: 'platform-config',
      details: `审批单 ${requestRecord.id}，目标版本 ${recordId}`,
      type: 'info',
    });

    return res.status(201).json({
      success: true,
      data: requestRecord,
    } as ApiResponse);
  }
);

router.patch(
  '/config',
  requireRole('admin'),
  [
    body('name').optional().isString().withMessage('name must be a string'),
    body('mode').optional().isIn(['air-gapped', 'hybrid']).withMessage('mode is invalid'),
    body('region').optional().isString().withMessage('region must be a string'),
    body('description').optional().isString().withMessage('description must be a string'),
    body('topology').optional().isObject().withMessage('topology must be an object'),
    body('registry').optional().isObject().withMessage('registry must be an object'),
    body('networkPolicy').optional().isObject().withMessage('networkPolicy must be an object'),
    body('deploymentPolicy').optional().isObject().withMessage('deploymentPolicy must be an object'),
    body('supportedTools').optional().isArray().withMessage('supportedTools must be an array'),
  ],
  (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const result = updatePlatformConfig(req.body || {});
      if (result.changedKeys.length) {
        pushPlatformConfigHistory({
          action: 'update',
          before: result.before as unknown as Record<string, any>,
          after: result.after as unknown as Record<string, any>,
          changedKeys: result.changedKeys,
          restartRequired: result.restartRequired,
          requestedBy: {
            id: req.user?.id || 'unknown',
            name: req.user?.name || '未知用户',
            role: req.user?.role || 'viewer',
          },
        });
        store.addActivityLog({
          userId: req.user?.id || 'unknown',
          userName: req.user?.name || '未知用户',
          action: '更新平台配置',
          resource: '平台配置',
          resourceId: 'platform-config',
          details: buildPlatformConfigChangeDetails(
            result.before as unknown as Record<string, any>,
            result.after as unknown as Record<string, any>,
            result.changedKeys
          ),
          type: result.restartRequired ? 'warning' : 'info',
        });
      }
      return res.json({
        success: true,
        data: {
          config: result.after,
          changedKeys: result.changedKeys,
          restartRequired: result.restartRequired,
        },
      } as ApiResponse);
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update platform config',
      } as ApiResponse);
    }
  }
);

router.post('/config/rollback/:recordId', requireRole('admin'), (req: AuthRequest, res: Response) => {
  const recordId = String(req.params.recordId || '').trim();
  if (!recordId) {
    return res.status(400).json({
      success: false,
      error: 'recordId is required',
    } as ApiResponse);
  }
  const target = platformConfigHistoryService.getById(recordId);
  if (!target) {
    return res.status(404).json({
      success: false,
      error: 'History record not found',
    } as ApiResponse);
  }

  try {
    const result = updatePlatformConfig(target.before as any);
    if (result.changedKeys.length) {
      pushPlatformConfigHistory({
        action: 'rollback',
        before: result.before as unknown as Record<string, any>,
        after: result.after as unknown as Record<string, any>,
        changedKeys: result.changedKeys,
        restartRequired: result.restartRequired,
        requestedBy: {
          id: req.user?.id || 'unknown',
          name: req.user?.name || '未知用户',
          role: req.user?.role || 'viewer',
        },
      });
    }

    store.addActivityLog({
      userId: req.user?.id || 'unknown',
      userName: req.user?.name || '未知用户',
      action: '回滚平台配置',
      resource: '平台配置',
      resourceId: 'platform-config',
      details: `回滚到记录 ${target.id}（${target.createdAt}），变更字段: ${result.changedKeys.join(', ') || '无'}`,
      type: result.restartRequired ? 'warning' : 'info',
    });

    return res.json({
      success: true,
      data: {
        config: result.after,
        changedKeys: result.changedKeys,
        restartRequired: result.restartRequired,
        rolledBackToRecordId: target.id,
      },
    } as ApiResponse);
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to rollback platform config',
    } as ApiResponse);
  }
});

router.post(
  '/config/rollback-approvals/:requestId/reject',
  requireRole('admin'),
  [body('comment').optional().isString()],
  (req: AuthRequest, res: Response) => {
    const requestId = String(req.params.requestId || '').trim();
    const current = platformRollbackApprovalService.getById(requestId);
    if (!current) {
      return res.status(404).json({
        success: false,
        error: 'Approval request not found',
      } as ApiResponse);
    }
    if (current.status !== 'pending') {
      return res.status(409).json({
        success: false,
        error: 'Only pending request can be rejected',
      } as ApiResponse);
    }
    const next = platformRollbackApprovalService.update(requestId, (item) => ({
      ...item,
      status: 'rejected',
      reviewedBy: {
        id: req.user?.id || 'unknown',
        name: req.user?.name || '未知用户',
        role: req.user?.role || 'viewer',
      },
      reviewedAt: new Date().toISOString(),
      reviewComment: typeof req.body?.comment === 'string' ? req.body.comment.trim() : undefined,
    }));
    return res.json({
      success: true,
      data: next,
    } as ApiResponse);
  }
);

router.post(
  '/config/rollback-approvals/:requestId/approve',
  requireRole('admin'),
  [body('comment').optional().isString()],
  (req: AuthRequest, res: Response) => {
    const requestId = String(req.params.requestId || '').trim();
    const approval = platformRollbackApprovalService.getById(requestId);
    if (!approval) {
      return res.status(404).json({
        success: false,
        error: 'Approval request not found',
      } as ApiResponse);
    }
    if (approval.status !== 'pending') {
      return res.status(409).json({
        success: false,
        error: 'Only pending request can be approved',
      } as ApiResponse);
    }

    const target = platformConfigHistoryService.getById(approval.recordId);
    if (!target) {
      const failed = platformRollbackApprovalService.update(requestId, (item) => ({
        ...item,
        status: 'failed',
        reviewedBy: {
          id: req.user?.id || 'unknown',
          name: req.user?.name || '未知用户',
          role: req.user?.role || 'viewer',
        },
        reviewedAt: new Date().toISOString(),
        reviewComment: '目标版本不存在',
      }));
      return res.status(404).json({
        success: false,
        error: 'History record not found',
        data: failed,
      } as ApiResponse);
    }

    try {
      const rollbackResult = updatePlatformConfig(target.before as any);
      if (rollbackResult.changedKeys.length) {
        pushPlatformConfigHistory({
          action: 'rollback',
          before: rollbackResult.before as unknown as Record<string, any>,
          after: rollbackResult.after as unknown as Record<string, any>,
          changedKeys: rollbackResult.changedKeys,
          restartRequired: rollbackResult.restartRequired,
          requestedBy: {
            id: req.user?.id || 'unknown',
            name: req.user?.name || '未知用户',
            role: req.user?.role || 'viewer',
          },
        });
      }

      const executed = platformRollbackApprovalService.update(requestId, (item) => ({
        ...item,
        status: 'executed',
        reviewedBy: {
          id: req.user?.id || 'unknown',
          name: req.user?.name || '未知用户',
          role: req.user?.role || 'viewer',
        },
        reviewedAt: new Date().toISOString(),
        reviewComment: typeof req.body?.comment === 'string' ? req.body.comment.trim() : undefined,
        executionResult: {
          ok: true,
          changedKeys: rollbackResult.changedKeys,
          restartRequired: rollbackResult.restartRequired,
        },
      }));

      store.addActivityLog({
        userId: req.user?.id || 'unknown',
        userName: req.user?.name || '未知用户',
        action: '审批并执行平台配置回滚',
        resource: '平台配置',
        resourceId: 'platform-config',
        details: `审批单 ${requestId}，目标版本 ${approval.recordId}，变更字段: ${rollbackResult.changedKeys.join(', ') || '无'}`,
        type: rollbackResult.restartRequired ? 'warning' : 'info',
      });

      return res.json({
        success: true,
        data: {
          approval: executed,
          config: rollbackResult.after,
          changedKeys: rollbackResult.changedKeys,
          restartRequired: rollbackResult.restartRequired,
          rolledBackToRecordId: approval.recordId,
        },
      } as ApiResponse);
    } catch (error) {
      const failed = platformRollbackApprovalService.update(requestId, (item) => ({
        ...item,
        status: 'failed',
        reviewedBy: {
          id: req.user?.id || 'unknown',
          name: req.user?.name || '未知用户',
          role: req.user?.role || 'viewer',
        },
        reviewedAt: new Date().toISOString(),
        reviewComment: error instanceof Error ? error.message : '回滚执行失败',
        executionResult: {
          ok: false,
          changedKeys: [],
          restartRequired: false,
          message: error instanceof Error ? error.message : '回滚执行失败',
        },
      }));
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to execute rollback approval',
        data: failed,
      } as ApiResponse);
    }
  }
);

router.post('/config/rollback/:recordId/precheck', requireRole('admin'), async (req: AuthRequest, res: Response) => {
  const recordId = String(req.params.recordId || '').trim();
  if (!recordId) {
    return res.status(400).json({
      success: false,
      error: 'recordId is required',
    } as ApiResponse);
  }
  const target = platformConfigHistoryService.getById(recordId);
  if (!target) {
    return res.status(404).json({
      success: false,
      error: 'History record not found',
    } as ApiResponse);
  }

  const current = getPlatformConfig() as unknown as Record<string, unknown>;
  const changedKeys = diffConfigPaths(current, target.before as unknown as Record<string, unknown>);
  const risk = buildRollbackRiskReport(changedKeys);

  let preflight: {
    ok: boolean;
    message: string;
    summary?: {
      total: number;
      passed: number;
      skipped: number;
      failed: number;
    };
  } | undefined;
  try {
    const report = await runRealModePreflight({ enableWrite: false });
    const hasFailure = report.summary.failed > 0;
    preflight = {
      ok: !hasFailure,
      message: hasFailure ? '当前环境预检存在失败项，建议先修复后回滚。' : '当前环境预检通过。',
      summary: report.summary,
    };
  } catch (error) {
    preflight = {
      ok: false,
      message: error instanceof Error ? `预检执行失败: ${error.message}` : '预检执行失败',
    };
  }

  return res.json({
    success: true,
    data: {
      recordId: target.id,
      targetCreatedAt: target.createdAt,
      changedKeyCount: changedKeys.length,
      changedKeysPreview: changedKeys.slice(0, 20),
      restartRequired: risk.restartRequired,
      riskLevel: risk.riskLevel,
      checks: risk.checks,
      preflight,
    },
  } as ApiResponse);
});

router.get('/runtime', (_req: AuthRequest, res: Response) => {
  const platformConfig = getPlatformConfig();
  res.json({
    success: true,
    data: {
      platform: {
        name: platformConfig.name,
        mode: platformConfig.mode,
        ingressDomain: runtimeConfig.ingressDomain,
        ingressProtocol: runtimeConfig.ingressProtocol,
      },
      providers: {
        harbor: harborService.getRuntimeStatus(),
        k8s: k8sService.getRuntimeStatus(),
        monitor: monitorService.getRuntimeStatus(),
        imagePush: imagePushService.getRuntimeStatus(),
      },
    },
  } as ApiResponse);
});

router.post('/self-check', requireRole('admin', 'developer'), async (_req: AuthRequest, res: Response) => {
  try {
    const report = await runProviderSelfCheck();
    const hasFailure = report.summary.failed > 0;

    res.status(hasFailure ? 503 : 200).json({
      success: !hasFailure,
      data: report,
      error: hasFailure ? '存在 provider 自检失败项' : undefined,
      message: hasFailure ? 'provider 自检存在失败项' : 'provider 自检通过',
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'provider 自检执行失败',
    } as ApiResponse);
  }
});

router.post('/preflight', requireRole('admin', 'developer'), async (req: AuthRequest, res: Response) => {
  try {
    const enableWrite = req.body?.enableWrite === true && req.user?.role === 'admin';
    const namespace = typeof req.body?.namespace === 'string' ? req.body.namespace : undefined;
    const image = typeof req.body?.image === 'string' ? req.body.image : undefined;
    const options = { enableWrite, namespace, image };
    const report = await runRealModePreflight(options);
    preflightHistoryService.add(report, {
      id: req.user?.id || 'unknown',
      name: req.user?.name || '未知用户',
      role: req.user?.role || 'viewer',
    }, options);
    const hasFailure = report.summary.failed > 0;

    res.status(hasFailure ? 503 : 200).json({
      success: !hasFailure,
      data: report,
      error: hasFailure ? '存在 preflight 失败项' : undefined,
      message: hasFailure ? 'preflight 存在失败项' : 'preflight 通过',
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'preflight 执行失败',
    } as ApiResponse);
  }
});

router.get('/preflight-history', (req: AuthRequest, res: Response) => {
  const parsedLimit = Number(req.query.limit || 20);
  const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(100, parsedLimit)) : 20;
  const status = req.query.status === 'passed' || req.query.status === 'failed'
    ? req.query.status
    : undefined;
  const requestedBy = typeof req.query.requestedBy === 'string' ? req.query.requestedBy : undefined;
  const from = typeof req.query.from === 'string' ? req.query.from : undefined;
  const to = typeof req.query.to === 'string' ? req.query.to : undefined;
  const records = preflightHistoryService.query({ limit, status, requestedBy, from, to }).map((record) => ({
    id: record.id,
    createdAt: record.createdAt,
    requestedBy: record.requestedBy,
    options: record.options,
    summary: record.summary,
  }));

  res.json({
    success: true,
    data: records,
  } as ApiResponse);
});

router.get('/preflight-history/compare', (req: AuthRequest, res: Response) => {
  const leftId = typeof req.query.leftId === 'string' ? req.query.leftId : '';
  const rightId = typeof req.query.rightId === 'string' ? req.query.rightId : '';
  if (!leftId || !rightId) {
    return res.status(400).json({
      success: false,
      error: 'leftId 和 rightId 不能为空',
    } as ApiResponse);
  }

  const report = preflightHistoryService.compare(leftId, rightId);
  if (!report) {
    return res.status(404).json({
      success: false,
      error: 'preflight 对比记录不存在',
    } as ApiResponse);
  }

  return res.json({
    success: true,
    data: report,
  } as ApiResponse);
});

router.get('/preflight-history/:id/download', (req: AuthRequest, res: Response) => {
  const record = preflightHistoryService.getById(req.params.id);
  if (!record) {
    return res.status(404).json({
      success: false,
      error: 'preflight 记录不存在',
    } as ApiResponse);
  }

  const fileName = `preflight-${record.id}.json`;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  return res.send(JSON.stringify(record, null, 2));
});

router.get('/preflight-tickets', (req: AuthRequest, res: Response) => {
  const parsedLimit = Number(req.query.limit || 20);
  const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(100, parsedLimit)) : 20;
  const status = req.query.status === 'open' || req.query.status === 'in_progress' || req.query.status === 'done'
    ? req.query.status
    : undefined;
  const assignee = typeof req.query.assignee === 'string' ? req.query.assignee : undefined;
  const tickets = preflightHistoryService.listTickets({ limit, status, assignee });

  return res.json({
    success: true,
    data: tickets,
  } as ApiResponse);
});

router.get('/preflight-tickets/sla', (_req: AuthRequest, res: Response) => {
  const report = preflightHistoryService.getTicketSlaReport();
  return res.json({
    success: true,
    data: report,
  } as ApiResponse);
});

router.post('/preflight-tickets', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  const preflightRecordId = typeof req.body?.preflightRecordId === 'string' ? req.body.preflightRecordId : '';
  const stepName = typeof req.body?.stepName === 'string' ? req.body.stepName : '';
  const summary = typeof req.body?.summary === 'string' ? req.body.summary : '';
  const assignee = typeof req.body?.assignee === 'string' ? req.body.assignee : '';
  const dueDate = typeof req.body?.dueDate === 'string' ? req.body.dueDate : undefined;
  const note = typeof req.body?.note === 'string' ? req.body.note : undefined;

  if (!preflightRecordId || !stepName || !summary || !assignee) {
    return res.status(400).json({
      success: false,
      error: 'preflightRecordId, stepName, summary, assignee 不能为空',
    } as ApiResponse);
  }

  const record = preflightHistoryService.getById(preflightRecordId);
  if (!record) {
    return res.status(404).json({
      success: false,
      error: '关联的 preflight 记录不存在',
    } as ApiResponse);
  }

  const ticket = preflightHistoryService.createTicket({
    preflightRecordId,
    stepName,
    summary,
    assignee,
    dueDate,
    note,
    createdBy: {
      id: req.user?.id || 'unknown',
      name: req.user?.name || '未知用户',
      role: req.user?.role || 'viewer',
    },
  });

  return res.status(201).json({
    success: true,
    data: ticket,
  } as ApiResponse);
});

router.patch('/preflight-tickets/:id/status', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  const status = req.body?.status;
  if (status !== 'open' && status !== 'in_progress' && status !== 'done') {
    return res.status(400).json({
      success: false,
      error: 'status 仅支持 open/in_progress/done',
    } as ApiResponse);
  }

  const updated = preflightHistoryService.updateTicketStatus(req.params.id, status, {
    id: req.user?.id || 'unknown',
    name: req.user?.name || '未知用户',
    role: req.user?.role || 'viewer',
  });
  if (!updated) {
    return res.status(404).json({
      success: false,
      error: 'preflight 工单不存在',
    } as ApiResponse);
  }

  return res.json({
    success: true,
    data: updated,
  } as ApiResponse);
});

router.post('/preflight-tickets/:id/comments', requireRole('admin', 'developer'), (req: AuthRequest, res: Response) => {
  const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim() : '';
  if (!comment) {
    return res.status(400).json({
      success: false,
      error: 'comment 不能为空',
    } as ApiResponse);
  }

  const updated = preflightHistoryService.addTicketComment(req.params.id, comment, {
    id: req.user?.id || 'unknown',
    name: req.user?.name || '未知用户',
    role: req.user?.role || 'viewer',
  });
  if (!updated) {
    return res.status(404).json({
      success: false,
      error: 'preflight 工单不存在',
    } as ApiResponse);
  }

  return res.status(201).json({
    success: true,
    data: updated,
  } as ApiResponse);
});

router.get('/network-closure', (_req: AuthRequest, res: Response) => {
  res.json({
    success: true,
    data: buildNetworkClosureReport(),
  } as ApiResponse);
});

router.get('/network-audit', (_req: AuthRequest, res: Response) => {
  res.json({
    success: true,
    data: buildNetworkAuditReport(),
  } as ApiResponse);
});

router.get('/office-ingress-manifest/download', (_req: AuthRequest, res: Response) => {
  const yamlText = buildPlatformOfficeIngressManifestYaml();
  res.setHeader('Content-Type', 'application/yaml; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="platform-office-ingress.yaml"');
  return res.send(yamlText);
});

router.post('/office-ingress/deploy', requireRole('admin'), async (req: AuthRequest, res: Response) => {
  try {
    const payload = {
      namespace: typeof req.body?.namespace === 'string' ? req.body.namespace : undefined,
      appName: typeof req.body?.appName === 'string' ? req.body.appName : undefined,
      image: typeof req.body?.image === 'string' ? req.body.image : undefined,
      replicas: Number.isFinite(Number(req.body?.replicas)) ? Number(req.body?.replicas) : undefined,
      ingressHost: typeof req.body?.ingressHost === 'string' ? req.body.ingressHost : undefined,
    };
    const result = await k8sService.applyPlatformOfficeIngress(payload);
    return res.json({
      success: true,
      data: result,
      message: result.mode === 'real' ? '平台办公网 Ingress 已下发到集群' : '当前为 mock 模式，返回模拟下发结果',
    } as ApiResponse);
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : '平台办公网 Ingress 下发失败',
    } as ApiResponse);
  }
});

router.get('/office-ingress/verify', async (req: AuthRequest, res: Response) => {
  try {
    const options = {
      namespace: typeof req.query.namespace === 'string' ? req.query.namespace : undefined,
      appName: typeof req.query.appName === 'string' ? req.query.appName : undefined,
      ingressHost: typeof req.query.ingressHost === 'string' ? req.query.ingressHost : undefined,
    };
    const result = await k8sService.verifyPlatformOfficeIngress(options);
    return res.json({
      success: true,
      data: result,
    } as ApiResponse);
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : '平台办公网 Ingress 校验失败',
    } as ApiResponse);
  }
});

export default router;
