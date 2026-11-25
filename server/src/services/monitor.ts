import { k8sService } from './k8s';
import { store } from './store';
import { platformRollbackApprovalService } from './platformRollbackApproval';
import { toSafeCsv } from './csv';
import type {
  AppMetrics,
  AuditDigestGovernanceAlert,
  AuditDigestVerificationPage,
  AuditDigestVerificationRecord,
  DashboardStats,
  DataPoint,
  Deployment,
  DeploymentAnomalyAction,
  DeploymentAnomalyCheck,
  DeploymentAnomalyReport,
  Notification,
  OpsAuditPage,
  OpsAuditRecord,
  PodStatus,
  ReleaseRollbackAlert,
} from '../types';

type MonitorProviderMode = 'mock' | 'derived';

class MonitorService {
  private readonly mode: MonitorProviderMode;

  constructor() {
    this.mode = (process.env.MONITOR_PROVIDER || 'derived') as MonitorProviderMode;
  }

  getRuntimeStatus() {
    return {
      provider: this.mode,
      configured: true,
      missingConfig: [] as string[],
    };
  }

  async getDashboardStats(options: { visibleDeploymentIds?: Set<string> } = {}): Promise<DashboardStats> {
    if (this.mode === 'mock') {
      return store.getDashboardStats();
    }

    const [deployments, cluster] = await Promise.all([
      k8sService.listDeployments(),
      k8sService.getClusterInfo(),
    ]);

    const visibleDeployments = options.visibleDeploymentIds
      ? deployments.filter((deployment) => options.visibleDeploymentIds!.has(deployment.id))
      : deployments;
    const runningPods = visibleDeployments.reduce((sum, deployment) => sum + deployment.availableReplicas, 0);
    const pendingDeployments = visibleDeployments.filter((deployment) => deployment.status === 'pending').length;
    const failedDeployments = visibleDeployments.filter((deployment) => deployment.status === 'failed').length;
    const eventGroups = await Promise.all(
      visibleDeployments.map((deployment) => k8sService.getDeploymentEvents(deployment.id))
    );
    const warningEvents = eventGroups.reduce(
      (sum, events) => sum + events.filter((event) => event.type === 'Warning').length,
      0
    );
    const digestThresholdRaw = Number(process.env.AUDIT_DIGEST_CONSECUTIVE_FAILURE_THRESHOLD || '3');
    const digestThreshold = Number.isFinite(digestThresholdRaw) && digestThresholdRaw > 0 ? Math.floor(digestThresholdRaw) : 3;
    const now = Date.now();
    const dayAgo = now - 24 * 60 * 60 * 1000;
    const digestLogs = store
      .getActivityLogs(2000)
      .filter((log) => !options.visibleDeploymentIds || options.visibleDeploymentIds.has(log.resourceId))
      .filter((log) => log.action.includes('校验审计摘要'))
      .filter((log) => {
        const timestamp = new Date(log.timestamp).getTime();
        return Number.isFinite(timestamp) && timestamp >= dayAgo;
      })
      .sort((left, right) => new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime());
    const digestFailureResult = this.evaluateDigestConsecutiveFailures(digestLogs, digestThreshold);
    const unhealthyNodes = cluster.nodes.some((node) => node.status !== 'Ready');
    const hasCriticalAlerts = failedDeployments > 0;
    const hasWarningAlerts =
      pendingDeployments > 0 || warningEvents > 0 || unhealthyNodes || digestFailureResult.openAlerts > 0;

    return {
      totalImages: store.getImages().length,
      totalDeployments: visibleDeployments.length,
      runningPods,
      totalUsers: store.getUsers().length,
      alerts: {
        pendingDeployments,
        failedDeployments,
        warningEvents,
      },
      recentActivities: store.getActivityLogs(5).filter(
        (log) => !options.visibleDeploymentIds || options.visibleDeploymentIds.has(log.resourceId)
      ),
      systemHealth: {
        status: hasCriticalAlerts ? 'critical' : hasWarningAlerts ? 'warning' : 'healthy',
        message:
          hasCriticalAlerts
            ? '存在失败部署，请立即处理'
            : digestFailureResult.openAlerts > 0
            ? `审计摘要存在连续失败告警（阈值 ${digestThreshold} 次）`
            : unhealthyNodes
            ? '存在节点异常，请检查集群状态'
            : pendingDeployments > 0 || warningEvents > 0
            ? '存在待处理部署告警，请优先检查'
            : '所有系统运行正常',
      },
      governance: {
        digestVerificationTotal24h: digestLogs.length,
        digestVerificationFailed24h: digestFailureResult.failedTotal24h,
        digestConsecutiveFailureThreshold: digestThreshold,
        digestConsecutiveFailureAlerts: digestFailureResult.openAlerts,
        digestConsecutiveFailureOpenAlerts: digestFailureResult.openAlerts,
        digestConsecutiveFailureHandledAlerts: digestFailureResult.handledAlerts,
        maxDigestConsecutiveFailure: digestFailureResult.maxConsecutiveFailure,
      },
    };
  }

