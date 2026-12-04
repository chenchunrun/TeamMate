import { useStore } from '@/hooks/useStore';
import { api } from '@/lib/api';
import { canManagePlatform, WRITE_PERMISSION_HINT } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import type {
  ActivityLog,
  AuditDigestVerificationRecord,
  DeploymentAnomalyReport,
  DeploymentReleaseObservationReport,
  OpsAuditRecord,
  PlatformPreflightRemediationTicket,
  PlatformPreflightTicketSlaReport,
  RequestMetricsSnapshot,
  ReleaseRollbackAlert,
} from '@/types';
import {
  Activity,
  Cpu,
  MemoryStick,
  Box,
  RefreshCw,
  AlertTriangle,
  Check,
  TrendingUp,
  TrendingDown,
  Minus,
  Terminal,
  RotateCcw,
  Square,
  Play,
  Laptop,
  ArrowRight,
  ClipboardCheck,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  AreaChart,
  Area,
} from 'recharts';
import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';

const MONITOR_AUTO_REFRESH_MS = 30000;
const REQUEST_ERROR_RATE_WARNING = 2;
const REQUEST_ERROR_RATE_CRITICAL = 5;
const REQUEST_LATENCY_WARNING_MS = 1000;
const REQUEST_LATENCY_CRITICAL_MS = 3000;

interface MetricCardProps {
  title: string;
  value: string;
  unit: string;
  icon: React.ElementType;
  trend: number;
  color: string;
}

function MetricCard({ title, value, unit, icon: Icon, trend, color }: MetricCardProps) {
  return (
    <Card className="bg-[#474951]/50 border-[#474951]">
      <CardContent className="p-5">
        <div className="flex items-start justify-between">
          <div>
            <p className="text-[#d5d5d5] text-sm">{title}</p>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-2xl font-bold text-white">{value}</span>
              <span className="text-[#d5d5d5] text-sm">{unit}</span>
            </div>
          </div>
          <div className={cn('w-10 h-10 rounded-lg flex items-center justify-center', color)}>
            <Icon className="w-5 h-5 text-white" />
          </div>
        </div>
        <div className="flex items-center gap-1 mt-3">
          {trend > 0 ? (
            <TrendingUp className="w-4 h-4 text-green-500" />
          ) : trend < 0 ? (
            <TrendingDown className="w-4 h-4 text-red-500" />
          ) : (
            <Minus className="w-4 h-4 text-[#d5d5d5]" />
          )}
          <span
            className={cn(
              'text-sm',
              trend > 0 ? 'text-green-500' : trend < 0 ? 'text-red-500' : 'text-[#d5d5d5]'
            )}
          >
            {trend > 0 ? '+' : ''}
            {trend}%
          </span>
          <span className="text-[#d5d5d5] text-sm">较上小时</span>
        </div>
      </CardContent>
    </Card>
  );
}

interface PodStatus {
  name: string;
  status: 'Running' | 'Pending' | 'Failed' | 'Succeeded' | 'Unknown';
  restarts: number;
  age: string;
  node: string;
  cpu: { current: number; total: number; unit: string };
  memory: { current: number; total: number; unit: string };
}

function PodStatusRow({
  pod,
  canOperate,
  onToggleLogs,
  logState,
}: {
  pod: PodStatus;
  canOperate: boolean;
  onToggleLogs: (podName: string) => void;
  logState?: {
    open: boolean;
    loading: boolean;
    content?: string;
    error?: string;
  };
}) {
  const getStatusColor = (status: string) => {
    switch (status) {
      case 'Running':
        return 'text-green-500';
      case 'Pending':
        return 'text-yellow-500';
      case 'Failed':
        return 'text-red-500';
      default:
        return 'text-[#d5d5d5]';
    }
  };

  return (
    <>
      <div className="flex items-center gap-4 p-4 rounded-lg bg-[#1f2129]/50 hover:bg-[#1f2129] transition-colors">
        <div className={cn('w-2 h-2 rounded-full', getStatusColor(pod.status))} />
        <div className="flex-1 min-w-0">
          <p className="text-white font-medium truncate">{pod.name}</p>
          <p className="text-[#d5d5d5] text-sm">{pod.node}</p>
        </div>
        <div className="flex items-center gap-6">
          <div className="text-right">
            <p className="text-white text-sm">
              {pod.cpu.current}
              {pod.cpu.unit} / {pod.cpu.total}
              {pod.cpu.unit}
            </p>
            <p className="text-[#d5d5d5] text-xs">CPU</p>
          </div>
          <div className="text-right">
            <p className="text-white text-sm">
              {pod.memory.current}
              {pod.memory.unit} / {pod.memory.total}
              {pod.memory.unit}
            </p>
            <p className="text-[#d5d5d5] text-xs">内存</p>
          </div>
          <div className="text-right">
            <p className={cn('text-sm', pod.restarts > 0 ? 'text-yellow-500' : 'text-green-500')}>
              {pod.restarts}
            </p>
            <p className="text-[#d5d5d5] text-xs">重启</p>
          </div>
          <div className="text-right">
            <p className="text-[#d5d5d5] text-sm">{pod.age}</p>
            <p className="text-[#d5d5d5] text-xs">运行时长</p>
          </div>
          <Button
            size="sm"
            variant="ghost"
            className="text-[#ff6a3d] hover:text-[#ff6a3d] hover:bg-[#ff6a3d]/10"
            onClick={() => onToggleLogs(pod.name)}
            disabled={!canOperate}
          >
            <Terminal className="w-4 h-4 mr-1" />
            日志
          </Button>
        </div>
      </div>
      {logState?.open && (
        <div className="mt-2 p-4 rounded-lg bg-[#0d0e12] font-mono text-sm text-[#d5d5d5] overflow-x-auto">
          {logState.loading ? (
            <p>正在加载日志...</p>
          ) : logState.error ? (
            <p className="text-red-300">{logState.error}</p>
          ) : (
            <pre className="whitespace-pre-wrap break-all">{logState.content || '暂无日志内容'}</pre>
          )}
        </div>
      )}
    </>
  );
}

