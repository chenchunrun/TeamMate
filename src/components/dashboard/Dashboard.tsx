import { useStore } from '@/hooks/useStore';
import { cn } from '@/lib/utils';
import { api } from '@/lib/api';
import type { AuditDigestGovernanceAlert, PlatformPreflightTicketSlaReport, PlatformRollbackApprovalSlaReport } from '@/types';
import {
  Container,
  Rocket,
  Box,
  Users,
  Activity,
  AlertTriangle,
  Siren,
  TrendingUp,
  TrendingDown,
  Clock,
  CheckCircle2,
  RotateCcw,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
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

interface StatCardProps {
  title: string;
  value: number | string;
  icon: React.ElementType;
  trend?: { value: number; positive: boolean };
  color: string;
  delay: number;
}

function StatCard({ title, value, icon: Icon, trend, color, delay }: StatCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (cardRef.current) {
      gsap.fromTo(
        cardRef.current,
        { opacity: 0, y: 30 },
        {
          opacity: 1,
          y: 0,
          duration: 0.6,
          delay,
          ease: 'power3.out',
        }
      );
    }
  }, [delay]);

  return (
    <Card
      ref={cardRef}
      className="bg-[#474951]/50 border-[#474951] hover:border-[#ff6a3d]/50 transition-all duration-300 card-hover"
    >
      <CardContent className="p-6">
        <div className="flex items-start justify-between">
          <div>
            <p className="text-[#d5d5d5] text-sm">{title}</p>
            <h3 className="text-3xl font-bold text-white mt-2">{value}</h3>
            {trend && (
              <div className="flex items-center gap-1 mt-2">
                {trend.positive ? (
                  <TrendingUp className="w-4 h-4 text-green-500" />
                ) : (
                  <TrendingDown className="w-4 h-4 text-red-500" />
                )}
                <span
                  className={cn(
                    'text-sm',
                    trend.positive ? 'text-green-500' : 'text-red-500'
                  )}
                >
                  {trend.positive ? '+' : ''}{trend.value}%
                </span>
                <span className="text-[#d5d5d5] text-sm">较上周</span>
              </div>
            )}
          </div>
          <div
            className={cn(
              'w-12 h-12 rounded-xl flex items-center justify-center',
              color
            )}
          >
            <Icon className="w-6 h-6 text-white" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// Mock chart data
const resourceData = [
  { time: '00:00', cpu: 45, memory: 62 },
  { time: '04:00', cpu: 38, memory: 58 },
  { time: '08:00', cpu: 52, memory: 65 },
  { time: '12:00', cpu: 68, memory: 72 },
  { time: '16:00', cpu: 75, memory: 78 },
  { time: '20:00', cpu: 58, memory: 68 },
  { time: '24:00', cpu: 48, memory: 63 },
];

const deploymentData = [
  { time: '周一', deployments: 12 },
  { time: '周二', deployments: 18 },
  { time: '周三', deployments: 15 },
  { time: '周四', deployments: 22 },
  { time: '周五', deployments: 28 },
  { time: '周六', deployments: 8 },
  { time: '周日', deployments: 5 },
];

export function Dashboard() {
  const {
    dashboardStats,
    activityLogs,
    k8sCluster,
    setActiveModule,
    setDeploymentStatusFilter,
    setFocusedPlatformRollbackApprovalId,
  } = useStore();
  const sectionRef = useRef<HTMLDivElement>(null);
  const [ticketSla, setTicketSla] = useState<PlatformPreflightTicketSlaReport | null>(null);
  const [rollbackApprovalSla, setRollbackApprovalSla] = useState<PlatformRollbackApprovalSlaReport | null>(null);
  const [digestAlerts, setDigestAlerts] = useState<AuditDigestGovernanceAlert[]>([]);
  const [digestAlertsLoading, setDigestAlertsLoading] = useState(false);
  const [digestAlertActionId, setDigestAlertActionId] = useState<string | null>(null);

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
    let mounted = true;
    const loadTicketSla = async () => {
      try {
        const report = await api.getPlatformPreflightTicketSla();
        if (mounted) {
          setTicketSla(report);
        }
      } catch {
        if (mounted) {
          setTicketSla(null);
        }
      }
    };
    void loadTicketSla();
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    const loadRollbackApprovalSla = async () => {
      try {
        const report = await api.getPlatformRollbackApprovalSla();
        if (mounted) {
          setRollbackApprovalSla(report);
        }
      } catch {
        if (mounted) {
          setRollbackApprovalSla(null);
        }
      }
    };
    void loadRollbackApprovalSla();
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    setDigestAlertsLoading(true);
    api.getAuditDigestGovernanceAlerts({ status: 'all', limit: 6 }).then((items) => {
      if (!mounted) return;
      setDigestAlerts(items);
    }).catch(() => {
      if (!mounted) return;
      setDigestAlerts([]);
    }).finally(() => {
      if (!mounted) return;
      setDigestAlertsLoading(false);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const getActivityIcon = (type: string) => {
    switch (type) {
      case 'success':
        return <div className="w-2 h-2 rounded-full bg-green-500" />;
      case 'warning':
        return <div className="w-2 h-2 rounded-full bg-yellow-500" />;
      case 'error':
        return <div className="w-2 h-2 rounded-full bg-red-500" />;
      default:
        return <div className="w-2 h-2 rounded-full bg-blue-500" />;
    }
  };

  const getActivityColor = (action: string) => {
    if (action.includes('推送')) return 'text-blue-400';
    if (action.includes('部署')) return 'text-green-400';
    if (action.includes('删除')) return 'text-red-400';
    if (action.includes('停止')) return 'text-yellow-400';
    return 'text-[#d5d5d5]';
  };

  const openDeploymentAlerts = (filter: 'pending' | 'failed' | 'warning') => {
    setDeploymentStatusFilter(filter);
    setActiveModule('deployments');
  };

  const openPlatformTickets = () => {
    setActiveModule('platform');
  };

  const openPlatformRollbackApproval = (approvalId?: string) => {
    setFocusedPlatformRollbackApprovalId(approvalId || null);
    setActiveModule('platform');
  };

  const openDigestGovernance = () => {
    setActiveModule('monitor');
  };

  const handleDigestAlert = async (alert: AuditDigestGovernanceAlert) => {
    try {
      setDigestAlertActionId(alert.id);
      const updated =
        alert.status === 'open'
          ? await api.handleAuditDigestGovernanceAlert(alert.id)
          : await api.reopenAuditDigestGovernanceAlert(alert.id);
      setDigestAlerts((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      const refreshed = await api.getDashboard();
      useStore.getState().setDashboardStats(refreshed);
    } finally {
      setDigestAlertActionId(null);
    }
  };

  return (
    <div ref={sectionRef} className="p-6 space-y-6">
      {/* Page Title */}
      <div className="animate-section">
        <h1 className="text-2xl font-bold text-white">仪表盘</h1>
        <p className="text-[#d5d5d5] mt-1">概览平台运行状态与关键指标</p>
      </div>

      {/* System Health */}
      <div className="animate-section">
        <div
          className={cn(
            'flex items-center gap-3 px-4 py-3 rounded-xl border',
            dashboardStats.systemHealth.status === 'healthy'
              ? 'bg-green-500/10 border-green-500/30'
              : dashboardStats.systemHealth.status === 'warning'
              ? 'bg-yellow-500/10 border-yellow-500/30'
              : 'bg-red-500/10 border-red-500/30'
          )}
        >
          <Activity
            className={cn(
              'w-5 h-5',
              dashboardStats.systemHealth.status === 'healthy'
                ? 'text-green-500'
                : dashboardStats.systemHealth.status === 'warning'
                ? 'text-yellow-500'
                : 'text-red-500'
            )}
          />
          <span className="text-white font-medium">
            {dashboardStats.systemHealth.message}
          </span>
          <Badge
            variant="outline"
            className={cn(
              'ml-auto',
              dashboardStats.systemHealth.status === 'healthy'
                ? 'border-green-500 text-green-500'
                : dashboardStats.systemHealth.status === 'warning'
                ? 'border-yellow-500 text-yellow-500'
                : 'border-red-500 text-red-500'
            )}
          >
            {dashboardStats.systemHealth.status === 'healthy'
              ? '健康'
              : dashboardStats.systemHealth.status === 'warning'
              ? '警告'
              : '严重'}
          </Badge>
        </div>
      </div>

      {/* Stats Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title="镜像总数"
          value={dashboardStats.totalImages}
          icon={Container}
          trend={{ value: 12, positive: true }}
          color="bg-blue-500"
          delay={0.1}
        />
        <StatCard
          title="部署应用"
          value={dashboardStats.totalDeployments}
          icon={Rocket}
          trend={{ value: 8, positive: true }}
          color="bg-green-500"
          delay={0.2}
        />
        <StatCard
          title="运行 Pod"
          value={dashboardStats.runningPods}
          icon={Box}
          trend={{ value: 5, positive: true }}
          color="bg-purple-500"
          delay={0.3}
        />
        <StatCard
          title="团队成员"
          value={dashboardStats.totalUsers}
          icon={Users}
          color="bg-[#ff6a3d]"
          delay={0.4}
        />
      </div>

      {/* Preflight SLA Alerts */}
      <Card className="animate-section bg-[#474951]/50 border-[#474951]">
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <div>
            <CardTitle className="text-white text-lg">整改工单 SLA</CardTitle>
            <p className="mt-1 text-sm text-[#d5d5d5]">预检失败项工单逾期与临期风险</p>
          </div>
          <button
            onClick={openPlatformTickets}
            className="rounded-lg border border-[#ff6a3d]/40 bg-[#ff6a3d]/10 px-3 py-1.5 text-xs text-[#ffb49e] hover:bg-[#ff6a3d]/20"
          >
            前往工单看板
          </button>
        </CardHeader>
        <CardContent className="space-y-3">
          {ticketSla ? (
            <>
              <div className="grid gap-3 md:grid-cols-3">
                <button
                  onClick={openPlatformTickets}
                  className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-left"
                >
                  <div className="flex items-center gap-2 text-amber-300">
                    <AlertTriangle className="h-4 w-4" />
                    逾期工单
                  </div>
                  <p className="mt-2 text-2xl font-semibold text-white">{ticketSla.summary.overdue}</p>
                </button>
                <button
                  onClick={openPlatformTickets}
                  className="rounded-xl border border-yellow-500/30 bg-yellow-500/10 p-3 text-left"
                >
                  <div className="flex items-center gap-2 text-yellow-300">
                    <Clock className="h-4 w-4" />
                    3日内到期
                  </div>
                  <p className="mt-2 text-2xl font-semibold text-white">{ticketSla.summary.dueSoon}</p>
                </button>
                <div className="rounded-xl border border-white/10 bg-[#1f2129]/80 p-3 text-sm text-[#d5d5d5]">
                  <p className="text-white">高风险负责人</p>
                  {ticketSla.byAssignee.length ? (
                    <p className="mt-2">
                      {ticketSla.byAssignee[0].assignee} · 逾期 {ticketSla.byAssignee[0].overdue}
                    </p>
                  ) : (
                    <p className="mt-2 text-emerald-300">暂无风险</p>
                  )}
                </div>
              </div>
              {ticketSla.topOverdue.length ? (
                <div className="rounded-xl border border-white/10 bg-[#1f2129]/80 p-3 text-sm text-[#d5d5d5]">
                  <p className="text-white">最久逾期：{ticketSla.topOverdue[0].summary}</p>
                  <p className="mt-1">负责人 {ticketSla.topOverdue[0].assignee} · 逾期 {ticketSla.topOverdue[0].overdueDays} 天</p>
                </div>
              ) : null}
            </>
          ) : (
            <div className="rounded-xl border border-dashed border-white/10 bg-[#1f2129]/50 p-3 text-sm text-[#d5d5d5]">
              暂无工单 SLA 数据。
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="animate-section bg-[#474951]/50 border-[#474951]">
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <div>
            <CardTitle className="text-white text-lg">回滚审批 SLA</CardTitle>
            <p className="mt-1 text-sm text-[#d5d5d5]">平台配置回滚审批单处理时效</p>
          </div>
          <button
            onClick={() => openPlatformRollbackApproval()}
            className="rounded-lg border border-[#ff6a3d]/40 bg-[#ff6a3d]/10 px-3 py-1.5 text-xs text-[#ffb49e] hover:bg-[#ff6a3d]/20"
          >
            前往审批看板
          </button>
        </CardHeader>
        <CardContent className="space-y-3">
          {rollbackApprovalSla ? (
            <>
              <div className="grid gap-3 md:grid-cols-4">
                <button
                  onClick={() => openPlatformRollbackApproval()}
                  className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-left"
                >
                  <div className="flex items-center gap-2 text-rose-300">
                    <Siren className="h-4 w-4" />
                    严重超时
                  </div>
                  <p className="mt-2 text-2xl font-semibold text-white">{rollbackApprovalSla.summary.criticalOverdue}</p>
                </button>
                <button
                  onClick={() => openPlatformRollbackApproval()}
                  className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-left"
                >
                  <div className="flex items-center gap-2 text-red-300">
                    <AlertTriangle className="h-4 w-4" />
                    超时待审批
                  </div>
                  <p className="mt-2 text-2xl font-semibold text-white">{rollbackApprovalSla.summary.overdue}</p>
                </button>
                <button
                  onClick={() => openPlatformRollbackApproval()}
                  className="rounded-xl border border-yellow-500/30 bg-yellow-500/10 p-3 text-left"
                >
                  <div className="flex items-center gap-2 text-yellow-300">
                    <Clock className="h-4 w-4" />
                    即将超时
                  </div>
                  <p className="mt-2 text-2xl font-semibold text-white">{rollbackApprovalSla.summary.dueSoon}</p>
                </button>
                <div className="rounded-xl border border-white/10 bg-[#1f2129]/80 p-3 text-sm text-[#d5d5d5]">
                  <p className="text-white">当前待审批</p>
                  <p className="mt-2 text-2xl font-semibold text-white">{rollbackApprovalSla.summary.pending}</p>
                  <p className="mt-2 text-xs text-[#d5d5d5]">
                    SLA {rollbackApprovalSla.thresholds.overdueMinutes} 分钟
                  </p>
                </div>
              </div>
              {rollbackApprovalSla.topOverdue.length ? (
                <div className="rounded-xl border border-white/10 bg-[#1f2129]/80 p-3 text-sm text-[#d5d5d5]">
                  <p className="text-white">超时最长审批单</p>
                  <div className="mt-2 space-y-2">
                    {rollbackApprovalSla.topOverdue.slice(0, 3).map((item) => (
                      <button
                        key={item.id}
                        onClick={() => openPlatformRollbackApproval(item.id)}
                        className="w-full rounded-lg border border-white/10 bg-[#0f1117]/80 px-3 py-2 text-left hover:bg-[#0f1117]"
                      >
                        <p className="text-white">
                          {item.id} · 目标版本 {item.recordId}
                        </p>
                        <p className="mt-1 text-xs text-[#d5d5d5]">
                          申请人 {item.requestedBy.name} · 已等待 {item.elapsedMinutes} 分钟
                        </p>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-white/10 bg-[#1f2129]/50 p-3 text-sm text-emerald-300">
                  暂无超时审批单。
                </div>
              )}
            </>
          ) : (
            <div className="rounded-xl border border-dashed border-white/10 bg-[#1f2129]/50 p-3 text-sm text-[#d5d5d5]">
              暂无回滚审批 SLA 数据。
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="animate-section bg-[#474951]/50 border-[#474951]">
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <div>
            <CardTitle className="text-white text-lg">待处理告警</CardTitle>
            <p className="mt-1 text-sm text-[#d5d5d5]">汇总部署等待、失败与最新 Warning 事件</p>
          </div>
          <div className="flex items-center gap-2 rounded-full border border-[#ff6a3d]/30 bg-[#ff6a3d]/10 px-3 py-1 text-sm text-[#ffb093]">
            <Siren className="w-4 h-4" />
            共 {dashboardStats.alerts.pendingDeployments + dashboardStats.alerts.failedDeployments + dashboardStats.alerts.warningEvents} 项
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <button
              type="button"
              onClick={() => openDeploymentAlerts('pending')}
              className="rounded-2xl border border-yellow-500/20 bg-yellow-500/10 p-4 text-left transition-colors hover:bg-yellow-500/15"
            >
              <div className="flex items-center justify-between">
                <span className="text-sm text-yellow-200">待调度部署</span>
                <Clock className="w-4 h-4 text-yellow-400" />
              </div>
              <div className="mt-3 text-3xl font-bold text-white">
                {dashboardStats.alerts.pendingDeployments}
              </div>
              <p className="mt-2 text-xs text-yellow-100/80">等待资源、镜像拉取或副本就绪</p>
            </button>

            <button
              type="button"
              onClick={() => openDeploymentAlerts('failed')}
              className="rounded-2xl border border-red-500/20 bg-red-500/10 p-4 text-left transition-colors hover:bg-red-500/15"
            >
              <div className="flex items-center justify-between">
                <span className="text-sm text-red-200">失败部署</span>
                <AlertTriangle className="w-4 h-4 text-red-400" />
              </div>
              <div className="mt-3 text-3xl font-bold text-white">
                {dashboardStats.alerts.failedDeployments}
              </div>
              <p className="mt-2 text-xs text-red-100/80">需要优先查看事件与容器日志</p>
            </button>

            <button
              type="button"
              onClick={() => openDeploymentAlerts('warning')}
              className="rounded-2xl border border-[#ff6a3d]/20 bg-[#ff6a3d]/10 p-4 text-left transition-colors hover:bg-[#ff6a3d]/15"
            >
              <div className="flex items-center justify-between">
                <span className="text-sm text-[#ffd2c4]">Warning 事件</span>
                <Siren className="w-4 h-4 text-[#ff6a3d]" />
              </div>
              <div className="mt-3 text-3xl font-bold text-white">
                {dashboardStats.alerts.warningEvents}
              </div>
              <p className="mt-2 text-xs text-[#ffd2c4]/80">来自 Deployment 与相关 Pod 的最近告警</p>
            </button>
          </div>
        </CardContent>
      </Card>

      <Card className="animate-section bg-[#474951]/50 border-[#474951]">
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <div>
            <CardTitle className="text-white text-lg">审计摘要治理</CardTitle>
            <p className="mt-1 text-sm text-[#d5d5d5]">24 小时校验质量与连续失败阈值告警</p>
          </div>
          <button
            onClick={openDigestGovernance}
            className="rounded-lg border border-[#ff6a3d]/40 bg-[#ff6a3d]/10 px-3 py-1.5 text-xs text-[#ffb49e] hover:bg-[#ff6a3d]/20"
          >
            前往监控
          </button>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
              <p className="text-sm text-[#d5d5d5]">24h 校验总数</p>
              <p className="mt-3 text-3xl font-bold text-white">{dashboardStats.governance.digestVerificationTotal24h}</p>
            </div>
            <div className="rounded-2xl border border-amber-500/20 bg-amber-500/10 p-4">
              <p className="text-sm text-amber-200">24h 失败/异常</p>
              <p className="mt-3 text-3xl font-bold text-white">{dashboardStats.governance.digestVerificationFailed24h}</p>
            </div>
            <div className="rounded-2xl border border-red-500/20 bg-red-500/10 p-4">
              <p className="text-sm text-red-200">连续失败告警</p>
              <p className="mt-3 text-3xl font-bold text-white">{dashboardStats.governance.digestConsecutiveFailureAlerts}</p>
              <p className="mt-2 text-xs text-red-100/80">
                阈值 {dashboardStats.governance.digestConsecutiveFailureThreshold} 次，最高连败 {dashboardStats.governance.maxDigestConsecutiveFailure} 次
              </p>
            </div>
          </div>
          <div className="mt-4 rounded-xl border border-white/10 bg-[#1f2129]/70 p-3">
            <p className="text-sm text-white">
              告警状态: 打开 {dashboardStats.governance.digestConsecutiveFailureOpenAlerts} · 已处理 {dashboardStats.governance.digestConsecutiveFailureHandledAlerts}
            </p>
            {digestAlertsLoading ? (
              <p className="mt-2 text-xs text-[#d5d5d5]">正在加载连败告警...</p>
            ) : digestAlerts.length > 0 ? (
              <div className="mt-2 space-y-2">
                {digestAlerts.map((alert) => (
                  <div key={alert.id} className="rounded-lg border border-white/10 bg-[#0f1117]/80 p-2 text-xs text-[#d5d5d5]">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-white">{alert.deploymentName} · 连败 {alert.currentConsecutiveFailures} 次</p>
                      <button
                        onClick={() => void handleDigestAlert(alert)}
                        disabled={digestAlertActionId === alert.id}
                        className={cn(
                          'inline-flex items-center gap-1 rounded border px-2 py-1',
                          alert.status === 'open'
                            ? 'border-green-500/40 text-green-300 hover:bg-green-500/10'
                            : 'border-amber-500/40 text-amber-200 hover:bg-amber-500/10'
                        )}
                      >
                        {alert.status === 'open' ? <CheckCircle2 className="h-3 w-3" /> : <RotateCcw className="h-3 w-3" />}
                        {digestAlertActionId === alert.id ? '处理中...' : alert.status === 'open' ? '确认处理' : '重新打开'}
                      </button>
                    </div>
                    <p className="mt-1">{alert.summary}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-xs text-emerald-300">暂无连续失败告警。</p>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Resource Usage Chart */}
        <Card className="animate-section bg-[#474951]/50 border-[#474951]">
          <CardHeader>
            <CardTitle className="text-white text-lg">集群资源使用趋势</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={resourceData}>
                  <defs>
                    <linearGradient id="cpuGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#ff6a3d" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="#ff6a3d" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="memoryGradient" x1="0" y1="0" x2="0" y2="1">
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
                    dataKey="cpu"
                    stroke="#ff6a3d"
                    fillOpacity={1}
                    fill="url(#cpuGradient)"
                    name="CPU (%)"
                  />
                  <Area
                    type="monotone"
                    dataKey="memory"
                    stroke="#3b82f6"
                    fillOpacity={1}
                    fill="url(#memoryGradient)"
                    name="内存 (%)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        {/* Deployment Activity Chart */}
        <Card className="animate-section bg-[#474951]/50 border-[#474951]">
          <CardHeader>
            <CardTitle className="text-white text-lg">部署活动统计</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={deploymentData}>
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
                    dataKey="deployments"
                    stroke="#10b981"
                    strokeWidth={2}
                    dot={{ fill: '#10b981', strokeWidth: 2 }}
                    name="部署次数"
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Bottom Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Recent Activities */}
        <Card className="animate-section lg:col-span-2 bg-[#474951]/50 border-[#474951]">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-white text-lg">最近活动</CardTitle>
            <button className="text-[#ff6a3d] text-sm hover:underline">
              查看全部
            </button>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {activityLogs.slice(0, 5).map((log, index) => (
                <div
                  key={log.id}
                  className="flex items-center gap-4 p-3 rounded-xl bg-[#1f2129]/50 hover:bg-[#1f2129] transition-colors duration-200"
                  style={{ animationDelay: `${index * 0.1}s` }}
                >
                  {getActivityIcon(log.type)}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-white font-medium">{log.userName}</span>
                      <span className={cn('text-sm', getActivityColor(log.action))}>
                        {log.action}
                      </span>
                    </div>
                    <p className="text-[#d5d5d5] text-sm truncate">{log.details}</p>
                  </div>
                  <div className="flex items-center gap-1 text-[#d5d5d5] text-xs">
                    <Clock className="w-3 h-3" />
                    {new Date(log.timestamp).toLocaleString('zh-CN', {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* Cluster Info */}
        <Card className="animate-section bg-[#474951]/50 border-[#474951]">
          <CardHeader>
            <CardTitle className="text-white text-lg">集群信息</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-[#d5d5d5]">集群名称</span>
                <span className="text-white font-medium">{k8sCluster.name}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#d5d5d5]">Kubernetes 版本</span>
                <span className="text-white font-medium">{k8sCluster.version}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#d5d5d5]">节点数量</span>
                <span className="text-white font-medium">{k8sCluster.nodes.length}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#d5d5d5]">总 Pod 数</span>
                <span className="text-white font-medium">{k8sCluster.totalPods}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#d5d5d5]">Services</span>
                <span className="text-white font-medium">{k8sCluster.totalServices}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#d5d5d5]">Ingresses</span>
                <span className="text-white font-medium">{k8sCluster.totalIngresses}</span>
              </div>
              
              <div className="pt-4 border-t border-[#474951]">
                <p className="text-[#d5d5d5] text-sm mb-3">节点状态</p>
                <div className="space-y-2">
                  {k8sCluster.nodes.map((node) => (
                    <div
                      key={node.name}
                      className="flex items-center justify-between text-sm"
                    >
                      <span className="text-white">{node.name}</span>
                      <Badge
                        variant="outline"
                        className={cn(
                          'text-xs',
                          node.status === 'Ready'
                            ? 'border-green-500 text-green-500'
                            : 'border-red-500 text-red-500'
                        )}
                      >
                        {node.status}
                      </Badge>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