  async getAuditDigestGovernanceAlerts(options: {
    status?: 'all' | 'open' | 'handled';
    deploymentId?: string;
    limit?: number;
    visibleDeploymentIds?: Set<string>;
  } = {}): Promise<AuditDigestGovernanceAlert[]> {
    const digestThresholdRaw = Number(process.env.AUDIT_DIGEST_CONSECUTIVE_FAILURE_THRESHOLD || '3');
    const digestThreshold = Number.isFinite(digestThresholdRaw) && digestThresholdRaw > 0 ? Math.floor(digestThresholdRaw) : 3;
    const now = Date.now();
    const dayAgo = now - 24 * 60 * 60 * 1000;
    const deployments = await k8sService.listDeployments();
    const deploymentMap = new Map(deployments.map((item) => [item.id, item]));
    const logs = store
      .getActivityLogs(2000, {
        resource: '部署',
        resourceId: options.deploymentId || undefined,
      })
      .filter((log) => !options.visibleDeploymentIds || options.visibleDeploymentIds.has(log.resourceId))
      .filter((log) => log.action.includes('校验审计摘要'))
      .filter((log) => {
        const timestamp = new Date(log.timestamp).getTime();
        return Number.isFinite(timestamp) && timestamp >= dayAgo;
      })
      .sort((left, right) => new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime());

    const grouped = new Map<string, typeof logs>();
    logs.forEach((log) => {
      if (!grouped.has(log.resourceId)) {
        grouped.set(log.resourceId, []);
      }
      grouped.get(log.resourceId)?.push(log);
    });

    const isFailure = (detail: string) =>
      detail.includes('摘要不一致') || detail.includes('校验失败') || detail.includes('缺少摘要');
    const alerts: AuditDigestGovernanceAlert[] = [];

    grouped.forEach((items, deploymentId) => {
      let streak = 0;
      for (const item of items) {
        if (isFailure(item.details)) {
          streak += 1;
        } else {
          break;
        }
      }
      if (streak < digestThreshold || items.length === 0) {
        return;
      }
      const latestFailureAt = items[0].timestamp;
      const alertId = this.buildDigestAlertId(deploymentId);
      const fingerprint = this.buildDigestAlertFingerprint({
        latestFailureAt,
        currentConsecutiveFailures: streak,
        threshold: digestThreshold,
      });
      const state = store.getAuditDigestAlertState(alertId);
      const handled = Boolean(state && state.fingerprint === fingerprint);
      const deployment = deploymentMap.get(deploymentId);
      alerts.push({
        id: alertId,
        deploymentId,
        deploymentName: deployment?.name || `未知部署(${deploymentId.slice(0, 8)})`,
        namespace: deployment?.namespace || 'unknown',
        threshold: digestThreshold,
        currentConsecutiveFailures: streak,
        latestFailureAt,
        status: handled ? 'handled' : 'open',
        summary: `连续 ${streak} 次摘要校验失败，达到阈值 ${digestThreshold} 次`,
        handledAt: handled ? state?.handledAt : undefined,
        handledBy: handled ? state?.handledBy : undefined,
      });
    });

    const filtered = alerts
      .filter((item) => (options.status && options.status !== 'all' ? item.status === options.status : true))
      .sort((left, right) => new Date(right.latestFailureAt).getTime() - new Date(left.latestFailureAt).getTime());

    const limitRaw = options.limit ?? 20;
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 200) : 20;
    return filtered.slice(0, limit);
  }

  async markAuditDigestGovernanceAlertHandled(alertId: string, operator: { id: string; name: string }) {
    const alerts = await this.getAuditDigestGovernanceAlerts({ status: 'all', limit: 500 });
    const target = alerts.find((item) => item.id === alertId);
    if (!target) {
      return undefined;
    }
    const fingerprint = this.buildDigestAlertFingerprint({
      latestFailureAt: target.latestFailureAt,
      currentConsecutiveFailures: target.currentConsecutiveFailures,
      threshold: target.threshold,
    });
    const state = store.setAuditDigestAlertHandled({
      alertId,
      fingerprint,
      handledBy: operator,
    });
    return {
      ...target,
      status: 'handled' as const,
      handledAt: state.handledAt,
      handledBy: state.handledBy,
    };
  }

  async reopenAuditDigestGovernanceAlert(alertId: string) {
    const alerts = await this.getAuditDigestGovernanceAlerts({ status: 'all', limit: 500 });
    const target = alerts.find((item) => item.id === alertId);
    if (!target) {
      return undefined;
    }
    store.clearAuditDigestAlertHandled(alertId);
    return {
      ...target,
      status: 'open' as const,
      handledAt: undefined,
      handledBy: undefined,
    };
  }

  async getDeploymentMetrics(deploymentId: string): Promise<AppMetrics | undefined> {
    if (this.mode === 'mock') {
      return store.getAppMetrics(deploymentId);
    }

    const deployment = await k8sService.getDeploymentById(deploymentId);
    if (!deployment) {
      return undefined;
    }

    const [pods, podUsageMetrics] = await Promise.all([
      k8sService.listPods(deployment.namespace),
      k8sService.listPodUsageMetrics(deployment.namespace),
    ]);
    const relatedPods = pods.filter((pod) => pod.deployment === deployment.name || pod.name.startsWith(`${deployment.name}-`));
    const podUsageMap = new Map(podUsageMetrics.map((item) => [item.name, item]));
    const podStatuses = this.buildPodStatuses(relatedPods, deployment, podUsageMap);
    const replicaCount = Math.max(deployment.replicas, 1);

    return {
      deploymentId,
      timestamp: new Date().toISOString(),
      cpu: {
        usage: podStatuses.reduce((sum, pod) => sum + pod.cpu.current, 0),
        limit: podStatuses.reduce((sum, pod) => sum + pod.cpu.total, 0) || replicaCount * 2000,
        history: this.generateHistory(24, replicaCount * 420, replicaCount * 180),
      },
      memory: {
        usage: Number(podStatuses.reduce((sum, pod) => sum + pod.memory.current, 0).toFixed(2)),
        limit: podStatuses.reduce((sum, pod) => sum + pod.memory.total, 0) || replicaCount * 4,
        history: this.generateHistory(24, replicaCount * 1.1, replicaCount * 0.6),
      },
      network: {
        ingress: Number((replicaCount * 12 + relatedPods.length * 3).toFixed(1)),
        egress: Number((replicaCount * 8 + relatedPods.length * 2).toFixed(1)),
        history: this.generateHistory(24, replicaCount * 10, replicaCount * 6),
      },
      pods: podStatuses,
    };
  }

  async getNotifications(options: { visibleDeploymentIds?: Set<string> } = {}): Promise<Notification[]> {
    if (this.mode === 'mock') {
      return store.getNotifications();
    }

    const [deployments, storedNotifications] = await Promise.all([
      k8sService.listDeployments(),
      Promise.resolve(store.getNotifications()),
    ]);

    const visibleDeployments = options.visibleDeploymentIds
      ? deployments.filter((deployment) => options.visibleDeploymentIds!.has(deployment.id))
      : deployments;
    const eventGroups = await Promise.all(
      visibleDeployments.map(async (deployment) => ({
        deployment,
        events: await k8sService.getDeploymentEvents(deployment.id),
      }))
    );

    const derivedNotifications = eventGroups.flatMap(({ deployment, events }) =>
      events
        .filter((event) => event.type === 'Warning')
        .slice(0, 2)
        .map((event) => ({
          id: `event-${deployment.id}-${event.id}`,
          title: `部署告警: ${deployment.name}`,
          message: `${event.reason}: ${event.message}`,
          hint: event.hint,
          type: 'warning' as const,
          timestamp: event.lastTimestamp,
          read: false,
          targetModule: 'deployments',
          targetResourceId: deployment.id,
          projectId: deployment.projectId,
        }))
    );

    const pendingOrFailedNotifications = visibleDeployments
      .filter((deployment) => deployment.status === 'pending' || deployment.status === 'failed')
      .map((deployment) => ({
        id: `deployment-status-${deployment.id}`,
        title: deployment.status === 'failed' ? '部署失败' : '部署待处理',
        message:
          deployment.status === 'failed'
            ? `${deployment.name} 当前处于失败状态，请检查事件和日志。`
            : `${deployment.name} 正在等待资源或镜像拉取。`,
        hint:
          deployment.status === 'failed'
            ? '建议优先查看最近 Warning 事件、容器启动日志和健康检查配置。'
            : '建议检查镜像拉取、调度资源和 Deployment 最近事件。',
        type: deployment.status === 'failed' ? ('error' as const) : ('info' as const),
        timestamp: deployment.updatedAt,
        read: false,
        targetModule: 'deployments',
        targetResourceId: deployment.id,
        projectId: deployment.projectId,
      }));

    const rollbackApprovalSlaMinutesRaw = Number(process.env.PLATFORM_ROLLBACK_APPROVAL_SLA_MINUTES || '30');
    const rollbackApprovalSlaMinutes =
      Number.isFinite(rollbackApprovalSlaMinutesRaw) && rollbackApprovalSlaMinutesRaw > 0
        ? Math.floor(rollbackApprovalSlaMinutesRaw)
        : 30;
    const now = Date.now();
    const rollbackApprovalSlaNotifications = platformRollbackApprovalService
      .list(200, 'pending')
      .filter((item) => {
        const createdAt = new Date(item.createdAt).getTime();
        if (!Number.isFinite(createdAt)) {
          return false;
        }
        return now - createdAt >= rollbackApprovalSlaMinutes * 60 * 1000;
      })
      .map((item) => {
        const elapsedMinutes = Math.max(
          1,
          Math.floor((now - new Date(item.createdAt).getTime()) / (60 * 1000))
        );
        return {
          id: `platform-rollback-approval-sla-${item.id}`,
          title: '平台配置回滚审批超时',
          message: `审批单 ${item.id} 已等待 ${elapsedMinutes} 分钟（阈值 ${rollbackApprovalSlaMinutes} 分钟）`,
          hint: `申请人 ${item.requestedBy.name}，目标版本 ${item.recordId}。建议管理员尽快处理。`,
          type: 'warning' as const,
          timestamp: item.createdAt,
          read: false,
          targetModule: 'platform',
          targetResourceId: item.id,
        };
      });

    return [
      ...derivedNotifications,
      ...pendingOrFailedNotifications,
      ...rollbackApprovalSlaNotifications,
      ...storedNotifications,
    ]
      .sort((left, right) => new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime())
      .slice(0, 20);
  }

  async getReleaseRollbackAlerts(limit = 10, visibleDeploymentIds?: Set<string>): Promise<ReleaseRollbackAlert[]> {
    const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 50) : 10;
    const deployments = await k8sService.listDeployments();
    const deploymentMap = new Map(deployments.map((item) => [item.id, item]));
    const logs = store.getActivityLogs(500);

    const relatedLogs = logs.filter((log) => {
      if (visibleDeploymentIds && !visibleDeploymentIds.has(log.resourceId)) return false;
      if (log.resource !== '部署') {
        return false;
      }
      const text = `${log.action} ${log.details}`.toLowerCase();
      return text.includes('回滚') || text.includes('判稳失败') || text.includes('发布失败');
    });

    const grouped = new Map<string, ReleaseRollbackAlert>();
    relatedLogs.forEach((log) => {
      const deployment = deploymentMap.get(log.resourceId);
      const current = grouped.get(log.resourceId);
      const lowerText = `${log.action} ${log.details}`.toLowerCase();
      const severity: ReleaseRollbackAlert['severity'] =
        lowerText.includes('自动回滚') || lowerText.includes('发布失败')
          ? 'critical'
          : 'warning';

      if (!current) {
        grouped.set(log.resourceId, {
          deploymentId: log.resourceId,
          deploymentName: deployment?.name || `未知部署(${log.resourceId.slice(0, 8)})`,
          namespace: deployment?.namespace || 'unknown',
          status: deployment?.status || 'failed',
          severity,
          totalCount: 1,
          lastOccurredAt: log.timestamp,
          latestAction: log.action,
          latestDetail: log.details,
          suggestion:
            severity === 'critical'
              ? '建议立即查看变更记录、最近事件和容器日志，必要时手动冻结发布'
              : '建议检查发布观测结果与资源水位，确认是否需要人工回滚',
        });
        return;
      }

      current.totalCount += 1;
      const currentTs = new Date(current.lastOccurredAt).getTime();
      const nextTs = new Date(log.timestamp).getTime();
      if (nextTs >= currentTs) {
        current.lastOccurredAt = log.timestamp;
        current.latestAction = log.action;
        current.latestDetail = log.details;
        current.severity = current.severity === 'critical' || severity === 'critical' ? 'critical' : 'warning';
      }
    });

    return Array.from(grouped.values())
      .sort((left, right) => new Date(right.lastOccurredAt).getTime() - new Date(left.lastOccurredAt).getTime())
      .slice(0, safeLimit);
  }

  async getDeploymentAnomalyReport(deploymentId: string): Promise<DeploymentAnomalyReport | undefined> {
    const [deployment, metrics, events] = await Promise.all([
      k8sService.getDeploymentById(deploymentId),
      this.getDeploymentMetrics(deploymentId),
      k8sService.getDeploymentEvents(deploymentId),
    ]);

    if (!deployment || !metrics) {
      return undefined;
    }

    const cpuUsagePercent = metrics.cpu.limit > 0 ? (metrics.cpu.usage / metrics.cpu.limit) * 100 : 0;
    const memoryUsagePercent = metrics.memory.limit > 0 ? (metrics.memory.usage / metrics.memory.limit) * 100 : 0;
    const warningEvents = events.filter((event) => event.type === 'Warning');
    const crashLikeWarnings = warningEvents.filter((event) =>
      ['CrashLoopBackOff', 'BackOff', 'OOMKilled', 'ImagePullBackOff'].includes(event.reason)
    );

    const checks: DeploymentAnomalyCheck[] = [
      {
        id: 'replica-readiness',
        name: '副本就绪率',
        status:
          deployment.status === 'running' && deployment.availableReplicas >= deployment.replicas
            ? 'passed'
            : deployment.availableReplicas > 0
            ? 'warning'
            : 'failed',
        detail: `${deployment.availableReplicas}/${deployment.replicas} 副本可用，状态 ${deployment.status}`,
      },
      {
        id: 'cpu-usage',
        name: 'CPU 使用率',
        status: cpuUsagePercent >= 95 ? 'failed' : cpuUsagePercent >= 85 ? 'warning' : 'passed',
        detail: `当前 CPU 使用率 ${cpuUsagePercent.toFixed(1)}%`,
        value: Number(cpuUsagePercent.toFixed(2)),
        threshold: 85,
      },
      {
        id: 'memory-usage',
        name: '内存使用率',
        status: memoryUsagePercent >= 95 ? 'failed' : memoryUsagePercent >= 85 ? 'warning' : 'passed',
        detail: `当前内存使用率 ${memoryUsagePercent.toFixed(1)}%`,
        value: Number(memoryUsagePercent.toFixed(2)),
        threshold: 85,
      },
      {
        id: 'warning-events',
        name: '告警事件频度',
        status: warningEvents.length >= 5 ? 'failed' : warningEvents.length >= 2 ? 'warning' : 'passed',
        detail: `最近事件中 Warning ${warningEvents.length} 条（关键告警 ${crashLikeWarnings.length} 条）`,
        value: warningEvents.length,
        threshold: 2,
      },
    ];

    const hasFailed = checks.some((item) => item.status === 'failed');
    const warningCount = checks.filter((item) => item.status === 'warning').length;
    const failedCount = checks.filter((item) => item.status === 'failed').length;
    const score = Math.max(0, 100 - warningCount * 20 - failedCount * 35);
    const level: DeploymentAnomalyReport['level'] = hasFailed ? 'critical' : warningCount > 0 ? 'warning' : 'normal';

    const suggestedActions: DeploymentAnomalyAction[] = [];
    if (level !== 'normal') {
      suggestedActions.push({
        action: 'restart',
        priority: hasFailed ? 'high' : 'medium',
        reason: hasFailed
          ? '存在失败检查，建议先执行重启恢复服务状态'
          : '存在告警，建议重启 Pod 以降低短时异常',
      });
    }
    if (cpuUsagePercent >= 95 || memoryUsagePercent >= 95) {
      suggestedActions.push({
        action: 'stop',
        priority: 'high',
        reason: '资源压力接近上限，必要时可先停止避免扩大影响',
      });
    }
    if (crashLikeWarnings.length >= 2 || deployment.status === 'failed') {
      suggestedActions.push({
        action: 'rollback',
        priority: 'high',
        reason: '检测到持续关键告警，建议回滚到上一稳定镜像',
      });
    }

    return {
      deploymentId: deployment.id,
      deploymentName: deployment.name,
      namespace: deployment.namespace,
      generatedAt: new Date().toISOString(),
      score,
      level,
      checks,
      suggestedActions,
    };
  }

  async getOpsAuditPage(options: {
    deploymentId?: string;
    actionType?: OpsAuditRecord['actionType'] | 'all';
    operator?: string;
    from?: string;
    to?: string;
    page?: number;
    limit?: number;
    visibleDeploymentIds?: Set<string>;
  } = {}): Promise<OpsAuditPage> {
    const pageRaw = options.page || 1;
    const limitRaw = options.limit || 10;
    const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 100) : 10;
    const operator = options.operator?.trim().toLowerCase() || '';

    const deployments = await k8sService.listDeployments();
    const deploymentMap = new Map(deployments.map((item) => [item.id, item]));
    const logs = store.getActivityLogs(2000, {
      resource: '部署',
      resourceId: options.deploymentId || undefined,
      from: options.from,
      to: options.to,
    });

    const records = logs
      .map((log) => this.toOpsAuditRecord(log, deploymentMap))
      .filter((item): item is OpsAuditRecord => Boolean(item))
      .filter((item) => (options.actionType && options.actionType !== 'all' ? item.actionType === options.actionType : true))
      .filter((item) => (operator ? item.operatorName.toLowerCase().includes(operator) : true))
      .sort((left, right) => new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime());

    const visibleRecords = options.visibleDeploymentIds
      ? records.filter((item) => options.visibleDeploymentIds!.has(item.deploymentId))
      : records;
    const total = visibleRecords.length;
    const totalPages = Math.max(Math.ceil(total / limit), 1);
    const normalizedPage = Math.min(page, totalPages);
    const start = (normalizedPage - 1) * limit;

    return {
      items: visibleRecords.slice(start, start + limit),
      page: normalizedPage,
      limit,
      total,
      totalPages,
    };
  }

  async exportOpsAuditCsv(options: {
    deploymentId?: string;
    actionType?: OpsAuditRecord['actionType'] | 'all';
    operator?: string;
    from?: string;
    to?: string;
    visibleDeploymentIds?: Set<string>;
  } = {}): Promise<string> {
    const page = await this.getOpsAuditPage({
      ...options,
      page: 1,
      limit: 1000,
    });
    const headers = ['recordId', 'deploymentName', 'namespace', 'actionType', 'source', 'operatorName', 'timestamp', 'detail', 'rawAction'];
    const rows = page.items.map((item) => [
      item.id,
      item.deploymentName,
      item.namespace,
      item.actionType,
      item.source,
      item.operatorName,
      item.timestamp,
      item.detail,
      item.rawAction,
    ]);
    return toSafeCsv(headers, rows);
  }

  async getAuditDigestVerificationPage(options: {
    deploymentId?: string;
    result?: AuditDigestVerificationRecord['result'] | 'all';
    taskId?: string;
    operator?: string;
    from?: string;
    to?: string;
    page?: number;
    limit?: number;
    visibleDeploymentIds?: Set<string>;
  } = {}): Promise<AuditDigestVerificationPage> {
    const pageRaw = options.page || 1;
    const limitRaw = options.limit || 10;
    const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 100) : 10;
    const operator = options.operator?.trim().toLowerCase() || '';
    const taskId = options.taskId?.trim() || '';

    const deployments = await k8sService.listDeployments();
    const deploymentMap = new Map(deployments.map((item) => [item.id, item]));
    const logs = store.getActivityLogs(2000, {
      resource: '部署',
      resourceId: options.deploymentId || undefined,
      from: options.from,
      to: options.to,
    });

    const records = logs
      .filter((log) => log.action.includes('校验审计摘要'))
      .map((log) => this.toAuditDigestVerificationRecord(log, deploymentMap))
      .filter((item): item is AuditDigestVerificationRecord => Boolean(item))
      .filter((item) => (options.result && options.result !== 'all' ? item.result === options.result : true))
      .filter((item) => (taskId ? item.taskId.includes(taskId) : true))
      .filter((item) => (operator ? item.operatorName.toLowerCase().includes(operator) : true))
      .sort((left, right) => new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime());

    const visibleRecords = options.visibleDeploymentIds
      ? records.filter((item) => options.visibleDeploymentIds!.has(item.deploymentId))
      : records;
    const total = visibleRecords.length;
    const totalPages = Math.max(Math.ceil(total / limit), 1);
    const normalizedPage = Math.min(page, totalPages);
    const start = (normalizedPage - 1) * limit;

    return {
      items: visibleRecords.slice(start, start + limit),
      page: normalizedPage,
      limit,
      total,
      totalPages,
    };
  }

  async exportAuditDigestVerificationCsv(options: {
    deploymentId?: string;
    result?: AuditDigestVerificationRecord['result'] | 'all';
    taskId?: string;
    operator?: string;
    from?: string;
    to?: string;
    visibleDeploymentIds?: Set<string>;
  } = {}): Promise<string> {
    const page = await this.getAuditDigestVerificationPage({
      ...options,
      page: 1,
      limit: 1000,
    });
    const headers = [
      'recordId',
      'deploymentName',
      'namespace',
      'taskId',
      'result',
      'operatorName',
      'timestamp',
      'expectedDigestPrefix',
      'actualDigestPrefix',
      'detail',
    ];
    const rows = page.items.map((item) => [
      item.id,
      item.deploymentName,
      item.namespace,
      item.taskId,
      item.result,
      item.operatorName,
      item.timestamp,
      item.expectedDigestPrefix || '',
      item.actualDigestPrefix || '',
      item.detail,
    ]);
    return toSafeCsv(headers, rows);
  }

  private toOpsAuditRecord(
    log: {
      id: string;
      resourceId: string;
      userId: string;
      userName: string;
      action: string;
      details: string;
      timestamp: string;
    },
    deploymentMap: Map<string, Deployment>
  ): OpsAuditRecord | undefined {
    const actionType = this.resolveOpsActionType(log.action, log.details);
    if (!actionType) {
      return undefined;
    }
    const deployment = deploymentMap.get(log.resourceId);
    const text = `${log.action} ${log.details}`;
    const source: OpsAuditRecord['source'] =
      text.includes('联动') || text.includes('阈值')
        ? 'monitor-linkage'
        : text.includes('审批') || text.includes('发布后') || text.includes('发布失败')
        ? 'deployment-governance'
        : 'manual';

    return {
      id: log.id,
      deploymentId: log.resourceId,
      deploymentName: deployment?.name || `未知部署(${log.resourceId.slice(0, 8)})`,
      namespace: deployment?.namespace || 'unknown',
      actionType,
      source,
      operatorId: log.userId,
      operatorName: log.userName,
      timestamp: log.timestamp,
      detail: log.details,
      rawAction: log.action,
    };
  }

  private resolveOpsActionType(action: string, detail: string): OpsAuditRecord['actionType'] | undefined {
    const text = `${action} ${detail}`;
    if (text.includes('重启')) return 'restart';
    if (text.includes('停止')) return 'stop';
    if (text.includes('回滚') || text.includes('判稳失败') || text.includes('发布失败')) return 'rollback';
    return undefined;
  }

  private evaluateDigestConsecutiveFailures(
    logs: Array<{ resourceId: string; details: string; timestamp: string }>,
    threshold: number
  ): {
    failedTotal24h: number;
    openAlerts: number;
    handledAlerts: number;
    maxConsecutiveFailure: number;
  } {
    const byDeployment = new Map<string, Array<{ details: string; timestamp: string }>>();
    logs.forEach((log) => {
      if (!byDeployment.has(log.resourceId)) {
        byDeployment.set(log.resourceId, []);
      }
      byDeployment.get(log.resourceId)?.push({ details: log.details, timestamp: log.timestamp });
    });

    const isFailure = (detail: string) =>
      detail.includes('摘要不一致') || detail.includes('校验失败') || detail.includes('缺少摘要');
    let failedTotal24h = 0;
    let openAlerts = 0;
    let handledAlerts = 0;
    let maxConsecutiveFailure = 0;

    byDeployment.forEach((items, deploymentId) => {
      let streak = 0;
      for (const item of items) {
        if (isFailure(item.details)) {
          failedTotal24h += 1;
          streak += 1;
        } else {
          break;
        }
      }
      if (streak >= threshold) {
        const latestFailureAt = items[0].timestamp;
        const fingerprint = this.buildDigestAlertFingerprint({
          latestFailureAt,
          currentConsecutiveFailures: streak,
          threshold,
        });
        const state = store.getAuditDigestAlertState(this.buildDigestAlertId(deploymentId));
        if (state && state.fingerprint === fingerprint) {
          handledAlerts += 1;
        } else {
          openAlerts += 1;
        }
      }
      if (streak > maxConsecutiveFailure) {
        maxConsecutiveFailure = streak;
      }
    });

    return {
      failedTotal24h,
      openAlerts,
      handledAlerts,
      maxConsecutiveFailure,
    };
  }

  private buildDigestAlertId(deploymentId: string) {
    return `digest-consecutive-failure:${deploymentId}`;
  }

  private buildDigestAlertFingerprint(payload: {
    latestFailureAt: string;
    currentConsecutiveFailures: number;
    threshold: number;
  }) {
    return `${payload.latestFailureAt}|${payload.currentConsecutiveFailures}|${payload.threshold}`;
  }

  private toAuditDigestVerificationRecord(
    log: {
      id: string;
      resourceId: string;
      userId: string;
      userName: string;
      details: string;
      timestamp: string;
    },
    deploymentMap: Map<string, Deployment>
  ): AuditDigestVerificationRecord | undefined {
    const taskIdMatch = log.details.match(/审计任务\s+([^\s，,]+)/);
    if (!taskIdMatch) {
      return undefined;
    }
    const taskId = taskIdMatch[1];
    const expectedMatch = log.details.match(/期望\s+([a-fA-F0-9]{6,64})/);
    const inconsistentMatch = log.details.match(/摘要不一致:\s*([a-fA-F0-9]{6,64})/);

    let result: AuditDigestVerificationRecord['result'] = 'error';
    if (log.details.includes('摘要校验通过')) {
      result = 'passed';
    } else if (log.details.includes('摘要不一致')) {
      result = 'failed';
    } else if (log.details.includes('缺少摘要')) {
      result = 'missing_digest';
    } else if (log.details.includes('校验失败')) {
      result = 'error';
    }

    const deployment = deploymentMap.get(log.resourceId);
    return {
      id: log.id,
      deploymentId: log.resourceId,
      deploymentName: deployment?.name || `未知部署(${log.resourceId.slice(0, 8)})`,
      namespace: deployment?.namespace || 'unknown',
      taskId,
      result,
      operatorId: log.userId,
      operatorName: log.userName,
      timestamp: log.timestamp,
      detail: log.details,
      expectedDigestPrefix: expectedMatch?.[1]?.toLowerCase(),
      actualDigestPrefix: inconsistentMatch?.[1]?.toLowerCase(),
    };
  }

  private buildPodStatuses(
    pods: Awaited<ReturnType<typeof k8sService.listPods>>,
    deployment: Deployment,
    usageMap: Map<string, { cpuMilli: number; memoryGi: number }>
  ): PodStatus[] {
    return pods.map((pod, index) => ({
      name: pod.name,
      status: (pod.status as PodStatus['status']) || 'Unknown',
      restarts: pod.restarts,
      age: pod.age,
      node: pod.node,
      cpu: {
        current: usageMap.has(pod.name) ? Number((usageMap.get(pod.name)?.cpuMilli || 0).toFixed(2)) : 260 + index * 70,
        total: 2000,
        unit: 'm',
      },
      memory: {
        current: usageMap.has(pod.name)
          ? Number((usageMap.get(pod.name)?.memoryGi || 0).toFixed(3))
          : Number((0.8 + index * 0.25).toFixed(1)),
        total: 4,
        unit: 'Gi',
      },
    }));
  }

  private generateHistory(points: number, base: number, variance: number): DataPoint[] {
    const history: DataPoint[] = [];
    const now = new Date();
    for (let i = points; i >= 0; i--) {
      history.push({
        timestamp: new Date(now.getTime() - i * 60 * 60 * 1000).toISOString(),
        value: Number((base + Math.random() * variance - variance / 2).toFixed(2)),
      });
    }
    return history;
  }
}

export const monitorService = new MonitorService();