export function MonitorModule() {
  const {
    deployments,
    currentUser,
    appMetrics,
    setAppMetrics,
    setDeployments,
    notifications,
    setActiveModule,
    monitorContext,
    setMonitorContext,
    focusedMonitorSection,
    setFocusedMonitorSection,
  } = useStore();
  const sectionRef = useRef<HTMLDivElement>(null);
  const ticketBoardRef = useRef<HTMLDivElement>(null);
  const [selectedDeployment, setSelectedDeployment] = useState(deployments[0]?.id || '');
  const [error, setError] = useState<string | null>(null);
  const [contextActivities, setContextActivities] = useState<ActivityLog[]>([]);
  const [contextActivitiesLoading, setContextActivitiesLoading] = useState(false);
  const [releaseObservation, setReleaseObservation] = useState<DeploymentReleaseObservationReport | null>(null);
  const [releaseObservationLoading, setReleaseObservationLoading] = useState(false);
  const [anomalyReport, setAnomalyReport] = useState<DeploymentAnomalyReport | null>(null);
  const [anomalyLoading, setAnomalyLoading] = useState(false);
  const [anomalyActionLoading, setAnomalyActionLoading] = useState<string | null>(null);
  const [releaseRollbackAlerts, setReleaseRollbackAlerts] = useState<ReleaseRollbackAlert[]>([]);
  const [releaseRollbackAlertsLoading, setReleaseRollbackAlertsLoading] = useState(false);
  const [requestMetrics, setRequestMetrics] = useState<RequestMetricsSnapshot | null>(null);
  const [requestMetricsLoading, setRequestMetricsLoading] = useState(false);
  const [opsAudits, setOpsAudits] = useState<OpsAuditRecord[]>([]);
  const [opsAuditsLoading, setOpsAuditsLoading] = useState(false);
  const [opsAuditActionFilter, setOpsAuditActionFilter] = useState<'all' | 'restart' | 'stop' | 'rollback'>('all');
  const [opsAuditOperatorFilter, setOpsAuditOperatorFilter] = useState('');
  const [opsAuditExporting, setOpsAuditExporting] = useState(false);
  const [auditDigestVerifications, setAuditDigestVerifications] = useState<AuditDigestVerificationRecord[]>([]);
  const [auditDigestLoading, setAuditDigestLoading] = useState(false);
  const [auditDigestResultFilter, setAuditDigestResultFilter] = useState<'all' | 'passed' | 'failed' | 'error' | 'missing_digest'>('all');
  const [auditDigestTaskIdFilter, setAuditDigestTaskIdFilter] = useState('');
  const [auditDigestOperatorFilter, setAuditDigestOperatorFilter] = useState('');
  const [auditDigestExporting, setAuditDigestExporting] = useState(false);
  const [preflightTickets, setPreflightTickets] = useState<PlatformPreflightRemediationTicket[]>([]);
  const [loadingPreflightTickets, setLoadingPreflightTickets] = useState(false);
  const [updatingTicketId, setUpdatingTicketId] = useState<string | null>(null);
  const [ticketStatusFilter, setTicketStatusFilter] = useState<'all' | 'open' | 'in_progress' | 'done'>('all');
  const [ticketCommentInputs, setTicketCommentInputs] = useState<Record<string, string>>({});
  const [commentingTicketId, setCommentingTicketId] = useState<string | null>(null);
  const [ticketSla, setTicketSla] = useState<PlatformPreflightTicketSlaReport | null>(null);
  const [expandedTicketIds, setExpandedTicketIds] = useState<Record<string, boolean>>({});
  const [lastAutoRefreshAt, setLastAutoRefreshAt] = useState<string | null>(null);
  const [podLogs, setPodLogs] = useState<Record<string, {
    open: boolean;
    loading: boolean;
    content?: string;
    error?: string;
  }>>({});
  const canOperate = canManagePlatform(currentUser);

  useEffect(() => {
    if (focusedMonitorSection !== 'tickets') {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      ticketBoardRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' });
      setFocusedMonitorSection(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusedMonitorSection, setFocusedMonitorSection]);

  useEffect(() => {
    if (sectionRef.current) {
      gsap.fromTo(
        sectionRef.current.querySelectorAll('.animate-section'),
        { opacity: 0, y: 20 },
        {
          opacity: 1,
          y: 0,
          duration: 0.5,
          stagger: 0.1,
          ease: 'power3.out',
        }
      );
    }
  }, []);

  useEffect(() => {
    if (!selectedDeployment) {
      return;
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      void handleRefresh({ silent: true, markAutoRefresh: true });
    }, MONITOR_AUTO_REFRESH_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [
    selectedDeployment,
    currentUser?.role,
    opsAuditActionFilter,
    opsAuditOperatorFilter,
    auditDigestResultFilter,
    auditDigestTaskIdFilter,
    auditDigestOperatorFilter,
    ticketStatusFilter,
  ]);

  useEffect(() => {
    if (!selectedDeployment) {
      return;
    }

    let mounted = true;
    api.getMetrics(selectedDeployment)
      .then((metric) => {
        if (!mounted) return;
        const remaining = useStore.getState().appMetrics.filter((item) => item.deploymentId !== selectedDeployment);
        setAppMetrics([...remaining, metric]);
        setError(null);
      })
      .catch((err) => {
        if (!mounted) return;
        setError(err instanceof Error ? err.message : '加载监控数据失败');
      });

    return () => {
      mounted = false;
    };
  }, [selectedDeployment, setAppMetrics]);

  useEffect(() => {
    if (!selectedDeployment) {
      setReleaseObservation(null);
      setAnomalyReport(null);
      return;
    }
    let mounted = true;
    setReleaseObservationLoading(true);
    api.getDeploymentReleaseObservation(selectedDeployment)
      .then((report) => {
        if (!mounted) return;
        setReleaseObservation(report);
      })
      .catch((err) => {
        if (!mounted) return;
        const message = err instanceof Error ? err.message : '';
        if (message.toLowerCase().includes('not found')) {
          setReleaseObservation(null);
        } else {
          setError(message || '加载发布后观测失败');
        }
      })
      .finally(() => {
        if (!mounted) return;
        setReleaseObservationLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [selectedDeployment]);

  useEffect(() => {
    if (!selectedDeployment) {
      setAnomalyReport(null);
      return;
    }
    let mounted = true;
    setAnomalyLoading(true);
    api.getDeploymentAnomalyReport(selectedDeployment)
      .then((report) => {
        if (!mounted) return;
        setAnomalyReport(report);
      })
      .catch((err) => {
        if (!mounted) return;
        const message = err instanceof Error ? err.message : '';
        if (message.toLowerCase().includes('not found')) {
          setAnomalyReport(null);
        } else {
          setError(message || '加载异常评估失败');
        }
      })
      .finally(() => {
        if (!mounted) return;
        setAnomalyLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [selectedDeployment]);

  useEffect(() => {
    let mounted = true;
    setReleaseRollbackAlertsLoading(true);
    api.getReleaseRollbackAlerts(8)
      .then((alerts) => {
        if (!mounted) return;
        setReleaseRollbackAlerts(alerts);
      })
      .catch((err) => {
        if (!mounted) return;
        setError(err instanceof Error ? err.message : '加载发布异常聚合失败');
      })
      .finally(() => {
        if (!mounted) return;
        setReleaseRollbackAlertsLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [selectedDeployment]);

  useEffect(() => {
    if (currentUser?.role !== 'admin') {
      setRequestMetrics(null);
      return;
    }
    let mounted = true;
    setRequestMetricsLoading(true);
    api.getRequestMetrics(10)
      .then((snapshot) => {
        if (!mounted) return;
        setRequestMetrics(snapshot);
      })
      .catch((err) => {
        if (!mounted) return;
        setError(err instanceof Error ? err.message : '加载接口稳定性指标失败');
      })
      .finally(() => {
        if (!mounted) return;
        setRequestMetricsLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [currentUser?.role]);

  useEffect(() => {
    void loadPreflightTickets();
  }, [ticketStatusFilter]);

  useEffect(() => {
    if (!selectedDeployment) {
      setOpsAudits([]);
      return;
    }
    let mounted = true;
    setOpsAuditsLoading(true);
    api.getOpsAudits({
      deploymentId: selectedDeployment,
      actionType: opsAuditActionFilter,
      operator: opsAuditOperatorFilter || undefined,
      page: 1,
      limit: 8,
    }).then((payload) => {
      if (!mounted) return;
      setOpsAudits(payload.items);
    }).catch((err) => {
      if (!mounted) return;
      setError(err instanceof Error ? err.message : '加载联动审计失败');
    }).finally(() => {
      if (!mounted) return;
      setOpsAuditsLoading(false);
    });
    return () => {
      mounted = false;
    };
  }, [selectedDeployment, opsAuditActionFilter, opsAuditOperatorFilter]);

  useEffect(() => {
    if (!selectedDeployment) {
      setAuditDigestVerifications([]);
      return;
    }
    let mounted = true;
    setAuditDigestLoading(true);
    api.getAuditDigestVerifications({
      deploymentId: selectedDeployment,
      result: auditDigestResultFilter,
      taskId: auditDigestTaskIdFilter || undefined,
      operator: auditDigestOperatorFilter || undefined,
      page: 1,
      limit: 8,
    }).then((payload) => {
      if (!mounted) return;
      setAuditDigestVerifications(payload.items);
    }).catch((err) => {
      if (!mounted) return;
      setError(err instanceof Error ? err.message : '加载摘要校验审计失败');
    }).finally(() => {
      if (!mounted) return;
      setAuditDigestLoading(false);
    });
    return () => {
      mounted = false;
    };
  }, [selectedDeployment, auditDigestResultFilter, auditDigestTaskIdFilter, auditDigestOperatorFilter]);

  useEffect(() => {
    setPodLogs({});
  }, [selectedDeployment]);

  useEffect(() => {
    if (!monitorContext) {
      setContextActivities([]);
      return;
    }
    const matched = deployments.find(
      (deployment) =>
        deployment.name === monitorContext.appName &&
        deployment.namespace === monitorContext.namespace
    );
    if (matched) {
      setSelectedDeployment(matched.id);
    }
  }, [monitorContext, deployments]);

  useEffect(() => {
    if (!monitorContext) {
      return;
    }
    let mounted = true;
    setContextActivitiesLoading(true);
    api.getActivities({
      limit: 10,
      resource: 'platform-ingress',
      resourceId: `${monitorContext.namespace}/${monitorContext.appName}`,
    }).then((logs) => {
      if (!mounted) return;
      setContextActivities(logs);
    }).catch(() => {
      if (!mounted) return;
      setContextActivities([]);
    }).finally(() => {
      if (!mounted) return;
      setContextActivitiesLoading(false);
    });

    return () => {
      mounted = false;
    };
  }, [monitorContext]);

  const handleRefresh = async (options?: { silent?: boolean; markAutoRefresh?: boolean }) => {
    if (!selectedDeployment) return;
    try {
      const [metric, observation, anomaly] = await Promise.all([
        api.getMetrics(selectedDeployment),
        api.getDeploymentReleaseObservation(selectedDeployment).catch(() => null),
        api.getDeploymentAnomalyReport(selectedDeployment).catch(() => null),
      ]);
      const remaining = useStore.getState().appMetrics.filter((item) => item.deploymentId !== selectedDeployment);
      setAppMetrics([...remaining, metric]);
      setReleaseObservation(observation);
      setAnomalyReport(anomaly);
      const alerts = await api.getReleaseRollbackAlerts(8);
      setReleaseRollbackAlerts(alerts);
      if (currentUser?.role === 'admin') {
        const metricsSnapshot = await api.getRequestMetrics(10);
        setRequestMetrics(metricsSnapshot);
      }
      const audits = await api.getOpsAudits({
        deploymentId: selectedDeployment,
        actionType: opsAuditActionFilter,
        operator: opsAuditOperatorFilter || undefined,
        page: 1,
        limit: 8,
      });
      setOpsAudits(audits.items);
      const digestAudits = await api.getAuditDigestVerifications({
        deploymentId: selectedDeployment,
        result: auditDigestResultFilter,
        taskId: auditDigestTaskIdFilter || undefined,
        operator: auditDigestOperatorFilter || undefined,
        page: 1,
        limit: 8,
      });
      setAuditDigestVerifications(digestAudits.items);
      await loadPreflightTickets();
      setError(null);
      if (options?.markAutoRefresh) {
        setLastAutoRefreshAt(new Date().toISOString());
      }
    } catch (err) {
      if (!options?.silent) {
        setError(err instanceof Error ? err.message : '刷新监控数据失败');
      }
    }
  };

  const loadPreflightTickets = async () => {
    try {
      setLoadingPreflightTickets(true);
      const [tickets, sla] = await Promise.all([
        api.getPlatformPreflightTickets({
          limit: 20,
          status: ticketStatusFilter,
        }),
        api.getPlatformPreflightTicketSla(),
      ]);
      setPreflightTickets(tickets);
      setTicketSla(sla);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载整改工单失败');
    } finally {
      setLoadingPreflightTickets(false);
    }
  };

  const updateTicketStatus = async (ticketId: string, status: 'open' | 'in_progress' | 'done') => {
    if (!canOperate) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    setUpdatingTicketId(ticketId);
    try {
      await api.updatePlatformPreflightTicketStatus(ticketId, status);
      await loadPreflightTickets();
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '工单状态更新失败');
    } finally {
      setUpdatingTicketId(null);
    }
  };

  const addTicketComment = async (ticketId: string) => {
    if (!canOperate) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    const comment = (ticketCommentInputs[ticketId] || '').trim();
    if (!comment) return;
    setCommentingTicketId(ticketId);
    try {
      await api.addPlatformPreflightTicketComment(ticketId, comment);
      setTicketCommentInputs((current) => ({
        ...current,
        [ticketId]: '',
      }));
      await loadPreflightTickets();
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '工单评论失败');
    } finally {
      setCommentingTicketId(null);
    }
  };

  const toggleTicketExpanded = (ticketId: string) => {
    setExpandedTicketIds((current) => ({
      ...current,
      [ticketId]: !current[ticketId],
    }));
  };

  const handleStop = async (id: string) => {
    if (!canOperate) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    try {
      const updated = await api.stopDeployment(id);
      setDeployments(deployments.map((item) => (item.id === id ? updated : item)));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '停止部署失败');
    }
  };

  const handleRestart = async (id: string) => {
    if (!canOperate) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    try {
      const updated = await api.restartDeployment(id);
      setDeployments(deployments.map((item) => (item.id === id ? updated : item)));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '重启部署失败');
    }
  };

  const handleAnomalySuggestedAction = async (action: 'restart' | 'stop' | 'rollback') => {
    if (!selectedDeployment) return;
    if (!canOperate) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    try {
      setAnomalyActionLoading(action);
      if (action === 'restart') {
        await handleRestart(selectedDeployment);
      } else if (action === 'stop') {
        await handleStop(selectedDeployment);
      } else {
        const updated = await api.rollbackDeployment(selectedDeployment, {
          reason: '监控异常联动处置触发回滚',
        });
        setDeployments(deployments.map((item) => (item.id === selectedDeployment ? updated : item)));
      }
      await handleRefresh();
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '执行联动处置失败');
    } finally {
      setAnomalyActionLoading(null);
    }
  };

  const handleTogglePodLog = async (podName: string) => {
    if (!canOperate) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    if (!currentDeployment) {
      return;
    }

    const current = podLogs[podName];
    const nextOpen = !(current?.open ?? false);
    if (!nextOpen) {
      setPodLogs((prev) => ({
        ...prev,
        [podName]: {
          ...prev[podName],
          open: false,
          loading: false,
        },
      }));
      return;
    }

    if (current?.content || current?.loading) {
      setPodLogs((prev) => ({
        ...prev,
        [podName]: {
          ...prev[podName],
          open: true,
        },
      }));
      return;
    }

    setPodLogs((prev) => ({
      ...prev,
      [podName]: {
        open: true,
        loading: true,
        content: undefined,
        error: undefined,
      },
    }));

    try {
      const log = await api.getK8sPodLogs(currentDeployment.namespace, podName, { tailLines: 200 });
      setPodLogs((prev) => ({
        ...prev,
        [podName]: {
          open: true,
          loading: false,
          content: log.content,
          error: undefined,
        },
      }));
    } catch (err) {
      setPodLogs((prev) => ({
        ...prev,
        [podName]: {
          open: true,
          loading: false,
          content: undefined,
          error: err instanceof Error ? err.message : '读取 Pod 日志失败',
        },
      }));
    }
  };

  const downloadTextFile = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleExportOpsAudits = async () => {
    if (!selectedDeployment) {
      return;
    }
    try {
      setOpsAuditExporting(true);
      const content = await api.downloadOpsAudits({
        deploymentId: selectedDeployment,
        actionType: opsAuditActionFilter,
        operator: opsAuditOperatorFilter || undefined,
      });
      downloadTextFile(`ops-audit-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`, content);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出联动审计失败');
    } finally {
      setOpsAuditExporting(false);
    }
  };

  const handleExportDigestAudits = async () => {
    if (!selectedDeployment) {
      return;
    }
    try {
      setAuditDigestExporting(true);
      const content = await api.downloadAuditDigestVerifications({
        deploymentId: selectedDeployment,
        result: auditDigestResultFilter,
        taskId: auditDigestTaskIdFilter || undefined,
        operator: auditDigestOperatorFilter || undefined,
      });
      downloadTextFile(`audit-digest-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`, content);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出摘要校验审计失败');
    } finally {
      setAuditDigestExporting(false);
    }
  };

  const currentMetrics = appMetrics.find((m) => m.deploymentId === selectedDeployment);
  const currentDeployment = deployments.find((d) => d.id === selectedDeployment);
  const matchedContextDeployment = monitorContext
    ? deployments.find(
        (deployment) =>
          deployment.name === monitorContext.appName &&
          deployment.namespace === monitorContext.namespace
      )
    : undefined;
  const offlineEnvironmentNotifications = notifications
    .filter((notification) => notification.targetModule === 'environment')
    .slice(0, 3);
  const requestErrorRate = requestMetrics && requestMetrics.totalRequests > 0
    ? Math.round((requestMetrics.totalErrors / requestMetrics.totalRequests) * 1000) / 10
    : 0;
  const slowestRoute = requestMetrics?.items[0];
  const requestHealthTone = requestErrorRate >= REQUEST_ERROR_RATE_CRITICAL
    || (slowestRoute?.maxDurationMs ?? 0) >= REQUEST_LATENCY_CRITICAL_MS
    ? 'critical'
    : requestErrorRate >= REQUEST_ERROR_RATE_WARNING
      || (slowestRoute?.maxDurationMs ?? 0) >= REQUEST_LATENCY_WARNING_MS
      ? 'warning'
      : 'healthy';
  const requestHealthLabel = requestHealthTone === 'critical'
    ? '需立即处理'
    : requestHealthTone === 'warning'
      ? '需关注'
      : '稳定';
  const requestHealthClass = requestHealthTone === 'critical'
    ? 'bg-red-500/15 text-red-300 border-red-500/30'
    : requestHealthTone === 'warning'
      ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
      : 'bg-green-500/15 text-green-300 border-green-500/30';

  const cpuData = currentMetrics?.cpu.history.map((point) => ({
    time: new Date(point.timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
    value: point.value,
  })) || [];
  const memoryData = currentMetrics?.memory.history.map((point) => ({
    time: new Date(point.timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
    value: point.value,
  })) || [];
  const networkData = currentMetrics?.network.history.map((point) => ({
    time: new Date(point.timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
    value: point.value,
  })) || [];

  return (
    <div ref={sectionRef} className="p-6 space-y-6">
      {/* Page Title */}
      <div className="animate-section flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">运维监控</h1>
          <p className="text-[#d5d5d5] mt-1">
            实时监控应用运行状态，包括 CPU、内存使用率和 Pod 状态
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() => void handleRefresh()}
          className="border-[#474951] text-[#d5d5d5] hover:text-white"
        >
          <RefreshCw className="w-4 h-4 mr-2" />
          刷新数据
        </Button>
      </div>

      {/* Deployment Selector */}
      <div className="animate-section">
        <label className="text-[#d5d5d5] text-sm mb-2 block">选择部署</label>
        <div className="flex flex-wrap gap-2">
          {deployments.map((deployment) => (
            <button
              key={deployment.id}
              onClick={() => setSelectedDeployment(deployment.id)}
              className={cn(
                'px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200',
                selectedDeployment === deployment.id
                  ? 'bg-[#ff6a3d] text-white'
                  : 'bg-[#1f2129] text-[#d5d5d5] hover:bg-[#474951] hover:text-white'
              )}
            >
              {deployment.name}
              <span
                className={cn(
                  'ml-2 text-xs',
                  deployment.status === 'running' ? 'text-green-400' : 'text-yellow-400'
                )}
              >
                ●
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Metrics Cards */}
      {error && <div className="animate-section text-sm text-red-400">{error}</div>}
      {!canOperate ? (
        <div className="animate-section text-xs text-amber-300">{WRITE_PERMISSION_HINT}</div>
      ) : null}
      {monitorContext && (
        <div className="animate-section">
          <Card className="border-amber-500/40 bg-amber-500/10">
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-white text-lg flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-amber-300" />
                平台入口排障上下文
              </CardTitle>
              <Button
                size="sm"
                variant="outline"
                className="border-amber-300/50 text-amber-100 hover:bg-amber-500/20"
                onClick={() => setMonitorContext(null)}
              >
                清除上下文
              </Button>
            </CardHeader>
            <CardContent className="space-y-2 text-sm text-[#f5ddb4]">
              <p>
                来源: {monitorContext.source === 'platform-ingress-timeout' ? '平台 Ingress 校验超时' : '手动跳转'}，
                命名空间: <span className="text-white">{monitorContext.namespace}</span>，
                应用: <span className="text-white">{monitorContext.appName}</span>
                {monitorContext.ingressHost ? <>，Ingress: <span className="text-white">{monitorContext.ingressHost}</span></> : null}
              </p>
              {matchedContextDeployment ? (
                <p>已自动定位到部署 <span className="text-white">{matchedContextDeployment.name}</span>。</p>
              ) : (
                <div className="space-y-1 text-xs">
                  <p>当前部署列表未找到匹配项，可直接在集群执行以下排查命令：</p>
                  <code className="block rounded bg-[#1f2129]/70 px-2 py-1 text-[#d5d5d5]">
                    kubectl -n {monitorContext.namespace} get deploy,svc,ingress | grep {monitorContext.appName}
                  </code>
                  <code className="block rounded bg-[#1f2129]/70 px-2 py-1 text-[#d5d5d5]">
                    kubectl -n {monitorContext.namespace} get events --sort-by=.metadata.creationTimestamp | tail -n 30
                  </code>
                </div>
              )}
              <div className="rounded-lg border border-white/10 bg-[#1f2129]/70 p-2">
                <p className="text-xs text-white">相关活动日志</p>
                {contextActivitiesLoading ? (
                  <p className="mt-1 text-xs text-[#d5d5d5]">正在加载...</p>
                ) : contextActivities.length > 0 ? (
                  <div className="mt-1 space-y-1">
                    {contextActivities.slice(0, 3).map((activity) => (
                      <div key={activity.id} className="text-xs text-[#d5d5d5]">
                        <span className="text-amber-200">{activity.action}</span>
                        {' · '}
                        {new Date(activity.timestamp).toLocaleString('zh-CN')}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-1 text-xs text-[#d5d5d5]">暂无相关活动日志。</p>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      )}
      {offlineEnvironmentNotifications.length > 0 && (
        <div className="animate-section">
          <Card className="border-red-500/40 bg-red-500/10">
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-white text-lg flex items-center gap-2">
                <Laptop className="w-5 h-5 text-red-400" />
                开发环境离线告警
              </CardTitle>
              <Button
                size="sm"
                variant="outline"
                className="border-red-400/50 text-red-300 hover:bg-red-500/20"
                onClick={() => setActiveModule('environment')}
              >
                前往开发环境
                <ArrowRight className="w-4 h-4 ml-1" />
              </Button>
            </CardHeader>
            <CardContent>
              <div className="space-y-3">
                {offlineEnvironmentNotifications.map((notification) => (
                  <div
                    key={notification.id}
                    className="flex items-center gap-3 rounded-lg border border-red-500/30 bg-[#1f2129]/60 p-3"
                  >
                    <AlertTriangle className="h-5 w-5 flex-shrink-0 text-red-400" />
                    <div className="flex-1">
                      <p className="text-white font-medium">{notification.title}</p>
                      <p className="text-sm text-[#d5d5d5]">{notification.message}</p>
                    </div>
                    <span className="text-xs text-[#d5d5d5]">
                      {new Date(notification.timestamp).toLocaleString('zh-CN')}
                    </span>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>
      )}
      {currentUser?.role === 'admin' && (
        <div className="animate-section">
          <Card className="bg-[#474951]/50 border-[#474951]">
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <CardTitle className="text-white text-lg flex items-center gap-2">
                  <Activity className="w-5 h-5 text-[#ff6a3d]" />
                  接口稳定性
                </CardTitle>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={cn('rounded-full border px-2 py-1 text-xs', requestHealthClass)}>
                    {requestHealthLabel}
                  </span>
                  <span className="text-xs text-[#9ca3af]">
                    自动轮询 {MONITOR_AUTO_REFRESH_MS / 1000}s
                    {lastAutoRefreshAt ? ` · 上次 ${new Date(lastAutoRefreshAt).toLocaleTimeString('zh-CN')}` : ''}
                  </span>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {requestMetricsLoading ? (
                <p className="text-sm text-[#d5d5d5]">正在加载接口指标...</p>
              ) : requestMetrics ? (
                <>
                  <div className="grid gap-3 md:grid-cols-4">
                    <div className="rounded-lg border border-white/10 bg-[#1f2129]/60 p-3">
                      <p className="text-xs text-[#d5d5d5]">总请求数</p>
                      <p className="mt-2 text-2xl font-semibold text-white">{requestMetrics.totalRequests}</p>
                    </div>
                    <div className="rounded-lg border border-white/10 bg-[#1f2129]/60 p-3">
                      <p className="text-xs text-[#d5d5d5]">错误数</p>
                      <p className="mt-2 text-2xl font-semibold text-red-300">{requestMetrics.totalErrors}</p>
                    </div>
                    <div className="rounded-lg border border-white/10 bg-[#1f2129]/60 p-3">
                      <p className="text-xs text-[#d5d5d5]">错误率</p>
                      <p
                        className={cn(
                          'mt-2 text-2xl font-semibold',
                          requestErrorRate >= REQUEST_ERROR_RATE_CRITICAL
                            ? 'text-red-300'
                            : requestErrorRate >= REQUEST_ERROR_RATE_WARNING
                              ? 'text-amber-300'
                              : 'text-green-300'
                        )}
                      >
                        {requestErrorRate}%
                      </p>
                    </div>
                    <div className="rounded-lg border border-white/10 bg-[#1f2129]/60 p-3">
                      <p className="text-xs text-[#d5d5d5]">已观测路由</p>
                      <p className="mt-2 text-2xl font-semibold text-white">{requestMetrics.routeCount}</p>
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/10 bg-[#1f2129]/60 p-3 text-sm">
                    <p className="text-[#d5d5d5]">
                      最近采样时间:
                      <span className="ml-2 text-white">
                        {new Date(requestMetrics.collectedAt).toLocaleString('zh-CN')}
                      </span>
                    </p>
                    <p className="mt-1 text-[#d5d5d5]">
                      最慢接口:
                      <span className="ml-2 text-white">
                        {slowestRoute ? `${slowestRoute.route} · ${Math.round(slowestRoute.maxDurationMs)}ms` : '暂无'}
                      </span>
                    </p>
                  </div>
                  <div className="space-y-2">
                    {requestMetrics.items.length > 0 ? (
                      requestMetrics.items.map((item) => (
                        <div
                          key={item.route}
                          className="rounded-lg border border-white/10 bg-[#1f2129]/60 px-3 py-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="font-mono text-sm text-white break-all">{item.route}</p>
                            <span
                              className={cn(
                                'rounded-full px-2 py-1 text-xs',
                                item.errorCount > 0 || (item.lastStatus ?? 200) >= 500
                                  ? 'bg-red-500/15 text-red-300'
                                  : 'bg-green-500/15 text-green-300'
                              )}
                            >
                              最近状态 {item.lastStatus ?? '-'}
                            </span>
                          </div>
                          <div className="mt-2 grid gap-2 text-xs text-[#d5d5d5] md:grid-cols-5">
                            <div>请求 {item.count}</div>
                            <div className={item.errorCount > 0 ? 'text-red-300' : undefined}>错误 {item.errorCount}</div>
                            <div
                              className={
                                item.avgDurationMs >= REQUEST_LATENCY_CRITICAL_MS
                                  ? 'text-red-300'
                                  : item.avgDurationMs >= REQUEST_LATENCY_WARNING_MS
                                    ? 'text-amber-300'
                                    : undefined
                              }
                            >
                              平均 {Math.round(item.avgDurationMs)}ms
                            </div>
                            <div>最近 {Math.round(item.lastDurationMs)}ms</div>
                            <div
                              className={
                                item.maxDurationMs >= REQUEST_LATENCY_CRITICAL_MS
                                  ? 'text-red-300'
                                  : item.maxDurationMs >= REQUEST_LATENCY_WARNING_MS
                                    ? 'text-amber-300'
                                    : undefined
                              }
                            >
                              峰值 {Math.round(item.maxDurationMs)}ms
                            </div>
                          </div>
                          <p className="mt-2 text-xs text-[#9ca3af]">
                            最后访问 {item.lastSeenAt ? new Date(item.lastSeenAt).toLocaleString('zh-CN') : '暂无'}
                          </p>
                        </div>
                      ))
                    ) : (
                      <p className="text-sm text-[#d5d5d5]">当前还没有接口采样数据。</p>
                    )}
                  </div>
                </>
              ) : (
                <p className="text-sm text-[#d5d5d5]">当前无法获取接口稳定性指标。</p>
              )}
            </CardContent>
          </Card>
        </div>
      )}
      <div className="animate-section">
        <Card className="bg-[#474951]/50 border-[#474951]">
          <CardHeader>
            <CardTitle className="text-white text-lg flex items-center gap-2">
              <Check className="w-5 h-5 text-[#ff6a3d]" />
              发布后观测窗口
            </CardTitle>
          </CardHeader>
          <CardContent>
            {releaseObservationLoading ? (
              <p className="text-sm text-[#d5d5d5]">正在加载发布后观测结果...</p>
            ) : releaseObservation ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-sm text-[#d5d5d5]">
                    状态:
                    <span className={cn(
                      'ml-2 font-medium',
                      releaseObservation.status === 'stable' && 'text-green-400',
                      releaseObservation.status === 'in_progress' && 'text-amber-300',
                      releaseObservation.status === 'rolled_back' && 'text-red-300',
                      releaseObservation.status === 'unstable' && 'text-red-400'
                    )}>
                      {releaseObservation.status === 'stable'
                        ? '已判稳'
                        : releaseObservation.status === 'in_progress'
                        ? '观测中'
                        : releaseObservation.status === 'rolled_back'
                        ? '已自动回滚'
                        : '不稳定'}
                    </span>
                  </p>
                  <span className="text-xs text-[#d5d5d5]">
                    窗口 {releaseObservation.windowMinutes} 分钟
                  </span>
                </div>
                <p className="text-sm text-white">{releaseObservation.summary}</p>
                <div className="space-y-2">
                  {releaseObservation.checks.map((check) => (
                    <div key={check.id} className="rounded-lg border border-white/10 bg-[#1f2129]/60 px-3 py-2">
                      <p className={cn(
                        'text-sm',
                        check.status === 'passed' && 'text-green-400',
                        check.status === 'warning' && 'text-amber-300',
                        check.status === 'failed' && 'text-red-400'
                      )}>
                        {check.name}
                      </p>
                      <p className="text-xs text-[#d5d5d5] mt-1">{check.detail}</p>
                    </div>
                  ))}
                </div>
                <p className="text-xs text-[#d5d5d5]">
                  {new Date(releaseObservation.startedAt).toLocaleString('zh-CN')}
                  {releaseObservation.completedAt
                    ? ` - ${new Date(releaseObservation.completedAt).toLocaleString('zh-CN')}`
                    : ' - 进行中'}
                </p>
              </div>
            ) : (
              <p className="text-sm text-[#d5d5d5]">当前部署暂无发布后观测记录。</p>
            )}
          </CardContent>
        </Card>
      </div>
      <div ref={ticketBoardRef} className="animate-section scroll-mt-20">
        <Card className="bg-[#474951]/50 border-[#474951]">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-white text-lg flex items-center gap-2">
              <ClipboardCheck className="w-5 h-5 text-[#ff6a3d]" />
              预检处置工单
            </CardTitle>
            <div className="flex items-center gap-2">
              <select
                className="h-8 rounded-md border border-white/15 bg-[#1f2129] px-2 text-xs text-white"
                value={ticketStatusFilter}
                onChange={(event) => setTicketStatusFilter(event.target.value as 'all' | 'open' | 'in_progress' | 'done')}
              >
                <option value="all">全部</option>
                <option value="open">待处理</option>
                <option value="in_progress">处理中</option>
                <option value="done">已完成</option>
              </select>
              <Button
                variant="outline"
                className="border-[#ff6a3d]/50 text-[#ff6a3d] hover:bg-[#ff6a3d]/10"
                onClick={() => void loadPreflightTickets()}
                disabled={loadingPreflightTickets}
              >
                <RefreshCw className={cn('h-4 w-4', loadingPreflightTickets && 'animate-spin')} />
                刷新
              </Button>
              <Button
                variant="outline"
                className="border-white/15 bg-white/5 text-white hover:bg-white/10"
                onClick={() =>
                  setExpandedTicketIds((current) => {
                    const hasExpanded = preflightTickets.some((ticket) => current[ticket.id]);
                    if (hasExpanded) return {};
                    const next: Record<string, boolean> = {};
                    preflightTickets.forEach((ticket) => {
                      next[ticket.id] = true;
                    });
                    return next;
                  })
                }
                disabled={!preflightTickets.length}
              >
                {preflightTickets.some((ticket) => expandedTicketIds[ticket.id]) ? '收起全部' : '展开全部'}
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-4">
              <div className="rounded-lg bg-[#1f2129]/70 p-2 text-xs text-[#d5d5d5]">
                当前筛选总数: <span className="text-white">{preflightTickets.length}</span>
              </div>
              <div className="rounded-lg bg-[#1f2129]/70 p-2 text-xs text-[#d5d5d5]">
                待处理: <span className="text-amber-300">{preflightTickets.filter((ticket) => ticket.status === 'open').length}</span>
              </div>
              <div className="rounded-lg bg-[#1f2129]/70 p-2 text-xs text-[#d5d5d5]">
                处理中: <span className="text-[#9ecbff]">{preflightTickets.filter((ticket) => ticket.status === 'in_progress').length}</span>
              </div>
              <div className="rounded-lg bg-[#1f2129]/70 p-2 text-xs text-[#d5d5d5]">
                已完成: <span className="text-emerald-300">{preflightTickets.filter((ticket) => ticket.status === 'done').length}</span>
              </div>
            </div>
            {ticketSla ? (
              <div className="space-y-2 rounded-xl border border-white/10 bg-[#1f2129]/70 p-3 text-xs text-[#d5d5d5]">
                <div className="grid gap-2 sm:grid-cols-3">
                  <div className="rounded-lg bg-[#1f2129]/70 p-2">
                    总工单: <span className="text-white">{ticketSla.summary.total}</span>
                  </div>
                  <div className="rounded-lg bg-[#1f2129]/70 p-2">
                    逾期: <span className={cn(ticketSla.summary.overdue > 0 ? 'text-amber-300' : 'text-emerald-300')}>{ticketSla.summary.overdue}</span>
                  </div>
                  <div className="rounded-lg bg-[#1f2129]/70 p-2">
                    3日内到期: <span className={cn(ticketSla.summary.dueSoon > 0 ? 'text-amber-300' : 'text-emerald-300')}>{ticketSla.summary.dueSoon}</span>
                  </div>
                </div>
              </div>
            ) : null}
            <div className="space-y-2">
              {preflightTickets.length ? (
                preflightTickets.map((ticket) => (
                  <div key={ticket.id} className="rounded-xl border border-white/10 bg-[#1f2129]/80 p-3 text-xs text-[#d5d5d5]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="space-y-1">
                        <p className="text-white">{ticket.summary}</p>
                        <p>步骤: {ticket.stepName}</p>
                        <p>负责人: {ticket.assignee} · 截止: {ticket.dueDate || '未设置'}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span
                          className={cn(
                            'rounded border px-2 py-1 text-[11px]',
                            ticket.status === 'done' && 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
                            ticket.status === 'in_progress' && 'border-blue-500/40 bg-blue-500/10 text-[#9ecbff]',
                            ticket.status === 'open' && 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                          )}
                        >
                          {ticket.status === 'open' ? '待处理' : ticket.status === 'in_progress' ? '处理中' : '已完成'}
                        </span>
                        <Button
                          variant="outline"
                          className="border-white/15 bg-white/5 text-white hover:bg-white/10"
                          onClick={() => toggleTicketExpanded(ticket.id)}
                        >
                          {expandedTicketIds[ticket.id] ? '收起详情' : '展开详情'}
                        </Button>
                      </div>
                    </div>
                    {expandedTicketIds[ticket.id] ? (
                      <>
                        <div className="mt-2 flex flex-wrap gap-2">
                          <Button
                            variant="outline"
                            className="border-white/15 bg-white/5 text-white hover:bg-white/10"
                            onClick={() => void updateTicketStatus(ticket.id, 'open')}
                            disabled={!canOperate || updatingTicketId === ticket.id}
                          >
                            置为待处理
                          </Button>
                          <Button
                            variant="outline"
                            className="border-white/15 bg-white/5 text-white hover:bg-white/10"
                            onClick={() => void updateTicketStatus(ticket.id, 'in_progress')}
                            disabled={!canOperate || updatingTicketId === ticket.id}
                          >
                            置为处理中
                          </Button>
                          <Button
                            variant="outline"
                            className="border-emerald-500/40 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20"
                            onClick={() => void updateTicketStatus(ticket.id, 'done')}
                            disabled={!canOperate || updatingTicketId === ticket.id}
                          >
                            标记完成
                          </Button>
                        </div>
                        <div className="mt-3 space-y-2 rounded-lg border border-white/10 bg-[#1f2129]/70 p-2">
                          <p className="text-[11px] text-white">最近操作</p>
                          {ticket.activities.slice(0, 3).map((activity) => (
                            <div key={activity.id} className="rounded-md border border-white/10 bg-[#1f2129]/70 p-2 text-[11px]">
                              <p className="text-[#d5d5d5]">
                                {new Date(activity.createdAt).toLocaleString('zh-CN')} · {activity.operator.name}
                              </p>
                              <p className="mt-1 text-white">
                                {activity.action === 'created'
                                  ? '创建工单'
                                  : activity.action === 'status_changed'
                                  ? `状态变更 ${activity.fromStatus} -> ${activity.toStatus}`
                                  : '添加评论'}
                              </p>
                              {activity.comment ? <p className="mt-1 text-[#d5d5d5]">{activity.comment}</p> : null}
                            </div>
                          ))}
                          <div className="flex items-center gap-2">
                            <input
                              className="h-8 flex-1 rounded-md border border-white/15 bg-[#1f2129] px-2 text-[11px] text-white"
                              placeholder="追加评论"
                              value={ticketCommentInputs[ticket.id] || ''}
                              disabled={!canOperate}
                              onChange={(event) =>
                                setTicketCommentInputs((current) => ({
                                  ...current,
                                  [ticket.id]: event.target.value,
                                }))
                              }
                            />
                            <Button
                              variant="outline"
                              className="h-8 border-white/15 bg-white/5 px-2 text-[11px] text-white hover:bg-white/10"
                              onClick={() => void addTicketComment(ticket.id)}
                              disabled={!canOperate || commentingTicketId === ticket.id}
                            >
                              提交评论
                            </Button>
                          </div>
                        </div>
                      </>
                    ) : null}
                  </div>
                ))
              ) : (
                <div className="rounded-xl border border-dashed border-white/10 bg-[#1f2129]/50 p-3 text-xs text-[#d5d5d5]">
                  {loadingPreflightTickets ? '正在加载整改工单...' : '当前筛选条件下暂无整改工单。'}
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
      <div className="animate-section">
        <Card className="bg-[#474951]/50 border-[#474951]">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-white text-lg">摘要校验审计</CardTitle>
            <Button
              size="sm"
              variant="outline"
              className="border-[#ff6a3d]/50 text-[#ff6a3d] hover:bg-[#ff6a3d]/10"
              onClick={() => void handleExportDigestAudits()}
              disabled={auditDigestExporting || !selectedDeployment}
            >
              {auditDigestExporting ? '导出中...' : '导出 CSV'}
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <select
                value={auditDigestResultFilter}
                onChange={(event) => setAuditDigestResultFilter(event.target.value as typeof auditDigestResultFilter)}
                className="rounded-lg border border-white/10 bg-[#1f2129] px-3 py-2 text-sm text-[#d5d5d5]"
              >
                <option value="all">全部结果</option>
                <option value="passed">通过</option>
                <option value="failed">不一致</option>
                <option value="missing_digest">缺少摘要</option>
                <option value="error">校验异常</option>
              </select>
              <input
                value={auditDigestTaskIdFilter}
                onChange={(event) => setAuditDigestTaskIdFilter(event.target.value)}
                placeholder="按任务ID筛选"
                className="rounded-lg border border-white/10 bg-[#1f2129] px-3 py-2 text-sm text-[#d5d5d5] placeholder:text-[#7d8088]"
              />
              <input
                value={auditDigestOperatorFilter}
                onChange={(event) => setAuditDigestOperatorFilter(event.target.value)}
                placeholder="按操作者筛选"
                className="rounded-lg border border-white/10 bg-[#1f2129] px-3 py-2 text-sm text-[#d5d5d5] placeholder:text-[#7d8088]"
              />
            </div>
            {auditDigestLoading ? (
              <p className="text-sm text-[#d5d5d5]">正在加载摘要校验审计...</p>
            ) : auditDigestVerifications.length > 0 ? (
              <div className="space-y-2">
                {auditDigestVerifications.map((item) => (
                  <div key={item.id} className="rounded-lg border border-white/10 bg-[#1f2129]/60 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-white text-sm">任务 {item.taskId}</p>
                      <span className="text-xs text-[#d5d5d5]">{new Date(item.timestamp).toLocaleString('zh-CN')}</span>
                    </div>
                    <p className="mt-1 text-xs text-[#d5d5d5]">
                      {item.namespace} · {item.operatorName} · 结果{' '}
                      <span
                        className={cn(
                          item.result === 'passed' && 'text-green-400',
                          item.result === 'failed' && 'text-amber-300',
                          item.result === 'missing_digest' && 'text-amber-300',
                          item.result === 'error' && 'text-red-400'
                        )}
                      >
                        {item.result === 'passed'
                          ? '通过'
                          : item.result === 'failed'
                          ? '不一致'
                          : item.result === 'missing_digest'
                          ? '缺少摘要'
                          : '异常'}
                      </span>
                    </p>
                    <p className="mt-1 text-sm text-[#d5d5d5]">{item.detail}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-[#d5d5d5]">当前筛选条件下暂无摘要校验记录。</p>
            )}
          </CardContent>
        </Card>
      </div>
      <div className="animate-section">
        <Card className="bg-[#474951]/50 border-[#474951]">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-white text-lg">联动动作审计</CardTitle>
            <Button
              size="sm"
              variant="outline"
              className="border-[#ff6a3d]/50 text-[#ff6a3d] hover:bg-[#ff6a3d]/10"
              onClick={() => void handleExportOpsAudits()}
              disabled={opsAuditExporting || !selectedDeployment}
            >
              {opsAuditExporting ? '导出中...' : '导出 CSV'}
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <select
                value={opsAuditActionFilter}
                onChange={(event) => setOpsAuditActionFilter(event.target.value as typeof opsAuditActionFilter)}
                className="rounded-lg border border-white/10 bg-[#1f2129] px-3 py-2 text-sm text-[#d5d5d5]"
              >
                <option value="all">全部动作</option>
                <option value="restart">重启</option>
                <option value="stop">停止</option>
                <option value="rollback">回滚</option>
              </select>
              <input
                value={opsAuditOperatorFilter}
                onChange={(event) => setOpsAuditOperatorFilter(event.target.value)}
                placeholder="按操作者筛选"
                className="rounded-lg border border-white/10 bg-[#1f2129] px-3 py-2 text-sm text-[#d5d5d5] placeholder:text-[#7d8088]"
              />
            </div>
            {opsAuditsLoading ? (
              <p className="text-sm text-[#d5d5d5]">正在加载审计记录...</p>
            ) : opsAudits.length > 0 ? (
              <div className="space-y-2">
                {opsAudits.map((item) => (
                  <div key={item.id} className="rounded-lg border border-white/10 bg-[#1f2129]/60 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-white text-sm">
                        {item.actionType === 'restart' ? '重启' : item.actionType === 'stop' ? '停止' : '回滚'}
                        {' · '}
                        {item.deploymentName}
                      </p>
                      <span className="text-xs text-[#d5d5d5]">{new Date(item.timestamp).toLocaleString('zh-CN')}</span>
                    </div>
                    <p className="mt-1 text-xs text-[#d5d5d5]">
                      {item.namespace} · {item.operatorName} · 来源 {item.source}
                    </p>
                    <p className="mt-1 text-sm text-[#d5d5d5]">{item.detail}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-[#d5d5d5]">当前筛选条件下暂无联动审计记录。</p>
            )}
          </CardContent>
        </Card>
      </div>
      <div className="animate-section">
        <Card className="bg-[#474951]/50 border-[#474951]">
          <CardHeader>
            <CardTitle className="text-white text-lg flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-amber-300" />
              异常阈值联动
            </CardTitle>
          </CardHeader>
          <CardContent>
            {anomalyLoading ? (
              <p className="text-sm text-[#d5d5d5]">正在评估异常阈值...</p>
            ) : anomalyReport ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-sm text-[#d5d5d5]">
                    风险等级:
                    <span className={cn(
                      'ml-2 font-medium',
                      anomalyReport.level === 'normal' && 'text-green-400',
                      anomalyReport.level === 'warning' && 'text-amber-300',
                      anomalyReport.level === 'critical' && 'text-red-400'
                    )}>
                      {anomalyReport.level === 'normal' ? '正常' : anomalyReport.level === 'warning' ? '预警' : '严重'}
                    </span>
                  </p>
                  <span className="text-xs text-[#d5d5d5]">评分 {anomalyReport.score}/100</span>
                </div>
                <div className="space-y-2">
                  {anomalyReport.checks.map((check) => (
                    <div key={check.id} className="rounded-lg border border-white/10 bg-[#1f2129]/60 px-3 py-2">
                      <p className={cn(
                        'text-sm',
                        check.status === 'passed' && 'text-green-400',
                        check.status === 'warning' && 'text-amber-300',
                        check.status === 'failed' && 'text-red-400'
                      )}>
                        {check.name}
                      </p>
                      <p className="text-xs text-[#d5d5d5] mt-1">{check.detail}</p>
                    </div>
                  ))}
                </div>
                {anomalyReport.suggestedActions.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {anomalyReport.suggestedActions.map((item) => (
                      <Button
                        key={`${item.action}-${item.reason}`}
                        size="sm"
                        variant="outline"
                        className={cn(
                          'border-white/20',
                          item.priority === 'high' ? 'text-red-300 border-red-400/40 hover:bg-red-500/10' : 'text-amber-200'
                        )}
                        onClick={() => void handleAnomalySuggestedAction(item.action)}
                        disabled={Boolean(anomalyActionLoading) || !canOperate}
                      >
                        {anomalyActionLoading === item.action ? '执行中...' : `建议执行: ${
                          item.action === 'restart' ? '重启' : item.action === 'stop' ? '停止' : '回滚'
                        }`}
                      </Button>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-green-400">当前未触发联动处置建议。</p>
                )}
              </div>
            ) : (
              <p className="text-sm text-[#d5d5d5]">当前部署暂无异常评估结果。</p>
            )}
          </CardContent>
        </Card>
      </div>
      <div className="animate-section">
        <Card className="bg-[#474951]/50 border-[#474951]">
          <CardHeader>
            <CardTitle className="text-white text-lg flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-red-400" />
              发布异常聚合
            </CardTitle>
          </CardHeader>
          <CardContent>
            {releaseRollbackAlertsLoading ? (
              <p className="text-sm text-[#d5d5d5]">正在加载异常聚合...</p>
            ) : releaseRollbackAlerts.length > 0 ? (
              <div className="space-y-2">
                {releaseRollbackAlerts.map((item) => (
                  <div key={item.deploymentId} className="rounded-lg border border-white/10 bg-[#1f2129]/60 p-3">
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-white font-medium">{item.deploymentName}</p>
                      <span className={cn(
                        'text-xs',
                        item.severity === 'critical' ? 'text-red-400' : 'text-amber-300'
                      )}>
                        {item.severity === 'critical' ? '高优先级' : '关注'}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#d5d5d5]">
                      {item.namespace} · 异常 {item.totalCount} 次 · 最近 {new Date(item.lastOccurredAt).toLocaleString('zh-CN')}
                    </p>
                    <p className="mt-1 text-sm text-[#d5d5d5]">{item.latestAction}: {item.latestDetail}</p>
                    <div className="mt-2 flex items-center justify-between gap-3">
                      <p className="text-xs text-[#d5d5d5]">{item.suggestion}</p>
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-[#ff6a3d]/50 text-[#ff6a3d] hover:bg-[#ff6a3d]/10"
                        onClick={() => setSelectedDeployment(item.deploymentId)}
                      >
                        定位部署
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-[#d5d5d5]">最近暂无回滚或判稳失败异常。</p>
            )}
          </CardContent>
        </Card>
      </div>
      <div className="animate-section grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          title="CPU 使用率"
          value={currentMetrics ? Math.round((currentMetrics.cpu.usage / currentMetrics.cpu.limit) * 100).toString() : '0'}
          unit="%"
          icon={Cpu}
          trend={5.2}
          color="bg-blue-500"
        />
        <MetricCard
          title="内存使用"
          value={currentMetrics ? Math.round((currentMetrics.memory.usage / currentMetrics.memory.limit) * 100).toString() : '0'}
          unit="%"
          icon={MemoryStick}
          trend={-2.1}
          color="bg-purple-500"
        />
        <MetricCard
          title="网络入口"
          value={currentMetrics ? currentMetrics.network.ingress.toFixed(1) : '0'}
          unit="MB/s"
          icon={Activity}
          trend={12.5}
          color="bg-green-500"
        />
        <MetricCard
          title="运行 Pod"
          value={currentDeployment ? `${currentDeployment.availableReplicas}/${currentDeployment.replicas}` : '0/0'}
          unit="个"
          icon={Box}
          trend={0}
          color="bg-[#ff6a3d]"
        />
      </div>

      {/* Charts */}
      <Tabs defaultValue="cpu" className="animate-section">
        <TabsList className="bg-[#1f2129] border border-[#474951]">
          <TabsTrigger value="cpu" className="data-[state=active]:bg-[#ff6a3d]">
            <Cpu className="w-4 h-4 mr-2" />
            CPU
          </TabsTrigger>
          <TabsTrigger value="memory" className="data-[state=active]:bg-[#ff6a3d]">
            <MemoryStick className="w-4 h-4 mr-2" />
            内存
          </TabsTrigger>
          <TabsTrigger value="network" className="data-[state=active]:bg-[#ff6a3d]">
            <Activity className="w-4 h-4 mr-2" />
            网络
          </TabsTrigger>
        </TabsList>

        <TabsContent value="cpu">
          <Card className="bg-[#474951]/50 border-[#474951]">
            <CardHeader>
              <CardTitle className="text-white text-lg">CPU 使用趋势</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={cpuData}>
                    <defs>
                      <linearGradient id="cpuGradient2" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3} />
                        <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#474951" />
                    <XAxis dataKey="time" stroke="#d5d5d5" fontSize={12} />
                    <YAxis stroke="#d5d5d5" fontSize={12} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#1f2129',
                        border: '1px solid #474951',
                        borderRadius: '8px',
                      }}
                      labelStyle={{ color: '#fff' }}
                    />
                    <Area
                      type="monotone"
                      dataKey="value"
                      stroke="#3b82f6"
                      fillOpacity={1}
                      fill="url(#cpuGradient2)"
                      name="CPU (%)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="memory">
          <Card className="bg-[#474951]/50 border-[#474951]">
            <CardHeader>
              <CardTitle className="text-white text-lg">内存使用趋势</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={memoryData}>
                    <defs>
                      <linearGradient id="memoryGradient2" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.3} />
                        <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#474951" />
                    <XAxis dataKey="time" stroke="#d5d5d5" fontSize={12} />
                    <YAxis stroke="#d5d5d5" fontSize={12} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#1f2129',
                        border: '1px solid #474951',
                        borderRadius: '8px',
                      }}
                      labelStyle={{ color: '#fff' }}
                    />
                    <Area
                      type="monotone"
                      dataKey="value"
                      stroke="#8b5cf6"
                      fillOpacity={1}
                      fill="url(#memoryGradient2)"
                      name="内存 (%)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="network">
          <Card className="bg-[#474951]/50 border-[#474951]">
            <CardHeader>
              <CardTitle className="text-white text-lg">网络流量趋势</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={networkData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#474951" />
                    <XAxis dataKey="time" stroke="#d5d5d5" fontSize={12} />
                    <YAxis stroke="#d5d5d5" fontSize={12} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#1f2129',
                        border: '1px solid #474951',
                        borderRadius: '8px',
                      }}
                      labelStyle={{ color: '#fff' }}
                    />
                    <Line
                      type="monotone"
                      dataKey="value"
                      stroke="#10b981"
                      strokeWidth={2}
                      dot={{ fill: '#10b981', strokeWidth: 2 }}
                      name="网络 (MB/s)"
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Pod Status */}
      <div className="animate-section">
        <Card className="bg-[#474951]/50 border-[#474951]">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-white text-lg">Pod 状态</CardTitle>
            <div className="flex gap-2">
              {currentDeployment?.status === 'running' && (
                <Button
                  size="sm"
                  variant="outline"
                  className="border-yellow-500 text-yellow-500 hover:bg-yellow-500/10"
                  onClick={() => handleStop(currentDeployment.id)}
                  disabled={!canOperate}
                >
                  <Square className="w-4 h-4 mr-1" />
                  停止
                </Button>
              )}
              {(currentDeployment?.status === 'stopped' || currentDeployment?.status === 'failed') && (
                <Button
                  size="sm"
                  variant="outline"
                  className="border-green-500 text-green-500 hover:bg-green-500/10"
                  onClick={() => handleRestart(currentDeployment.id)}
                  disabled={!canOperate}
                >
                  <Play className="w-4 h-4 mr-1" />
                  启动
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="border-[#ff6a3d] text-[#ff6a3d] hover:bg-[#ff6a3d]/10"
                onClick={() => currentDeployment && handleRestart(currentDeployment.id)}
                disabled={!canOperate}
              >
                <RotateCcw className="w-4 h-4 mr-1" />
                重启
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {currentMetrics?.pods.map((pod) => (
                <PodStatusRow
                  key={pod.name}
                  pod={pod}
                  canOperate={canOperate}
                  onToggleLogs={handleTogglePodLog}
                  logState={podLogs[pod.name]}
                />
              ))}
              {!currentMetrics?.pods.length && (
                <div className="text-center py-8 text-[#d5d5d5]">
                  <Box className="w-12 h-12 mx-auto mb-3 opacity-50" />
                  <p>暂无运行中的 Pod</p>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Alerts */}
      <div className="animate-section">
        <Card className="bg-[#474951]/50 border-[#474951]">
          <CardHeader>
            <CardTitle className="text-white text-lg flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-yellow-500" />
              告警信息
            </CardTitle>
          </CardHeader>
          <CardContent>
              <div className="space-y-3">
              {notifications.slice(0, 3).map((notification) => (
                <div
                  key={notification.id}
                  className={cn(
                    'flex items-center gap-3 p-3 rounded-lg border',
                    notification.type === 'warning'
                      ? 'bg-yellow-500/10 border-yellow-500/30'
                      : notification.type === 'success'
                      ? 'bg-green-500/10 border-green-500/30'
                      : 'bg-blue-500/10 border-blue-500/30'
                  )}
                >
                  {notification.type === 'warning' ? (
                    <AlertTriangle className="w-5 h-5 text-yellow-500 flex-shrink-0" />
                  ) : (
                    <Check className="w-5 h-5 text-green-500 flex-shrink-0" />
                  )}
                  <div className="flex-1">
                    <p className="text-white font-medium">{notification.title}</p>
                    <p className="text-[#d5d5d5] text-sm">{notification.message}</p>
                  </div>
                  <span className="text-[#d5d5d5] text-xs">
                    {new Date(notification.timestamp).toLocaleString('zh-CN')}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
