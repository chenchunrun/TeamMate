import { useEffect, useState } from 'react';
import { useStore } from '@/hooks/useStore';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { canManagePlatform, WRITE_PERMISSION_HINT } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import type {
  ActivityLog,
  PlatformNetworkAuditReport,
  PlatformConfigHistoryItem,
  PlatformConfigRollbackPrecheckReport,
  PlatformPreflightComparisonReport,
  PlatformNetworkClosureReport,
  PlatformPreflightHistoryItem,
  PlatformPreflightReport,
  PlatformProfile,
  PlatformRollbackApprovalRequest,
  PlatformRuntime,
  ProviderSelfCheckReport,
} from '@/types';
import {
  Activity,
  Blocks,
  Building2,
  Cable,
  CheckCircle2,
  Container,
  Cpu,
  Globe,
  Lock,
  Network,
  Plus,
  RefreshCcw,
  Route,
  ShieldCheck,
  Settings,
  TerminalSquare,
  Trash2,
  XCircle,
  Download,
  Copy,
} from 'lucide-react';

type PlatformIngressDeployResponse = Awaited<ReturnType<typeof api.deployPlatformOfficeIngress>>;
const PLATFORM_INGRESS_VERIFY_MAX_ATTEMPTS = 12;
const PLATFORM_INGRESS_VERIFY_INTERVAL_MS = 5000;

function StatusBadge({
  label,
  tone = 'default',
}: {
  label: string;
  tone?: 'default' | 'success' | 'warning';
}) {
  return (
    <Badge
      variant="outline"
      className={cn(
        'border-white/15 bg-white/5 text-white',
        tone === 'success' && 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
        tone === 'warning' && 'border-amber-500/40 bg-amber-500/10 text-amber-300'
      )}
    >
      {label}
    </Badge>
  );
}

export function PlatformSettings() {
  const {
    platformProfile,
    k8sCluster,
    currentUser,
    setActiveModule,
    setMonitorContext,
    addActivityLog,
    setPlatformProfile,
    focusedPlatformRollbackApprovalId,
    setFocusedPlatformRollbackApprovalId,
  } = useStore();
  const topologyNodes = [platformProfile.topology.controlPlane, ...platformProfile.topology.workerNodes];
  const [editableConfig, setEditableConfig] = useState<PlatformProfile>(platformProfile);
  const [savingPlatformConfig, setSavingPlatformConfig] = useState(false);
  const [platformConfigFeedback, setPlatformConfigFeedback] = useState<{
    tone: 'success' | 'warning';
    message: string;
  } | null>(null);
  const [platformConfigChangedKeys, setPlatformConfigChangedKeys] = useState<string[]>([]);
  const [platformConfigRestartRequired, setPlatformConfigRestartRequired] = useState(false);
  const [platformConfigAuditLogs, setPlatformConfigAuditLogs] = useState<ActivityLog[]>([]);
  const [loadingPlatformConfigAuditLogs, setLoadingPlatformConfigAuditLogs] = useState(false);
  const [platformConfigAuditError, setPlatformConfigAuditError] = useState<string | null>(null);
  const [platformConfigHistory, setPlatformConfigHistory] = useState<PlatformConfigHistoryItem[]>([]);
  const [loadingPlatformConfigHistory, setLoadingPlatformConfigHistory] = useState(false);
  const [platformConfigHistoryError, setPlatformConfigHistoryError] = useState<string | null>(null);
  const [rollingBackPlatformRecordId, setRollingBackPlatformRecordId] = useState<string | null>(null);
  const [runningRollbackPrecheckRecordId, setRunningRollbackPrecheckRecordId] = useState<string | null>(null);
  const [rollbackPrecheckByRecordId, setRollbackPrecheckByRecordId] = useState<Record<string, PlatformConfigRollbackPrecheckReport>>({});
  const [platformRollbackApprovals, setPlatformRollbackApprovals] = useState<PlatformRollbackApprovalRequest[]>([]);
  const [loadingPlatformRollbackApprovals, setLoadingPlatformRollbackApprovals] = useState(false);
  const [platformRollbackApprovalsError, setPlatformRollbackApprovalsError] = useState<string | null>(null);
  const [rollbackApprovalStatusFilter, setRollbackApprovalStatusFilter] = useState<
    'all' | 'pending' | 'approved' | 'rejected' | 'executed' | 'failed'
  >('all');
  const [rollbackApprovalKeyword, setRollbackApprovalKeyword] = useState('');
  const [rollbackApprovalPage, setRollbackApprovalPage] = useState(1);
  const [rollbackApprovalReviewCommentById, setRollbackApprovalReviewCommentById] = useState<Record<string, string>>({});
  const [remindingOverdueRollbackApprovals, setRemindingOverdueRollbackApprovals] = useState(false);
  const [rollbackApprovalReasonByRecord, setRollbackApprovalReasonByRecord] = useState<Record<string, string>>({});
  const [submittingRollbackApprovalRecordId, setSubmittingRollbackApprovalRecordId] = useState<string | null>(null);
  const [processingRollbackApprovalId, setProcessingRollbackApprovalId] = useState<string | null>(null);
  const [runtime, setRuntime] = useState<PlatformRuntime | null>(null);
  const [networkClosure, setNetworkClosure] = useState<PlatformNetworkClosureReport | null>(null);
  const [networkAudit, setNetworkAudit] = useState<PlatformNetworkAuditReport | null>(null);
  const [downloadingPlatformIngress, setDownloadingPlatformIngress] = useState(false);
  const [deployingPlatformIngress, setDeployingPlatformIngress] = useState(false);
  const [verifyingPlatformIngress, setVerifyingPlatformIngress] = useState(false);
  const [platformIngressVerifyAttempts, setPlatformIngressVerifyAttempts] = useState(0);
  const [platformIngressVerifyTimedOut, setPlatformIngressVerifyTimedOut] = useState(false);
  const [platformIngressDeployResult, setPlatformIngressDeployResult] = useState<PlatformIngressDeployResponse | null>(null);
  const [platformIngressDownloadError, setPlatformIngressDownloadError] = useState<string | null>(null);
  const [selfCheckReport, setSelfCheckReport] = useState<ProviderSelfCheckReport | null>(null);
  const [preflightReport, setPreflightReport] = useState<PlatformPreflightReport | null>(null);
  const [preflightHistory, setPreflightHistory] = useState<PlatformPreflightHistoryItem[]>([]);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [selfCheckError, setSelfCheckError] = useState<string | null>(null);
  const [preflightError, setPreflightError] = useState<string | null>(null);
  const [loadingRuntime, setLoadingRuntime] = useState(false);
  const [loadingNetwork, setLoadingNetwork] = useState(false);
  const [runningSelfCheck, setRunningSelfCheck] = useState(false);
  const [runningPreflight, setRunningPreflight] = useState(false);
  const [loadingPreflightHistory, setLoadingPreflightHistory] = useState(false);
  const [downloadingPreflightId, setDownloadingPreflightId] = useState<string | null>(null);
  const [comparingPreflight, setComparingPreflight] = useState(false);
  const [preflightHistoryStatusFilter, setPreflightHistoryStatusFilter] = useState<'all' | 'passed' | 'failed'>('all');
  const [preflightHistoryRequesterFilter, setPreflightHistoryRequesterFilter] = useState('');
  const [preflightCompareLeftId, setPreflightCompareLeftId] = useState<string>('');
  const [preflightCompareRightId, setPreflightCompareRightId] = useState<string>('');
  const [preflightComparison, setPreflightComparison] = useState<PlatformPreflightComparisonReport | null>(null);
  const [preflightComparisonError, setPreflightComparisonError] = useState<string | null>(null);
  const [copiedCommand, setCopiedCommand] = useState<string | null>(null);
  const [creatingTicketForStep, setCreatingTicketForStep] = useState<string | null>(null);
  const [ticketAssignee, setTicketAssignee] = useState('平台运维');
  const [ticketDueDate, setTicketDueDate] = useState('');
  const canManage = canManagePlatform(currentUser);
  const canDeployPlatformIngress = currentUser?.role === 'admin';
  const canReviewRollbackApproval = currentUser?.role === 'admin';
  const pendingRollbackApprovals = platformRollbackApprovals.filter((item) => item.status === 'pending');
  const filteredRollbackApprovals = platformRollbackApprovals.filter((item) => {
    if (rollbackApprovalStatusFilter !== 'all' && item.status !== rollbackApprovalStatusFilter) {
      return false;
    }
    const keyword = rollbackApprovalKeyword.trim().toLowerCase();
    if (!keyword) {
      return true;
    }
    return [
      item.id,
      item.recordId,
      item.requestedBy.name,
      item.requestedBy.id,
      item.reason || '',
      item.reviewComment || '',
    ]
      .join(' ')
      .toLowerCase()
      .includes(keyword);
  });
  const rollbackApprovalPageSize = 8;
  const rollbackApprovalTotalPages = Math.max(1, Math.ceil(filteredRollbackApprovals.length / rollbackApprovalPageSize));
  const rollbackApprovalCurrentPage = Math.min(rollbackApprovalPage, rollbackApprovalTotalPages);
  const pagedRollbackApprovals = filteredRollbackApprovals.slice(
    (rollbackApprovalCurrentPage - 1) * rollbackApprovalPageSize,
    rollbackApprovalCurrentPage * rollbackApprovalPageSize
  );

  useEffect(() => {
    void loadRuntime();
    void loadNetworkReports();
    void loadPreflightHistory();
    void loadPlatformConfigAuditLogs();
    void loadPlatformConfigHistory();
    void loadPlatformRollbackApprovals();
  }, []);

  useEffect(() => {
    setEditableConfig(platformProfile);
  }, [platformProfile]);

  useEffect(() => {
    if (!focusedPlatformRollbackApprovalId || !canReviewRollbackApproval) {
      return;
    }
    setRollbackApprovalStatusFilter('all');
    setRollbackApprovalKeyword(focusedPlatformRollbackApprovalId);
    setRollbackApprovalPage(1);
    void loadPlatformRollbackApprovals({ status: 'all' });
    setFocusedPlatformRollbackApprovalId(null);
  }, [focusedPlatformRollbackApprovalId, canReviewRollbackApproval]);

  useEffect(() => {
    if (!platformIngressDeployResult) {
      return;
    }
    const hasPending = hasPendingPlatformIngressVerification(platformIngressDeployResult);
    if (!hasPending || platformIngressVerifyAttempts >= PLATFORM_INGRESS_VERIFY_MAX_ATTEMPTS) {
      return;
    }

    const timer = window.setTimeout(() => {
      void verifyPlatformIngressStatus();
    }, PLATFORM_INGRESS_VERIFY_INTERVAL_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [platformIngressDeployResult, platformIngressVerifyAttempts]);

  useEffect(() => {
    if (!platformIngressDeployResult) {
      setPlatformIngressVerifyTimedOut(false);
      return;
    }
    const hasPending = hasPendingPlatformIngressVerification(platformIngressDeployResult);
    if (!hasPending) {
      setPlatformIngressVerifyTimedOut(false);
      return;
    }
    setPlatformIngressVerifyTimedOut(platformIngressVerifyAttempts >= PLATFORM_INGRESS_VERIFY_MAX_ATTEMPTS);
  }, [platformIngressDeployResult, platformIngressVerifyAttempts]);

  async function loadRuntime() {
    setLoadingRuntime(true);
    try {
      const nextRuntime = await api.getPlatformRuntime();
      setRuntime(nextRuntime);
      setRuntimeError(null);
    } catch (error) {
      setRuntimeError(error instanceof Error ? error.message : '运行时状态读取失败');
    } finally {
      setLoadingRuntime(false);
    }
  }

  async function runSelfCheck() {
    if (!canManage) {
      setSelfCheckError(WRITE_PERMISSION_HINT);
      return;
    }
    setRunningSelfCheck(true);
    try {
      const result = await api.runPlatformSelfCheck();
      setSelfCheckReport(result.report);
      setSelfCheckError(result.ok ? null : result.message || '存在 provider 自检失败项');
    } catch (error) {
      setSelfCheckError(error instanceof Error ? error.message : '自检执行失败');
    } finally {
      setRunningSelfCheck(false);
    }
  }

  async function loadNetworkReports() {
    setLoadingNetwork(true);
    try {
      const [closure, audit] = await Promise.all([
        api.getPlatformNetworkClosure(),
        api.getPlatformNetworkAudit(),
      ]);
      setNetworkClosure(closure);
      setNetworkAudit(audit);
      setRuntimeError(null);
    } catch (error) {
      setRuntimeError(error instanceof Error ? error.message : '闭环网络报告读取失败');
    } finally {
      setLoadingNetwork(false);
    }
  }

  async function runPreflight() {
    if (!canManage) {
      setPreflightError(WRITE_PERMISSION_HINT);
      return;
    }
    setRunningPreflight(true);
    try {
      const result = await api.runPlatformPreflight({ enableWrite: false });
      setPreflightReport(result.report);
      setPreflightError(result.ok ? null : result.message || '存在 preflight 失败项');
      await loadPreflightHistory();
    } catch (error) {
      setPreflightError(error instanceof Error ? error.message : 'preflight 执行失败');
    } finally {
      setRunningPreflight(false);
    }
  }

  async function loadPreflightHistory(overrides?: {
    status?: 'all' | 'passed' | 'failed';
    requestedBy?: string;
  }) {
    setLoadingPreflightHistory(true);
    try {
      const history = await api.getPlatformPreflightHistory({
        limit: 10,
        status: overrides?.status || preflightHistoryStatusFilter,
        requestedBy: (overrides?.requestedBy ?? preflightHistoryRequesterFilter).trim() || undefined,
      });
      setPreflightHistory(history);
    } finally {
      setLoadingPreflightHistory(false);
    }
  }

  async function loadPlatformConfigAuditLogs() {
    setLoadingPlatformConfigAuditLogs(true);
    try {
      const logs = await api.getActivities({
        limit: 12,
        resource: '平台配置',
        resourceId: 'platform-config',
      });
      setPlatformConfigAuditLogs(logs);
      setPlatformConfigAuditError(null);
    } catch (error) {
      setPlatformConfigAuditError(error instanceof Error ? error.message : '配置变更日志读取失败');
    } finally {
      setLoadingPlatformConfigAuditLogs(false);
    }
  }

  async function loadPlatformConfigHistory() {
    setLoadingPlatformConfigHistory(true);
    try {
      const items = await api.getPlatformConfigHistory(20);
      setPlatformConfigHistory(items);
      setPlatformConfigHistoryError(null);
    } catch (error) {
      setPlatformConfigHistoryError(error instanceof Error ? error.message : '配置版本记录读取失败');
    } finally {
      setLoadingPlatformConfigHistory(false);
    }
  }

  async function loadPlatformRollbackApprovals(overrides?: {
    status?: 'all' | 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';
  }) {
    if (!canReviewRollbackApproval) {
      setPlatformRollbackApprovals([]);
      setPlatformRollbackApprovalsError(null);
      setLoadingPlatformRollbackApprovals(false);
      return;
    }
    setLoadingPlatformRollbackApprovals(true);
    try {
      const status = overrides?.status ?? rollbackApprovalStatusFilter;
      const records = await api.getPlatformRollbackApprovals({
        limit: 200,
        status: status === 'all' ? undefined : status,
      });
      setPlatformRollbackApprovals(records);
      setPlatformRollbackApprovalsError(null);
    } catch (error) {
      setPlatformRollbackApprovalsError(error instanceof Error ? error.message : '回滚审批单读取失败');
    } finally {
      setLoadingPlatformRollbackApprovals(false);
    }
  }

  async function downloadPreflightHistory(record: PlatformPreflightHistoryItem) {
    setDownloadingPreflightId(record.id);
    try {
      const blob = await api.downloadPlatformPreflightHistory(record.id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `preflight-${record.createdAt.replace(/[:.]/g, '-')}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setPreflightError(error instanceof Error ? error.message : '预检记录下载失败');
    } finally {
      setDownloadingPreflightId(null);
    }
  }

  async function comparePreflightHistory() {
    if (!preflightCompareLeftId || !preflightCompareRightId) {
      setPreflightComparisonError('请先选择两条预检记录进行对比。');
      return;
    }

    if (preflightCompareLeftId === preflightCompareRightId) {
      setPreflightComparisonError('对比的两条记录不能相同。');
      return;
    }

    setComparingPreflight(true);
    try {
      const report = await api.getPlatformPreflightCompare(preflightCompareLeftId, preflightCompareRightId);
      setPreflightComparison(report);
      setPreflightComparisonError(null);
    } catch (error) {
      setPreflightComparisonError(error instanceof Error ? error.message : '预检对比失败');
    } finally {
      setComparingPreflight(false);
    }
  }

  async function createRemediationTicket(stepName: string, summary: string) {
    if (!canManage) {
      setPreflightError(WRITE_PERMISSION_HINT);
      return;
    }
    const latestRecordId = preflightHistory[0]?.id;
    if (!latestRecordId) {
      setPreflightError('暂无可关联的预检历史记录，请先执行一次预检。');
      return;
    }

    if (!ticketAssignee.trim()) {
      setPreflightError('请先填写整改单负责人。');
      return;
    }

    setCreatingTicketForStep(stepName);
    try {
      await api.createPlatformPreflightTicket({
        preflightRecordId: latestRecordId,
        stepName,
        summary,
        assignee: ticketAssignee.trim(),
        dueDate: ticketDueDate || undefined,
      });
      setPreflightError(null);
    } catch (error) {
      setPreflightError(error instanceof Error ? error.message : '整改单创建失败');
    } finally {
      setCreatingTicketForStep(null);
    }
  }

  function formatDelta(value: number) {
    if (value > 0) {
      return `+${value}`;
    }
    return String(value);
  }

  async function copyText(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedCommand(value);
      window.setTimeout(() => {
        setCopiedCommand((current) => (current === value ? null : current));
      }, 1500);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = value;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopiedCommand(value);
      window.setTimeout(() => {
        setCopiedCommand((current) => (current === value ? null : current));
      }, 1500);
    }
  }

  function getPreflightRecommendation(stepName: string, detail: string) {
    if (stepName.includes('Provider 自检-Harbor')) {
      return {
        summary: '先补全 Harbor 配置并验证 API 可达。',
        commands: [
          'export HARBOR_PROVIDER=real HARBOR_API_BASE_URL=https://<harbor>/api/v2.0 HARBOR_USERNAME=<user> HARBOR_PASSWORD=<password>',
          'curl -u "$HARBOR_USERNAME:$HARBOR_PASSWORD" "$HARBOR_API_BASE_URL/projects?page=1&page_size=1"',
        ],
      };
    }

    if (stepName.includes('Provider 自检-Kubernetes') || stepName.includes('K8s Smoke')) {
      if (stepName.includes('目标命名空间') || detail.includes('命名空间')) {
        return {
          summary: '目标命名空间不存在或不可见，先补命名空间与权限。',
          commands: [
            'kubectl get ns',
            'kubectl create ns <namespace>',
            'kubectl auth can-i list pods -n <namespace>',
          ],
        };
      }

      if (stepName.includes('创建部署')) {
        return {
          summary: '写入 smoke 失败，优先检查 RBAC 和镜像拉取权限。',
          commands: [
            'kubectl auth can-i create deployment -n <namespace>',
            'kubectl auth can-i create service -n <namespace>',
            'kubectl describe deploy <name> -n <namespace>',
          ],
        };
      }

      return {
        summary: 'K8s 连通或鉴权失败，先验证 kubeconfig 与当前上下文。',
        commands: [
          'export K8S_PROVIDER=real KUBECONFIG=/absolute/path/to/kubeconfig',
          'kubectl config current-context',
          'kubectl get nodes',
        ],
      };
    }

    if (stepName.includes('Provider 自检-Image Push')) {
      return {
        summary: '镜像推送链路异常，检查 Docker CLI 登录态和 Harbor 项目权限。',
        commands: [
          'docker version',
          'docker login <harbor-endpoint>',
          'docker image ls | head',
        ],
      };
    }

    if (stepName.includes('Provider 自检-Monitor')) {
      return {
        summary: '监控派生依赖部署与集群读取，先排查 K8s 基础检查。',
        commands: [
          'npm --prefix server run self-check',
          'npm --prefix server run preflight-real',
        ],
      };
    }

    return {
      summary: '建议先执行一轮自检/预检并按失败步骤逐条修复。',
      commands: [
        'npm --prefix server run self-check',
        'npm --prefix server run preflight-real',
      ],
    };
  }

  function exportNetworkAudit() {
    if (!networkAudit) {
      return;
    }

    const blob = new Blob([JSON.stringify(networkAudit, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `network-audit-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function downloadPlatformIngressManifest() {
    setDownloadingPlatformIngress(true);
    try {
      const blob = await api.downloadPlatformOfficeIngressManifest();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'platform-office-ingress.yaml';
      anchor.click();
      URL.revokeObjectURL(url);
      setPlatformIngressDownloadError(null);
    } catch (error) {
      setPlatformIngressDownloadError(error instanceof Error ? error.message : '平台 Ingress 清单下载失败');
    } finally {
      setDownloadingPlatformIngress(false);
    }
  }

  async function deployPlatformIngress() {
    if (!canDeployPlatformIngress) {
      setPlatformIngressDownloadError('仅管理员可执行平台 Ingress 下发。');
      return;
    }
    setDeployingPlatformIngress(true);
    try {
      const result = await api.deployPlatformOfficeIngress();
      setPlatformIngressDownloadError(null);
      setPlatformIngressVerifyAttempts(0);
      setPlatformIngressVerifyTimedOut(false);
      setPlatformIngressDeployResult(result);
    } catch (error) {
      setPlatformIngressDeployResult(null);
      setPlatformIngressDownloadError(error instanceof Error ? error.message : '平台 Ingress 下发失败');
    } finally {
      setDeployingPlatformIngress(false);
    }
  }

  async function verifyPlatformIngressStatus() {
    if (!platformIngressDeployResult) {
      return;
    }
    setVerifyingPlatformIngress(true);
    try {
      const result = await api.getPlatformOfficeIngressVerification({
        namespace: platformIngressDeployResult.namespace,
        appName: platformIngressDeployResult.appName,
        ingressHost: platformIngressDeployResult.ingressHost,
      });
      setPlatformIngressDeployResult((current) =>
        current
          ? {
              ...current,
              mode: result.mode,
              namespace: result.namespace,
              appName: result.appName,
              ingressHost: result.ingressHost,
              verification: result.verification,
            }
          : current
      );
      setPlatformIngressVerifyAttempts((count) => count + 1);
      setPlatformIngressDownloadError(null);
    } catch (error) {
      setPlatformIngressDownloadError(error instanceof Error ? error.message : '平台 Ingress 校验刷新失败');
    } finally {
      setVerifyingPlatformIngress(false);
    }
  }

  function jumpToMonitorWithContext() {
    if (platformIngressDeployResult) {
      const now = new Date().toISOString();
      const context = {
        source: 'platform-ingress-timeout' as const,
        namespace: platformIngressDeployResult.namespace,
        appName: platformIngressDeployResult.appName,
        ingressHost: platformIngressDeployResult.ingressHost,
        createdAt: now,
      };
      setMonitorContext(context);
      void api.createActivity({
        action: '入口排障跳转',
        resource: 'platform-ingress',
        resourceId: `${platformIngressDeployResult.namespace}/${platformIngressDeployResult.appName}`,
        details: `平台入口校验超时，跳转运维监控（host=${platformIngressDeployResult.ingressHost || 'n/a'}）`,
        type: 'warning',
      }).then((activity) => {
        addActivityLog(activity);
      }).catch(() => {
        addActivityLog({
          id: `activity-platform-ingress-timeout-${Date.now()}`,
          userId: currentUser?.id || 'system',
          userName: currentUser?.name || '系统',
          action: '入口排障跳转',
          resource: 'platform-ingress',
          resourceId: `${platformIngressDeployResult.namespace}/${platformIngressDeployResult.appName}`,
          details: `平台入口校验超时，跳转运维监控（host=${platformIngressDeployResult.ingressHost || 'n/a'}）`,
          timestamp: now,
          type: 'warning',
        });
      });
    }
    setActiveModule('monitor');
  }

  function formatTimestamp(value?: string) {
    if (!value) {
      return '尚未执行';
    }

    return new Date(value).toLocaleString('zh-CN', {
      hour12: false,
    });
  }

  function getCheckTone(status: 'passed' | 'skipped' | 'failed') {
    if (status === 'passed') {
      return 'success';
    }

    if (status === 'failed') {
      return 'warning';
    }

    return 'default';
  }

  function getIngressVerificationTone(status: 'ready' | 'pending' | 'failed' | 'skipped'): 'default' | 'success' | 'warning' {
    if (status === 'ready') {
      return 'success';
    }
    if (status === 'pending' || status === 'failed') {
      return 'warning';
    }
    return 'default';
  }

  function hasPendingPlatformIngressVerification(result: PlatformIngressDeployResponse) {
    const verificationItems = [
      result.verification.namespace,
      result.verification.deployment,
      result.verification.service,
      result.verification.ingress,
    ];
    return verificationItems.some((item) => item.status === 'pending');
  }

  function normalizeConfig(profile: PlatformProfile) {
    return {
      name: profile.name,
      mode: profile.mode,
      region: profile.region,
      description: profile.description,
      topology: {
        controlPlane: profile.topology.controlPlane,
        workerNodes: profile.topology.workerNodes,
        officeIngress: profile.topology.officeIngress,
      },
      registry: profile.registry,
      networkPolicy: profile.networkPolicy,
      deploymentPolicy: profile.deploymentPolicy,
      supportedTools: profile.supportedTools,
    };
  }

  const isPlatformConfigDirty =
    JSON.stringify(normalizeConfig(editableConfig)) !== JSON.stringify(normalizeConfig(platformProfile));

  function resetPlatformConfigDraft() {
    setEditableConfig(platformProfile);
    setPlatformConfigFeedback(null);
    setPlatformConfigChangedKeys([]);
    setPlatformConfigRestartRequired(false);
  }

  async function savePlatformConfig() {
    if (!canManage) {
      setPlatformConfigFeedback({ tone: 'warning', message: WRITE_PERMISSION_HINT });
      return;
    }

    setSavingPlatformConfig(true);
    try {
      const result = await api.updatePlatformConfig({
        name: editableConfig.name,
        mode: editableConfig.mode,
        region: editableConfig.region,
        description: editableConfig.description,
        topology: {
          controlPlane: editableConfig.topology.controlPlane,
          workerNodes: editableConfig.topology.workerNodes,
          officeIngress: {
            domain: editableConfig.topology.officeIngress.domain,
            protocol: editableConfig.topology.officeIngress.protocol,
            exposure: editableConfig.topology.officeIngress.exposure,
            description: editableConfig.topology.officeIngress.description,
          },
        },
        registry: {
          endpoint: editableConfig.registry.endpoint,
          projectStrategy: editableConfig.registry.projectStrategy,
          trustMode: editableConfig.registry.trustMode,
          retentionPolicy: editableConfig.registry.retentionPolicy,
        },
        networkPolicy: {
          workspaceClosure: editableConfig.networkPolicy.workspaceClosure,
          outboundInternetAccess: editableConfig.networkPolicy.outboundInternetAccess,
          externalDataExchange: editableConfig.networkPolicy.externalDataExchange,
          officeAccess: editableConfig.networkPolicy.officeAccess,
          notes: editableConfig.networkPolicy.notes,
        },
        deploymentPolicy: {
          namespaceStrategy: editableConfig.deploymentPolicy.namespaceStrategy,
          ingressStrategy: editableConfig.deploymentPolicy.ingressStrategy,
          defaultReplicaRange: editableConfig.deploymentPolicy.defaultReplicaRange,
          defaultServiceType: editableConfig.deploymentPolicy.defaultServiceType,
          deliveryFlow: editableConfig.deploymentPolicy.deliveryFlow,
        },
        supportedTools: editableConfig.supportedTools,
      });

      setPlatformProfile(result.config);
      setPlatformConfigChangedKeys(result.changedKeys);
      setPlatformConfigRestartRequired(result.restartRequired);
      setPlatformConfigFeedback({
        tone: result.changedKeys.length ? 'success' : 'warning',
        message: result.changedKeys.length ? `已保存 ${result.changedKeys.length} 项配置` : '未检测到配置变更',
      });
      await loadPlatformConfigAuditLogs();
      await loadPlatformConfigHistory();
      await loadPlatformRollbackApprovals();
    } catch (error) {
      setPlatformConfigFeedback({
        tone: 'warning',
        message: error instanceof Error ? error.message : '平台配置保存失败',
      });
    } finally {
      setSavingPlatformConfig(false);
    }
  }

  function updateSupportedTool(
    index: number,
    patch: Partial<PlatformProfile['supportedTools'][number]>
  ) {
    setEditableConfig((current) => ({
      ...current,
      supportedTools: current.supportedTools.map((tool, toolIndex) =>
        toolIndex === index ? { ...tool, ...patch } : tool
      ),
    }));
  }

  function addSupportedTool() {
    setEditableConfig((current) => ({
      ...current,
      supportedTools: [
        ...current.supportedTools,
        {
          name: 'New Tool',
          category: 'cli',
          status: 'planned',
          integration: '补充工具接入说明',
        },
      ],
    }));
  }

  function removeSupportedTool(index: number) {
    setEditableConfig((current) => {
      if (current.supportedTools.length <= 1) {
        return current;
      }
      return {
        ...current,
        supportedTools: current.supportedTools.filter((_, toolIndex) => toolIndex !== index),
      };
    });
  }

  async function rollbackPlatformConfig(record: PlatformConfigHistoryItem) {
    if (!canManage || currentUser?.role !== 'admin') {
      setPlatformConfigFeedback({ tone: 'warning', message: '仅管理员可执行配置回滚。' });
      return;
    }
    setRunningRollbackPrecheckRecordId(record.id);
    let precheck: PlatformConfigRollbackPrecheckReport | null = null;
    try {
      precheck = await api.rollbackPlatformConfigPrecheck(record.id);
      setRollbackPrecheckByRecordId((current) => ({
        ...current,
        [record.id]: precheck as PlatformConfigRollbackPrecheckReport,
      }));
    } catch (error) {
      setPlatformConfigFeedback({
        tone: 'warning',
        message: error instanceof Error ? error.message : '回滚预检失败',
      });
      setRunningRollbackPrecheckRecordId(null);
      return;
    } finally {
      setRunningRollbackPrecheckRecordId(null);
    }

    const preflightSummary = precheck.preflight?.summary
      ? `预检失败 ${precheck.preflight.summary.failed} 项`
      : precheck.preflight?.message || '未返回预检摘要';
    const confirmed = window.confirm(
      `回滚预检结果：风险等级=${precheck.riskLevel}，涉及 ${precheck.changedKeyCount} 项配置，${preflightSummary}。\n确认继续回滚到 ${new Date(record.createdAt).toLocaleString('zh-CN')} 吗？`
    );
    if (!confirmed) {
      return;
    }
    setRollingBackPlatformRecordId(record.id);
    try {
      const result = await api.rollbackPlatformConfig(record.id);
      setPlatformProfile(result.config);
      setPlatformConfigChangedKeys(result.changedKeys);
      setPlatformConfigRestartRequired(result.restartRequired);
      setPlatformConfigFeedback({
        tone: result.changedKeys.length ? 'success' : 'warning',
        message: result.changedKeys.length
          ? `已回滚到记录 ${result.rolledBackToRecordId}，变更 ${result.changedKeys.length} 项`
          : `回滚完成（记录 ${result.rolledBackToRecordId}），配置无变化`,
      });
      await loadPlatformConfigAuditLogs();
      await loadPlatformConfigHistory();
      await loadPlatformRollbackApprovals();
    } catch (error) {
      setPlatformConfigFeedback({
        tone: 'warning',
        message: error instanceof Error ? error.message : '平台配置回滚失败',
      });
    } finally {
      setRollingBackPlatformRecordId(null);
    }
  }

  async function runRollbackPrecheck(record: PlatformConfigHistoryItem) {
    setRunningRollbackPrecheckRecordId(record.id);
    try {
      const report = await api.rollbackPlatformConfigPrecheck(record.id);
      setRollbackPrecheckByRecordId((current) => ({
        ...current,
        [record.id]: report,
      }));
      setPlatformConfigFeedback({
        tone: report.riskLevel === 'high' ? 'warning' : 'success',
        message: `回滚预检完成：风险=${report.riskLevel}，变更 ${report.changedKeyCount} 项`,
      });
    } catch (error) {
      setPlatformConfigFeedback({
        tone: 'warning',
        message: error instanceof Error ? error.message : '回滚预检失败',
      });
    } finally {
      setRunningRollbackPrecheckRecordId(null);
    }
  }

  async function submitRollbackApproval(record: PlatformConfigHistoryItem) {
    const reason = (rollbackApprovalReasonByRecord[record.id] || '').trim();
    setSubmittingRollbackApprovalRecordId(record.id);
    try {
      await api.createPlatformRollbackApproval({
        recordId: record.id,
        reason: reason || undefined,
      });
      setPlatformConfigFeedback({
        tone: 'success',
        message: `已提交回滚审批单（目标版本 ${record.id}）`,
      });
      setRollbackApprovalReasonByRecord((current) => ({
        ...current,
        [record.id]: '',
      }));
      if (canReviewRollbackApproval) {
        await loadPlatformRollbackApprovals();
      }
    } catch (error) {
      setPlatformConfigFeedback({
        tone: 'warning',
        message: error instanceof Error ? error.message : '提交回滚审批失败',
      });
    } finally {
      setSubmittingRollbackApprovalRecordId(null);
    }
  }

  async function approveRollbackApproval(request: PlatformRollbackApprovalRequest) {
    const confirmed = window.confirm(`确认审批并执行回滚单 ${request.id} 吗？`);
    if (!confirmed) return;
    setProcessingRollbackApprovalId(request.id);
    try {
      const comment = (rollbackApprovalReviewCommentById[request.id] || '').trim();
      const result = await api.approvePlatformRollbackApproval(request.id, {
        comment: comment || undefined,
      });
      setPlatformProfile(result.config);
      setPlatformConfigChangedKeys(result.changedKeys);
      setPlatformConfigRestartRequired(result.restartRequired);
      setPlatformConfigFeedback({
        tone: 'success',
        message: `审批单 ${request.id} 已执行回滚，变更 ${result.changedKeys.length} 项`,
      });
      setRollbackApprovalReviewCommentById((current) => ({
        ...current,
        [request.id]: '',
      }));
      await Promise.all([
        loadPlatformRollbackApprovals(),
        loadPlatformConfigAuditLogs(),
        loadPlatformConfigHistory(),
      ]);
    } catch (error) {
      setPlatformConfigFeedback({
        tone: 'warning',
        message: error instanceof Error ? error.message : '审批执行回滚失败',
      });
    } finally {
      setProcessingRollbackApprovalId(null);
    }
  }

  async function rejectRollbackApproval(request: PlatformRollbackApprovalRequest) {
    setProcessingRollbackApprovalId(request.id);
    try {
      const comment = (rollbackApprovalReviewCommentById[request.id] || '').trim();
      await api.rejectPlatformRollbackApproval(request.id, {
        comment: comment || undefined,
      });
      setPlatformConfigFeedback({
        tone: 'success',
        message: `审批单 ${request.id} 已驳回`,
      });
      setRollbackApprovalReviewCommentById((current) => ({
        ...current,
        [request.id]: '',
      }));
      await loadPlatformRollbackApprovals();
    } catch (error) {
      setPlatformConfigFeedback({
        tone: 'warning',
        message: error instanceof Error ? error.message : '驳回审批单失败',
      });
    } finally {
      setProcessingRollbackApprovalId(null);
    }
  }

  function exportRollbackApprovals() {
    if (!filteredRollbackApprovals.length) {
      setPlatformConfigFeedback({
        tone: 'warning',
        message: '当前筛选条件下无审批单可导出。',
      });
      return;
    }
    const blob = new Blob([JSON.stringify(filteredRollbackApprovals, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `platform-rollback-approvals-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function remindOverdueRollbackApprovals() {
    setRemindingOverdueRollbackApprovals(true);
    try {
      const result = await api.remindOverduePlatformRollbackApprovals();
      setPlatformConfigFeedback({
        tone: result.createdCount > 0 ? 'success' : 'warning',
        message:
          result.createdCount > 0
            ? `已创建 ${result.createdCount} 条超时审批催办通知（当前超时 ${result.overdueCount} 条）`
            : `当前超时 ${result.overdueCount} 条，${result.remindWindowMinutes} 分钟内已催办过`,
      });
      await loadPlatformRollbackApprovals();
    } catch (error) {
      setPlatformConfigFeedback({
        tone: 'warning',
        message: error instanceof Error ? error.message : '批量催办失败',
      });
    } finally {
      setRemindingOverdueRollbackApprovals(false);
    }
  }

  function updateControlPlane(
    patch: Partial<PlatformProfile['topology']['controlPlane']>
  ) {
    setEditableConfig((current) => ({
      ...current,
      topology: {
        ...current.topology,
        controlPlane: {
          ...current.topology.controlPlane,
          ...patch,
        },
      },
    }));
  }

  function updateWorkerNode(
    index: number,
    patch: Partial<PlatformProfile['topology']['workerNodes'][number]>
  ) {
    setEditableConfig((current) => ({
      ...current,
      topology: {
        ...current.topology,
        workerNodes: current.topology.workerNodes.map((node, nodeIndex) =>
          nodeIndex === index ? { ...node, ...patch } : node
        ),
      },
    }));
  }

  return (
    <div className="mx-auto w-full max-w-[1700px] space-y-6 p-4 md:p-6">
      <section className="rounded-3xl border border-[#474951] bg-[radial-gradient(circle_at_top_left,_rgba(255,106,61,0.22),_transparent_35%),linear-gradient(135deg,_rgba(71,73,81,0.9),_rgba(31,33,41,0.96))] p-6">
        <div className="grid gap-4 xl:grid-cols-[1.4fr_1fr]">
          <div className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge label="平台配置中心" />
              <StatusBadge
                label={platformProfile.mode === 'air-gapped' ? '闭环内网模式' : '混合网络模式'}
                tone="success"
              />
              <StatusBadge label={`${k8sCluster.nodes.length} 节点集群`} />
            </div>
            <div>
              <h1 className="text-3xl font-semibold tracking-tight text-white">
                {platformProfile.name}
              </h1>
              <p className="mt-2 max-w-3xl text-sm leading-6 text-[#d5d5d5]">
                {platformProfile.description}
                {' '}当前配置围绕 Harbor、K8s 和办公网 Ingress 做统一约束，后续接真实接口时可以直接映射到实际环境。
              </p>
            </div>
          </div>
          <div className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-4 xl:self-start">
            <Card className="border-white/10 bg-black/10">
              <CardContent className="p-4">
                <p className="text-xs text-[#d5d5d5]">运行模式</p>
                <p className="mt-2 text-lg font-semibold text-white">
                  {platformProfile.mode === 'air-gapped' ? '闭环' : '混合'}
                </p>
              </CardContent>
            </Card>
            <Card className="border-white/10 bg-black/10">
              <CardContent className="p-4">
                <p className="text-xs text-[#d5d5d5]">镜像仓库</p>
                <p className="mt-2 text-lg font-semibold text-white">Harbor</p>
              </CardContent>
            </Card>
            <Card className="border-white/10 bg-black/10">
              <CardContent className="p-4">
                <p className="text-xs text-[#d5d5d5]">办公网入口</p>
                <p className="mt-2 text-lg font-semibold text-white">Ingress</p>
              </CardContent>
            </Card>
            <Card className="border-white/10 bg-black/10">
              <CardContent className="p-4">
                <p className="text-xs text-[#d5d5d5]">默认副本</p>
                <p className="mt-2 text-lg font-semibold text-white">
                  {platformProfile.deploymentPolicy.defaultReplicaRange[0]}-{platformProfile.deploymentPolicy.defaultReplicaRange[1]}
                </p>
              </CardContent>
            </Card>
          </div>
        </div>
      </section>

      <Card className="min-w-0 border-[#474951] bg-[#474951]/40">
        <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-white">
              <Settings className="h-5 w-5 text-[#ff6a3d]" />
              平台参数配置
            </CardTitle>
            <p className="mt-2 text-sm text-[#d5d5d5]">
              这里修改 Harbor、网络、Ingress、发布策略等基线参数。保存后会同步到服务端配置状态。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              className="border-white/15 bg-white/5 text-white hover:bg-white/10"
              disabled={!isPlatformConfigDirty || savingPlatformConfig}
              onClick={resetPlatformConfigDraft}
            >
              重置
            </Button>
            <Button
              className="bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90"
              disabled={!canManage || !isPlatformConfigDirty || savingPlatformConfig}
              onClick={() => void savePlatformConfig()}
            >
              {savingPlatformConfig ? '保存中...' : '保存配置'}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 xl:grid-cols-2">
            <div className="space-y-3 rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
              <p className="text-sm font-medium text-white">基础信息</p>
              <input
                className="h-9 w-full rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                value={editableConfig.name}
                disabled={!canManage}
                onChange={(event) => setEditableConfig((current) => ({ ...current, name: event.target.value }))}
                placeholder="平台名称"
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <select
                  className="h-9 rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                  value={editableConfig.mode}
                  disabled={!canManage}
                  onChange={(event) =>
                    setEditableConfig((current) => ({
                      ...current,
                      mode: event.target.value as PlatformProfile['mode'],
                    }))
                  }
                >
                  <option value="air-gapped">闭环内网模式</option>
                  <option value="hybrid">混合网络模式</option>
                </select>
                <input
                  className="h-9 w-full rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                  value={editableConfig.region}
                  disabled={!canManage}
                  onChange={(event) => setEditableConfig((current) => ({ ...current, region: event.target.value }))}
                  placeholder="部署区域"
                />
              </div>
              <textarea
                className="min-h-[88px] w-full rounded-md border border-white/15 bg-[#1f2129] px-3 py-2 text-sm text-white"
                value={editableConfig.description}
                disabled={!canManage}
                onChange={(event) => setEditableConfig((current) => ({ ...current, description: event.target.value }))}
                placeholder="平台描述"
              />
            </div>

            <div className="space-y-3 rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
              <p className="text-sm font-medium text-white">办公网 Ingress</p>
              <input
                className="h-9 w-full rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                value={editableConfig.topology.officeIngress.domain}
                disabled={!canManage}
                onChange={(event) =>
                  setEditableConfig((current) => ({
                    ...current,
                    topology: {
                      ...current.topology,
                      officeIngress: {
                        ...current.topology.officeIngress,
                        domain: event.target.value,
                      },
                    },
                  }))
                }
                placeholder="office ingress 域名"
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <select
                  className="h-9 rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                  value={editableConfig.topology.officeIngress.protocol}
                  disabled={!canManage}
                  onChange={(event) =>
                    setEditableConfig((current) => ({
                      ...current,
                      topology: {
                        ...current.topology,
                        officeIngress: {
                          ...current.topology.officeIngress,
                          protocol: event.target.value as 'http' | 'https',
                        },
                      },
                    }))
                  }
                >
                  <option value="https">HTTPS</option>
                  <option value="http">HTTP</option>
                </select>
                <select
                  className="h-9 rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                  value={editableConfig.topology.officeIngress.exposure}
                  disabled={!canManage}
                  onChange={(event) =>
                    setEditableConfig((current) => ({
                      ...current,
                      topology: {
                        ...current.topology,
                        officeIngress: {
                          ...current.topology.officeIngress,
                          exposure: event.target.value as 'office-network' | 'internal-only',
                        },
                      },
                    }))
                  }
                >
                  <option value="office-network">仅办公网</option>
                  <option value="internal-only">仅集群内部</option>
                </select>
              </div>
              <textarea
                className="min-h-[88px] w-full rounded-md border border-white/15 bg-[#1f2129] px-3 py-2 text-sm text-white"
                value={editableConfig.topology.officeIngress.description}
                disabled={!canManage}
                onChange={(event) =>
                  setEditableConfig((current) => ({
                    ...current,
                    topology: {
                      ...current.topology,
                      officeIngress: {
                        ...current.topology.officeIngress,
                        description: event.target.value,
                      },
                    },
                  }))
                }
              />
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
            <p className="text-sm font-medium text-white">基础设施节点拓扑</p>
            <div className="mt-3 space-y-3">
              <div className="rounded-xl border border-white/10 bg-[#12131a]/80 p-3">
                <p className="mb-2 text-xs uppercase tracking-wide text-[#d5d5d5]">主节点</p>
                <div className="grid gap-2 lg:grid-cols-[1fr_180px_180px]">
                  <input
                    className="h-9 w-full rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                    value={editableConfig.topology.controlPlane.ipAddress}
                    disabled={!canManage}
                    onChange={(event) => updateControlPlane({ ipAddress: event.target.value })}
                    placeholder="IP 地址"
                  />
                  <select
                    className="h-9 rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                    value={editableConfig.topology.controlPlane.status}
                    disabled={!canManage}
                    onChange={(event) =>
                      updateControlPlane({
                        status: event.target.value as 'healthy' | 'warning' | 'offline',
                      })
                    }
                  >
                    <option value="healthy">健康</option>
                    <option value="warning">告警</option>
                    <option value="offline">离线</option>
                  </select>
                  <input
                    className="h-9 w-full rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                    value={editableConfig.topology.controlPlane.name}
                    disabled={!canManage}
                    onChange={(event) => updateControlPlane({ name: event.target.value })}
                    placeholder="节点名称"
                  />
                </div>
                <textarea
                  className="mt-2 min-h-[72px] w-full rounded-md border border-white/15 bg-[#1f2129] px-3 py-2 text-sm text-white"
                  value={editableConfig.topology.controlPlane.responsibilities.join('\n')}
                  disabled={!canManage}
                  onChange={(event) =>
                    updateControlPlane({
                      responsibilities: event.target.value.split('\n').map((item) => item.trim()).filter(Boolean),
                    })
                  }
                  placeholder="每行一条职责"
                />
              </div>

              {editableConfig.topology.workerNodes.map((node, index) => (
                <div
                  key={node.id}
                  className="rounded-xl border border-white/10 bg-[#12131a]/80 p-3"
                >
                  <p className="mb-2 text-xs uppercase tracking-wide text-[#d5d5d5]">
                    工作节点 {index + 1}
                  </p>
                  <div className="grid gap-2 lg:grid-cols-[1fr_180px_180px]">
                    <input
                      className="h-9 w-full rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                      value={node.ipAddress}
                      disabled={!canManage}
                      onChange={(event) => updateWorkerNode(index, { ipAddress: event.target.value })}
                      placeholder="IP 地址"
                    />
                    <select
                      className="h-9 rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                      value={node.status}
                      disabled={!canManage}
                      onChange={(event) =>
                        updateWorkerNode(index, {
                          status: event.target.value as 'healthy' | 'warning' | 'offline',
                        })
                      }
                    >
                      <option value="healthy">健康</option>
                      <option value="warning">告警</option>
                      <option value="offline">离线</option>
                    </select>
                    <input
                      className="h-9 w-full rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                      value={node.name}
                      disabled={!canManage}
                      onChange={(event) => updateWorkerNode(index, { name: event.target.value })}
                      placeholder="节点名称"
                    />
                  </div>
                  <textarea
                    className="mt-2 min-h-[72px] w-full rounded-md border border-white/15 bg-[#1f2129] px-3 py-2 text-sm text-white"
                    value={node.responsibilities.join('\n')}
                    disabled={!canManage}
                    onChange={(event) =>
                      updateWorkerNode(index, {
                        responsibilities: event.target.value.split('\n').map((item) => item.trim()).filter(Boolean),
                      })
                    }
                    placeholder="每行一条职责"
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <div className="space-y-3 rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
              <p className="text-sm font-medium text-white">Harbor 策略</p>
              <input
                className="h-9 w-full rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                value={editableConfig.registry.endpoint}
                disabled={!canManage}
                onChange={(event) =>
                  setEditableConfig((current) => ({
                    ...current,
                    registry: { ...current.registry, endpoint: event.target.value },
                  }))
                }
                placeholder="harbor endpoint"
              />
              <select
                className="h-9 rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                value={editableConfig.registry.trustMode}
                disabled={!canManage}
                onChange={(event) =>
                  setEditableConfig((current) => ({
                    ...current,
                    registry: {
                      ...current.registry,
                      trustMode: event.target.value as 'http-insecure' | 'https-ca',
                    },
                  }))
                }
              >
                <option value="http-insecure">insecure registry</option>
                <option value="https-ca">CA 证书信任</option>
              </select>
              <textarea
                className="min-h-[72px] w-full rounded-md border border-white/15 bg-[#1f2129] px-3 py-2 text-sm text-white"
                value={editableConfig.registry.projectStrategy}
                disabled={!canManage}
                onChange={(event) =>
                  setEditableConfig((current) => ({
                    ...current,
                    registry: { ...current.registry, projectStrategy: event.target.value },
                  }))
                }
                placeholder="项目隔离策略"
              />
              <textarea
                className="min-h-[72px] w-full rounded-md border border-white/15 bg-[#1f2129] px-3 py-2 text-sm text-white"
                value={editableConfig.registry.retentionPolicy}
                disabled={!canManage}
                onChange={(event) =>
                  setEditableConfig((current) => ({
                    ...current,
                    registry: { ...current.registry, retentionPolicy: event.target.value },
                  }))
                }
                placeholder="保留策略"
              />
            </div>

            <div className="space-y-3 rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
              <p className="text-sm font-medium text-white">闭环通信策略</p>
              <div className="grid gap-3 sm:grid-cols-3">
                <select
                  className="h-9 rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                  value={editableConfig.networkPolicy.workspaceClosure ? 'enabled' : 'disabled'}
                  disabled={!canManage}
                  onChange={(event) =>
                    setEditableConfig((current) => ({
                      ...current,
                      networkPolicy: {
                        ...current.networkPolicy,
                        workspaceClosure: event.target.value === 'enabled',
                      },
                    }))
                  }
                >
                  <option value="enabled">工作区闭环启用</option>
                  <option value="disabled">工作区闭环关闭</option>
                </select>
                <select
                  className="h-9 rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                  value={editableConfig.networkPolicy.outboundInternetAccess}
                  disabled={!canManage}
                  onChange={(event) =>
                    setEditableConfig((current) => ({
                      ...current,
                      networkPolicy: {
                        ...current.networkPolicy,
                        outboundInternetAccess: event.target.value as 'disabled' | 'restricted' | 'enabled',
                      },
                    }))
                  }
                >
                  <option value="disabled">外网访问禁用</option>
                  <option value="restricted">外网访问受限</option>
                  <option value="enabled">外网访问允许</option>
                </select>
                <select
                  className="h-9 rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                  value={editableConfig.networkPolicy.externalDataExchange}
                  disabled={!canManage}
                  onChange={(event) =>
                    setEditableConfig((current) => ({
                      ...current,
                      networkPolicy: {
                        ...current.networkPolicy,
                        externalDataExchange: event.target.value as 'blocked' | 'manual-approval' | 'allowed',
                      },
                    }))
                  }
                >
                  <option value="blocked">外部交换阻断</option>
                  <option value="manual-approval">外部交换需审批</option>
                  <option value="allowed">外部交换允许</option>
                </select>
              </div>
              <textarea
                className="min-h-[72px] w-full rounded-md border border-white/15 bg-[#1f2129] px-3 py-2 text-sm text-white"
                value={editableConfig.networkPolicy.officeAccess}
                disabled={!canManage}
                onChange={(event) =>
                  setEditableConfig((current) => ({
                    ...current,
                    networkPolicy: { ...current.networkPolicy, officeAccess: event.target.value },
                  }))
                }
                placeholder="办公网访问规则"
              />
              <textarea
                className="min-h-[96px] w-full rounded-md border border-white/15 bg-[#1f2129] px-3 py-2 text-sm text-white"
                value={editableConfig.networkPolicy.notes.join('\n')}
                disabled={!canManage}
                onChange={(event) =>
                  setEditableConfig((current) => ({
                    ...current,
                    networkPolicy: {
                      ...current.networkPolicy,
                      notes: event.target.value.split('\n').map((item) => item.trim()).filter(Boolean),
                    },
                  }))
                }
                placeholder="每行一条策略备注"
              />
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
            <p className="text-sm font-medium text-white">默认发布策略</p>
            <div className="mt-3 grid gap-3 lg:grid-cols-2">
              <textarea
                className="min-h-[72px] w-full rounded-md border border-white/15 bg-[#1f2129] px-3 py-2 text-sm text-white"
                value={editableConfig.deploymentPolicy.namespaceStrategy}
                disabled={!canManage}
                onChange={(event) =>
                  setEditableConfig((current) => ({
                    ...current,
                    deploymentPolicy: {
                      ...current.deploymentPolicy,
                      namespaceStrategy: event.target.value,
                    },
                  }))
                }
                placeholder="命名空间策略"
              />
              <textarea
                className="min-h-[72px] w-full rounded-md border border-white/15 bg-[#1f2129] px-3 py-2 text-sm text-white"
                value={editableConfig.deploymentPolicy.ingressStrategy}
                disabled={!canManage}
                onChange={(event) =>
                  setEditableConfig((current) => ({
                    ...current,
                    deploymentPolicy: {
                      ...current.deploymentPolicy,
                      ingressStrategy: event.target.value,
                    },
                  }))
                }
                placeholder="服务暴露策略"
              />
            </div>
            <div className="mt-3 grid gap-3 md:grid-cols-3">
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  min={0}
                  className="h-9 w-full rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                  value={editableConfig.deploymentPolicy.defaultReplicaRange[0]}
                  disabled={!canManage}
                  onChange={(event) =>
                    setEditableConfig((current) => ({
                      ...current,
                      deploymentPolicy: {
                        ...current.deploymentPolicy,
                        defaultReplicaRange: [
                          Number(event.target.value || 0),
                          current.deploymentPolicy.defaultReplicaRange[1],
                        ],
                      },
                    }))
                  }
                />
                <input
                  type="number"
                  min={0}
                  className="h-9 w-full rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                  value={editableConfig.deploymentPolicy.defaultReplicaRange[1]}
                  disabled={!canManage}
                  onChange={(event) =>
                    setEditableConfig((current) => ({
                      ...current,
                      deploymentPolicy: {
                        ...current.deploymentPolicy,
                        defaultReplicaRange: [
                          current.deploymentPolicy.defaultReplicaRange[0],
                          Number(event.target.value || 0),
                        ],
                      },
                    }))
                  }
                />
              </div>
              <select
                className="h-9 rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                value={editableConfig.deploymentPolicy.defaultServiceType}
                disabled={!canManage}
                onChange={(event) =>
                  setEditableConfig((current) => ({
                    ...current,
                    deploymentPolicy: {
                      ...current.deploymentPolicy,
                      defaultServiceType: event.target.value as 'ClusterIP' | 'NodePort' | 'LoadBalancer',
                    },
                  }))
                }
              >
                <option value="ClusterIP">ClusterIP</option>
                <option value="NodePort">NodePort</option>
                <option value="LoadBalancer">LoadBalancer</option>
              </select>
              <textarea
                className="min-h-[72px] w-full rounded-md border border-white/15 bg-[#1f2129] px-3 py-2 text-sm text-white"
                value={editableConfig.deploymentPolicy.deliveryFlow.join('\n')}
                disabled={!canManage}
                onChange={(event) =>
                  setEditableConfig((current) => ({
                    ...current,
                    deploymentPolicy: {
                      ...current.deploymentPolicy,
                      deliveryFlow: event.target.value.split('\n').map((item) => item.trim()).filter(Boolean),
                    },
                  }))
                }
                placeholder="每行一条交付步骤"
              />
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-white">开发工具接入</p>
              <Button
                variant="outline"
                className="h-8 border-white/15 bg-white/5 text-white hover:bg-white/10"
                disabled={!canManage}
                onClick={addSupportedTool}
              >
                <Plus className="h-4 w-4" />
                新增工具
              </Button>
            </div>
            <div className="mt-3 space-y-3">
              {editableConfig.supportedTools.map((tool, index) => (
                <div
                  key={`${tool.name}-${index}`}
                  className="rounded-xl border border-white/10 bg-[#12131a]/80 p-3"
                >
                  <div className="grid gap-2 lg:grid-cols-[1.2fr_140px_140px_auto]">
                    <input
                      className="h-9 w-full rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                      value={tool.name}
                      disabled={!canManage}
                      onChange={(event) => updateSupportedTool(index, { name: event.target.value })}
                      placeholder="工具名称"
                    />
                    <select
                      className="h-9 rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                      value={tool.category}
                      disabled={!canManage}
                      onChange={(event) =>
                        updateSupportedTool(index, {
                          category: event.target.value as 'editor' | 'notebook' | 'container' | 'cli',
                        })
                      }
                    >
                      <option value="editor">IDE</option>
                      <option value="notebook">Notebook</option>
                      <option value="container">容器</option>
                      <option value="cli">CLI</option>
                    </select>
                    <select
                      className="h-9 rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                      value={tool.status}
                      disabled={!canManage}
                      onChange={(event) =>
                        updateSupportedTool(index, {
                          status: event.target.value as 'ready' | 'guide-only' | 'planned',
                        })
                      }
                    >
                      <option value="ready">可直接接入</option>
                      <option value="guide-only">配置指引</option>
                      <option value="planned">规划中</option>
                    </select>
                    <Button
                      variant="ghost"
                      className="h-9 text-amber-200 hover:bg-amber-500/10 hover:text-amber-100"
                      disabled={!canManage || editableConfig.supportedTools.length <= 1}
                      onClick={() => removeSupportedTool(index)}
                    >
                      <Trash2 className="h-4 w-4" />
                      删除
                    </Button>
                  </div>
                  <textarea
                    className="mt-2 min-h-[72px] w-full rounded-md border border-white/15 bg-[#1f2129] px-3 py-2 text-sm text-white"
                    value={tool.integration}
                    disabled={!canManage}
                    onChange={(event) => updateSupportedTool(index, { integration: event.target.value })}
                    placeholder="接入说明"
                  />
                </div>
              ))}
            </div>
          </div>

          {platformConfigFeedback ? (
            <div
              className={cn(
                'rounded-xl border p-3 text-sm',
                platformConfigFeedback.tone === 'success'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
              )}
            >
              {platformConfigFeedback.message}
            </div>
          ) : null}
          {platformConfigChangedKeys.length ? (
            <div className="rounded-xl border border-white/10 bg-[#1f2129]/70 p-3 text-sm text-[#d5d5d5]">
              <p className="text-white">本次更新字段</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {platformConfigChangedKeys.map((key) => (
                  <Badge key={key} variant="secondary" className="bg-white/10 text-[#d5d5d5]">
                    {key}
                  </Badge>
                ))}
              </div>
            </div>
          ) : null}
          {platformConfigRestartRequired ? (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">
              当前修改涉及 Ingress/Registry 关键参数，建议重启平台服务并重新执行一次自检与预检。
            </div>
          ) : null}
          <div className="rounded-xl border border-white/10 bg-[#1f2129]/70 p-3 text-sm text-[#d5d5d5]">
            <div className="flex items-center justify-between gap-2">
              <p className="text-white">配置变更审计</p>
              <Button
                variant="outline"
                className="h-8 border-white/15 bg-white/5 text-white hover:bg-white/10"
                onClick={() => void loadPlatformConfigAuditLogs()}
                disabled={loadingPlatformConfigAuditLogs}
              >
                <RefreshCcw className={cn('h-3.5 w-3.5', loadingPlatformConfigAuditLogs && 'animate-spin')} />
                刷新
              </Button>
            </div>
            {platformConfigAuditError ? (
              <p className="mt-2 text-xs text-amber-200">{platformConfigAuditError}</p>
            ) : null}
            <div className="mt-2 space-y-2">
              {platformConfigAuditLogs.length ? (
                platformConfigAuditLogs.map((log) => (
                  <div
                    key={log.id}
                    className="rounded-lg border border-white/10 bg-[#12131a]/70 px-3 py-2 text-xs text-[#d5d5d5]"
                  >
                    <p className="text-white">
                      {new Date(log.timestamp).toLocaleString('zh-CN')} · {log.userName}
                    </p>
                    <p className="mt-1">
                      {log.action} · {log.details}
                    </p>
                  </div>
                ))
              ) : (
                <p className="text-xs text-[#d5d5d5]">
                  {loadingPlatformConfigAuditLogs ? '正在加载配置变更日志...' : '暂无配置变更记录。'}
                </p>
              )}
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#1f2129]/70 p-3 text-sm text-[#d5d5d5]">
            <div className="flex items-center justify-between gap-2">
              <p className="text-white">配置版本记录（可回滚）</p>
              <Button
                variant="outline"
                className="h-8 border-white/15 bg-white/5 text-white hover:bg-white/10"
                onClick={() => void loadPlatformConfigHistory()}
                disabled={loadingPlatformConfigHistory}
              >
                <RefreshCcw className={cn('h-3.5 w-3.5', loadingPlatformConfigHistory && 'animate-spin')} />
                刷新
              </Button>
            </div>
            {platformConfigHistoryError ? (
              <p className="mt-2 text-xs text-amber-200">{platformConfigHistoryError}</p>
            ) : null}
            <div className="mt-2 space-y-2">
              {platformConfigHistory.length ? (
                platformConfigHistory.map((record) => (
                  <div
                    key={record.id}
                    className="rounded-lg border border-white/10 bg-[#12131a]/70 px-3 py-2 text-xs"
                  >
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <p className="text-white">
                          {new Date(record.createdAt).toLocaleString('zh-CN')} · {record.requestedBy.name}
                          {' '}· {record.action === 'rollback' ? '回滚' : '更新'}
                        </p>
                        <p className="mt-1">
                          变更字段: {record.changedKeys.join(', ') || '无'}
                          {record.restartRequired ? ' · 需重启' : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="outline"
                          className="h-8 border-white/15 bg-white/5 text-white hover:bg-white/10"
                          disabled={runningRollbackPrecheckRecordId === record.id}
                          onClick={() => void runRollbackPrecheck(record)}
                        >
                          {runningRollbackPrecheckRecordId === record.id ? '预检中...' : '回滚预检'}
                        </Button>
                        <Button
                          variant="outline"
                          className="h-8 border-amber-500/40 bg-amber-500/10 text-amber-100 hover:bg-amber-500/20"
                          disabled={
                            !canManage
                            || currentUser?.role !== 'admin'
                            || rollingBackPlatformRecordId === record.id
                            || runningRollbackPrecheckRecordId === record.id
                          }
                          onClick={() => void rollbackPlatformConfig(record)}
                        >
                          {rollingBackPlatformRecordId === record.id ? '回滚中...' : '回滚到该版本'}
                        </Button>
                      </div>
                    </div>
                    {canManage && currentUser?.role !== 'admin' ? (
                      <div className="mt-2 rounded-md border border-white/10 bg-[#1f2129]/80 p-2">
                        <p className="text-[11px] text-[#d5d5d5]">提交回滚审批（管理员审批后执行）</p>
                        <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
                          <input
                            className="h-8 w-full rounded-md border border-white/15 bg-[#12131a] px-2 text-[11px] text-white placeholder:text-[#a0a0a0]"
                            value={rollbackApprovalReasonByRecord[record.id] || ''}
                            onChange={(event) =>
                              setRollbackApprovalReasonByRecord((current) => ({
                                ...current,
                                [record.id]: event.target.value,
                              }))
                            }
                            placeholder="填写原因（可选），例如：回滚后需重新验证 Harbor 鉴权配置"
                          />
                          <Button
                            variant="outline"
                            className="h-8 border-white/15 bg-white/5 text-white hover:bg-white/10"
                            disabled={submittingRollbackApprovalRecordId === record.id}
                            onClick={() => void submitRollbackApproval(record)}
                          >
                            {submittingRollbackApprovalRecordId === record.id ? '提交中...' : '提交审批'}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                    {rollbackPrecheckByRecordId[record.id] ? (
                      <div className="mt-2 rounded-md border border-white/10 bg-[#1f2129]/80 p-2 text-[11px] text-[#d5d5d5]">
                        <p className="text-white">
                          预检: 风险={rollbackPrecheckByRecordId[record.id].riskLevel} · 变更={rollbackPrecheckByRecordId[record.id].changedKeyCount} 项 ·
                          {rollbackPrecheckByRecordId[record.id].preflight?.summary
                            ? ` 预检失败=${rollbackPrecheckByRecordId[record.id].preflight?.summary?.failed}`
                            : ` ${rollbackPrecheckByRecordId[record.id].preflight?.message || '无预检信息'}`}
                        </p>
                        <p className="mt-1 text-[#d5d5d5]">
                          字段预览: {rollbackPrecheckByRecordId[record.id].changedKeysPreview.join(', ') || '无'}
                        </p>
                      </div>
                    ) : null}
                  </div>
                ))
              ) : (
                <p className="text-xs text-[#d5d5d5]">
                  {loadingPlatformConfigHistory ? '正在加载配置版本...' : '暂无配置版本记录。'}
                </p>
              )}
            </div>
          </div>
          {canReviewRollbackApproval ? (
            <div className="rounded-xl border border-white/10 bg-[#1f2129]/70 p-3 text-sm text-[#d5d5d5]">
              <div className="flex items-center justify-between gap-2">
                <p className="text-white">回滚审批单</p>
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-amber-200">
                    待审批 {pendingRollbackApprovals.length}
                  </Badge>
                  <Button
                    variant="outline"
                    className="h-8 border-amber-500/30 bg-amber-500/10 text-amber-100 hover:bg-amber-500/20"
                    onClick={() => void remindOverdueRollbackApprovals()}
                    disabled={remindingOverdueRollbackApprovals}
                  >
                    {remindingOverdueRollbackApprovals ? '催办中...' : '批量催办'}
                  </Button>
                  <Button
                    variant="outline"
                    className="h-8 border-white/15 bg-white/5 text-white hover:bg-white/10"
                    onClick={() => void loadPlatformRollbackApprovals()}
                    disabled={loadingPlatformRollbackApprovals}
                  >
                    <RefreshCcw className={cn('h-3.5 w-3.5', loadingPlatformRollbackApprovals && 'animate-spin')} />
                    刷新
                  </Button>
                  <Button
                    variant="outline"
                    className="h-8 border-white/15 bg-white/5 text-white hover:bg-white/10"
                  onClick={exportRollbackApprovals}
                  >
                    导出
                  </Button>
                </div>
              </div>
              <div className="mt-2 grid gap-2 sm:grid-cols-[160px_1fr]">
                <select
                  className="h-8 rounded-md border border-white/15 bg-[#12131a] px-2 text-xs text-white"
                  value={rollbackApprovalStatusFilter}
                  onChange={(event) => {
                    const value = event.target.value as 'all' | 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';
                    setRollbackApprovalStatusFilter(value);
                    setRollbackApprovalPage(1);
                    void loadPlatformRollbackApprovals({ status: value });
                  }}
                >
                  <option value="all">全部状态</option>
                  <option value="pending">待审批</option>
                  <option value="executed">已执行</option>
                  <option value="rejected">已驳回</option>
                  <option value="failed">执行失败</option>
                  <option value="approved">已批准</option>
                </select>
                <input
                  className="h-8 w-full rounded-md border border-white/15 bg-[#12131a] px-2 text-xs text-white placeholder:text-[#a0a0a0]"
                  value={rollbackApprovalKeyword}
                  onChange={(event) => {
                    setRollbackApprovalKeyword(event.target.value);
                    setRollbackApprovalPage(1);
                  }}
                  placeholder="搜索审批单ID / 版本ID / 申请人 / 原因"
                />
              </div>
              {platformRollbackApprovalsError ? (
                <p className="mt-2 text-xs text-amber-200">{platformRollbackApprovalsError}</p>
              ) : null}
              <div className="mt-2 space-y-2">
                {pagedRollbackApprovals.length ? (
                  pagedRollbackApprovals.map((request) => (
                    <div
                      key={request.id}
                      className="rounded-lg border border-white/10 bg-[#12131a]/70 px-3 py-2 text-xs"
                    >
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                          <p className="text-white">
                            {request.id} · 目标版本 {request.recordId} · 申请人 {request.requestedBy.name}
                          </p>
                          <p className="mt-1 text-[#d5d5d5]">
                            状态: {request.status} · 创建时间 {new Date(request.createdAt).toLocaleString('zh-CN')}
                          </p>
                          {request.reason ? <p className="mt-1 text-[#d5d5d5]">原因: {request.reason}</p> : null}
                          {request.reviewComment ? (
                            <p className="mt-1 text-[#d5d5d5]">审批意见: {request.reviewComment}</p>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            className="h-8 w-[220px] rounded-md border border-white/15 bg-[#1f2129] px-2 text-[11px] text-white placeholder:text-[#a0a0a0]"
                            value={rollbackApprovalReviewCommentById[request.id] || ''}
                            onChange={(event) =>
                              setRollbackApprovalReviewCommentById((current) => ({
                                ...current,
                                [request.id]: event.target.value,
                              }))
                            }
                            placeholder="审批意见（可选）"
                          />
                          <Button
                            variant="outline"
                            className="h-8 border-emerald-500/40 bg-emerald-500/10 text-emerald-100 hover:bg-emerald-500/20"
                            disabled={request.status !== 'pending' || processingRollbackApprovalId === request.id}
                            onClick={() => void approveRollbackApproval(request)}
                          >
                            {processingRollbackApprovalId === request.id ? '处理中...' : '审批并执行'}
                          </Button>
                          <Button
                            variant="outline"
                            className="h-8 border-amber-500/40 bg-amber-500/10 text-amber-100 hover:bg-amber-500/20"
                            disabled={request.status !== 'pending' || processingRollbackApprovalId === request.id}
                            onClick={() => void rejectRollbackApproval(request)}
                          >
                            驳回
                          </Button>
                        </div>
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-[#d5d5d5]">
                    {loadingPlatformRollbackApprovals ? '正在加载审批单...' : '当前筛选条件下暂无回滚审批单。'}
                  </p>
                )}
              </div>
              {filteredRollbackApprovals.length > rollbackApprovalPageSize ? (
                <div className="mt-2 flex items-center justify-between text-xs text-[#d5d5d5]">
                  <p>
                    第 {rollbackApprovalCurrentPage}/{rollbackApprovalTotalPages} 页 · 共 {filteredRollbackApprovals.length} 条
                  </p>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      className="h-8 border-white/15 bg-white/5 text-white hover:bg-white/10"
                      disabled={rollbackApprovalCurrentPage <= 1}
                      onClick={() => setRollbackApprovalPage((current) => Math.max(1, current - 1))}
                    >
                      上一页
                    </Button>
                    <Button
                      variant="outline"
                      className="h-8 border-white/15 bg-white/5 text-white hover:bg-white/10"
                      disabled={rollbackApprovalCurrentPage >= rollbackApprovalTotalPages}
                      onClick={() =>
                        setRollbackApprovalPage((current) => Math.min(rollbackApprovalTotalPages, current + 1))
                      }
                    >
                      下一页
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
          {!canManage ? <p className="text-xs text-amber-300">{WRITE_PERMISSION_HINT}</p> : null}
        </CardContent>
      </Card>

      <div className="grid gap-6 2xl:grid-cols-12">
        <Card className="min-w-0 border-[#474951] bg-[#474951]/40 2xl:col-span-7">
          <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="flex items-center gap-2 text-white">
                <Activity className="h-5 w-5 text-[#ff6a3d]" />
                运行时 Provider 状态
              </CardTitle>
              <p className="mt-2 text-sm text-[#d5d5d5]">
                当前前后端实际运行模式，以服务端返回结果为准。
              </p>
            </div>
            <Button
              variant="outline"
              className="border-white/15 bg-white/5 text-white hover:bg-white/10"
              onClick={() => void loadRuntime()}
              disabled={loadingRuntime}
            >
              <RefreshCcw className={cn('h-4 w-4', loadingRuntime && 'animate-spin')} />
              刷新状态
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            {runtimeError ? (
              <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200">
                {runtimeError}
              </div>
            ) : null}
            <div className="grid gap-3 md:grid-cols-3">
              {runtime ? (
                Object.entries(runtime.providers).map(([key, provider]) => (
                  <div key={key} className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
                    <div className="flex items-center justify-between gap-3">
                      <p className="font-medium text-white uppercase">{key}</p>
                      <StatusBadge
                        label={provider.provider === 'real' ? 'REAL' : provider.provider.toUpperCase()}
                        tone={provider.provider === 'real' ? 'success' : 'default'}
                      />
                    </div>
                    <div className="mt-3 space-y-2 break-all text-sm text-[#d5d5d5]">
                      {'configured' in provider ? (
                        <p>
                          配置状态: {provider.configured ? '已就绪' : '待补齐'}
                        </p>
                      ) : null}
                      {'missingConfig' in provider && provider.missingConfig?.length ? (
                        <p>缺失配置: {provider.missingConfig.join(', ')}</p>
                      ) : null}
                      {'initError' in provider && provider.initError ? (
                        <p>初始化错误: {provider.initError}</p>
                      ) : null}
                      {'authMode' in provider && provider.authMode ? <p>认证方式: {provider.authMode}</p> : null}
                      {'endpoint' in provider && provider.endpoint ? <p>Endpoint: {provider.endpoint}</p> : null}
                      {'apiBaseUrl' in provider && provider.apiBaseUrl ? <p>API: {provider.apiBaseUrl}</p> : null}
                      {'clusterName' in provider && provider.clusterName ? <p>集群: {provider.clusterName}</p> : null}
                      {'kubeconfig' in provider && provider.kubeconfig ? <p>Kubeconfig: {provider.kubeconfig}</p> : null}
                    </div>
                  </div>
                ))
              ) : (
                <div className="rounded-2xl border border-dashed border-white/10 bg-[#1f2129]/50 p-4 text-sm text-[#d5d5d5] md:col-span-3">
                  {loadingRuntime ? '正在读取运行时状态...' : '运行时状态尚未加载。'}
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="min-w-0 border-[#474951] bg-[#474951]/40 2xl:col-span-5">
          <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="flex items-center gap-2 text-white">
                <CheckCircle2 className="h-5 w-5 text-[#ff6a3d]" />
                联调自检与预检
              </CardTitle>
              <p className="mt-2 text-sm text-[#d5d5d5]">
                页面内执行 provider 自检与 real-mode 预检（默认只读 smoke）。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                className="bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90"
                onClick={() => void runSelfCheck()}
                disabled={!canManage || runningSelfCheck}
              >
                <RefreshCcw className={cn('h-4 w-4', runningSelfCheck && 'animate-spin')} />
                执行自检
              </Button>
              <Button
                variant="outline"
                className="border-white/15 bg-white/5 text-white hover:bg-white/10"
                onClick={() => void runPreflight()}
                disabled={!canManage || runningPreflight}
              >
                <RefreshCcw className={cn('h-4 w-4', runningPreflight && 'animate-spin')} />
                执行预检
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4 text-sm text-[#d5d5d5]">
              <p>最近执行: {formatTimestamp(selfCheckReport?.checkedAt)}</p>
              {selfCheckReport ? (
                <p className="mt-2">
                  通过 {selfCheckReport.summary.passed} 项，跳过 {selfCheckReport.summary.skipped} 项，失败 {selfCheckReport.summary.failed} 项。
                </p>
              ) : (
                <p className="mt-2">当前尚无页面内自检记录，可直接执行一次。</p>
              )}
            </div>
            {selfCheckError ? (
              <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200">
                {selfCheckError}
              </div>
            ) : null}
            <div className="space-y-3">
              {selfCheckReport?.results?.length ? (
                selfCheckReport.results.map((item) => (
                  <div
                    key={`${item.name}-${item.provider}`}
                    className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {item.status === 'failed' ? (
                        <XCircle className="h-4 w-4 text-amber-300" />
                      ) : (
                        <CheckCircle2 className="h-4 w-4 text-emerald-300" />
                      )}
                      <p className="font-medium text-white">{item.name}</p>
                      <StatusBadge label={item.provider.toUpperCase()} />
                      <StatusBadge
                        label={item.status === 'passed' ? '通过' : item.status === 'failed' ? '失败' : '跳过'}
                        tone={getCheckTone(item.status)}
                      />
                    </div>
                    <p className="mt-2 text-sm text-[#d5d5d5]">{item.details}</p>
                  </div>
                ))
              ) : (
                <div className="rounded-2xl border border-dashed border-white/10 bg-[#1f2129]/50 p-4 text-sm text-[#d5d5d5]">
                  执行后会在这里展示每个 provider 的检查结果。
                </div>
              )}
            </div>
            <div className="h-px bg-white/10" />
            <div className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4 text-sm text-[#d5d5d5]">
              <p>最近预检: {formatTimestamp(preflightReport?.checkedAt)}</p>
              {preflightReport ? (
                <p className="mt-2">
                  通过 {preflightReport.summary.passed} 项，跳过 {preflightReport.summary.skipped} 项，失败 {preflightReport.summary.failed} 项。
                </p>
              ) : (
                <p className="mt-2">当前尚无页面内预检记录。</p>
              )}
            </div>
            {preflightError ? (
              <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200">
                {preflightError}
              </div>
            ) : null}
            <div className="grid gap-2 rounded-2xl border border-white/10 bg-[#1f2129]/70 p-3 sm:grid-cols-[1fr_1fr]">
              <input
                className="h-9 rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                placeholder="整改单负责人"
                value={ticketAssignee}
                disabled={!canManage}
                onChange={(event) => setTicketAssignee(event.target.value)}
              />
              <input
                type="date"
                className="h-9 rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                value={ticketDueDate}
                disabled={!canManage}
                onChange={(event) => setTicketDueDate(event.target.value)}
              />
            </div>
            {!canManage ? <p className="text-xs text-amber-300">{WRITE_PERMISSION_HINT}</p> : null}
            <div className="space-y-3">
              {preflightReport?.results?.length ? (
                preflightReport.results.map((item) => (
                  <div
                    key={`preflight-${item.name}`}
                    className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {item.status === 'failed' ? (
                        <XCircle className="h-4 w-4 text-amber-300" />
                      ) : (
                        <CheckCircle2 className="h-4 w-4 text-emerald-300" />
                      )}
                      <p className="font-medium text-white">{item.name}</p>
                      <StatusBadge
                        label={item.status === 'passed' ? '通过' : item.status === 'failed' ? '失败' : '跳过'}
                        tone={getCheckTone(item.status)}
                      />
                    </div>
                    <p className="mt-2 text-sm text-[#d5d5d5]">{item.detail}</p>
                    {item.status === 'failed' ? (
                      <div className="mt-3 space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3">
                        <p className="text-xs text-amber-100">
                          {getPreflightRecommendation(item.name, item.detail).summary}
                        </p>
                        {getPreflightRecommendation(item.name, item.detail).commands.map((command) => (
                          <div
                            key={`${item.name}-${command}`}
                            className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#1f2129]/80 px-2 py-1 text-xs text-[#d5d5d5]"
                          >
                            <code className="truncate">{command}</code>
                            <Button
                              variant="ghost"
                              className="h-7 px-2 text-xs text-white hover:bg-white/10"
                              onClick={() => void copyText(command)}
                            >
                              <Copy className="h-3 w-3" />
                              {copiedCommand === command ? '已复制' : '复制'}
                            </Button>
                          </div>
                        ))}
                        <Button
                          variant="outline"
                          className="mt-1 border-amber-500/40 bg-amber-500/10 text-amber-100 hover:bg-amber-500/20"
                          onClick={() =>
                            void createRemediationTicket(
                              item.name,
                              getPreflightRecommendation(item.name, item.detail).summary
                            )
                          }
                          disabled={!canManage || creatingTicketForStep === item.name}
                        >
                          {creatingTicketForStep === item.name ? '创建中...' : '生成整改单'}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ))
              ) : (
                <div className="rounded-2xl border border-dashed border-white/10 bg-[#1f2129]/50 p-4 text-sm text-[#d5d5d5]">
                  执行后会在这里展示 preflight 的逐项结果。
                </div>
              )}
            </div>
            <div className="h-px bg-white/10" />
            <div className="space-y-3">
              <p className="text-sm font-medium text-white">最近预检历史</p>
              <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto_auto]">
                <select
                  className="h-9 rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                  value={preflightHistoryStatusFilter}
                  onChange={(event) => setPreflightHistoryStatusFilter(event.target.value as 'all' | 'passed' | 'failed')}
                >
                  <option value="all">全部状态</option>
                  <option value="failed">仅失败</option>
                  <option value="passed">仅通过</option>
                </select>
                <input
                  className="h-9 rounded-md border border-white/15 bg-[#1f2129] px-3 text-sm text-white"
                  placeholder="按执行人筛选"
                  value={preflightHistoryRequesterFilter}
                  onChange={(event) => setPreflightHistoryRequesterFilter(event.target.value)}
                />
                <Button
                  variant="outline"
                  className="border-white/15 bg-white/5 text-white hover:bg-white/10"
                  onClick={() => void loadPreflightHistory()}
                  disabled={loadingPreflightHistory}
                >
                  <RefreshCcw className={cn('h-4 w-4', loadingPreflightHistory && 'animate-spin')} />
                  应用筛选
                </Button>
                <Button
                  variant="outline"
                  className="border-white/15 bg-white/5 text-white hover:bg-white/10"
                  onClick={() => {
                    setPreflightHistoryStatusFilter('all');
                    setPreflightHistoryRequesterFilter('');
                    void loadPreflightHistory({ status: 'all', requestedBy: '' });
                  }}
                  disabled={loadingPreflightHistory}
                >
                  重置
                </Button>
              </div>
            </div>
            <div className="space-y-2">
              {preflightHistory.length ? (
                preflightHistory.map((record) => (
                  <div
                    key={record.id}
                    className="flex flex-col gap-2 rounded-2xl border border-white/10 bg-[#1f2129]/80 p-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="text-sm text-[#d5d5d5]">
                      <p className="text-white">
                        {new Date(record.createdAt).toLocaleString('zh-CN')} · {record.requestedBy.name}
                      </p>
                      <p className="mt-1">
                        通过 {record.summary.passed} / 跳过 {record.summary.skipped} / 失败 {record.summary.failed}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        className={cn(
                          'border-white/15 bg-white/5 text-white hover:bg-white/10',
                          preflightCompareLeftId === record.id && 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                        )}
                        onClick={() => setPreflightCompareLeftId(record.id)}
                      >
                        设为A
                      </Button>
                      <Button
                        variant="outline"
                        className={cn(
                          'border-white/15 bg-white/5 text-white hover:bg-white/10',
                          preflightCompareRightId === record.id && 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                        )}
                        onClick={() => setPreflightCompareRightId(record.id)}
                      >
                        设为B
                      </Button>
                      <Button
                        variant="outline"
                        className="border-white/15 bg-white/5 text-white hover:bg-white/10"
                        onClick={() => void downloadPreflightHistory(record)}
                        disabled={downloadingPreflightId === record.id}
                      >
                        <Download className="h-4 w-4" />
                        导出记录
                      </Button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="rounded-2xl border border-dashed border-white/10 bg-[#1f2129]/50 p-4 text-sm text-[#d5d5d5]">
                  {loadingPreflightHistory ? '正在加载预检历史...' : '暂无预检历史记录。'}
                </div>
              )}
            </div>
            <div className="h-px bg-white/10" />
            <div className="space-y-3 rounded-2xl border border-white/10 bg-[#1f2129]/70 p-4">
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium text-white">预检差异对比</p>
                <Button
                  variant="outline"
                  className="border-white/15 bg-white/5 text-white hover:bg-white/10"
                  onClick={() => void comparePreflightHistory()}
                  disabled={comparingPreflight}
                >
                  <RefreshCcw className={cn('h-4 w-4', comparingPreflight && 'animate-spin')} />
                  执行对比
                </Button>
              </div>
              <p className="text-xs text-[#d5d5d5]">
                A: {preflightCompareLeftId || '未选择'} · B: {preflightCompareRightId || '未选择'}
              </p>
              {preflightComparisonError ? (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                  {preflightComparisonError}
                </div>
              ) : null}
              {preflightComparison ? (
                <div className="space-y-2 text-sm text-[#d5d5d5]">
                  <p className="text-white">
                    A({new Date(preflightComparison.left.createdAt).toLocaleString('zh-CN')}) → B({new Date(preflightComparison.right.createdAt).toLocaleString('zh-CN')})
                  </p>
                  <p>
                    失败变化: <span className={cn(preflightComparison.delta.failed <= 0 ? 'text-emerald-300' : 'text-amber-300')}>{formatDelta(preflightComparison.delta.failed)}</span>
                    {' '}| 通过变化: <span className="text-white">{formatDelta(preflightComparison.delta.passed)}</span>
                  </p>
                  <p>状态变化步骤数: <span className="text-white">{preflightComparison.changedSteps.length}</span></p>
                </div>
              ) : (
                <p className="text-xs text-[#d5d5d5]">选择两条历史记录后可查看差异。</p>
              )}
            </div>
            <div className="h-px bg-white/10" />
            <div className="space-y-3 rounded-2xl border border-white/10 bg-[#1f2129]/70 p-4">
              <div className="rounded-xl border border-white/10 bg-[#1f2129]/80 p-3 text-sm text-[#d5d5d5]">
                <p className="text-white">整改工单已迁移至「运维监控」模块统一处置。</p>
                <p className="mt-1 text-xs text-[#d5d5d5]">
                  你可在运维监控里查看工单统计、展开详情、更新状态并追加评论。
                </p>
                <Button
                  className="mt-3 bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90"
                  onClick={() => setActiveModule('monitor')}
                >
                  前往运维监控
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 2xl:grid-cols-12">
        <Card className="min-w-0 border-[#474951] bg-[#474951]/40 2xl:col-span-8">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-white">
              <Network className="h-5 w-5 text-[#ff6a3d]" />
              基础设施拓扑
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {topologyNodes.map((node) => (
              <div
                key={node.id}
                className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-base font-medium text-white">{node.name}</p>
                  <StatusBadge label={node.role === 'master' ? '主节点' : '工作节点'} />
                  <StatusBadge
                    label={node.status === 'healthy' ? '健康' : node.status === 'warning' ? '告警' : '离线'}
                    tone={node.status === 'healthy' ? 'success' : 'warning'}
                  />
                </div>
                <p className="mt-2 text-sm text-[#d5d5d5]">IP: {node.ipAddress}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {node.responsibilities.map((item) => (
                    <Badge key={item} variant="secondary" className="bg-white/8 text-[#d5d5d5]">
                      {item}
                    </Badge>
                  ))}
                </div>
              </div>
            ))}
            <div className="rounded-2xl border border-dashed border-[#ff6a3d]/40 bg-[#ff6a3d]/8 p-4">
              <div className="flex items-center gap-2">
                <Globe className="h-4 w-4 text-[#ff6a3d]" />
                <p className="font-medium text-white">办公网访问入口</p>
              </div>
              <p className="mt-2 text-sm text-[#d5d5d5]">
                {platformProfile.topology.officeIngress.domain} · {platformProfile.topology.officeIngress.protocol.toUpperCase()}
              </p>
              <p className="mt-1 text-sm text-[#d5d5d5]">
                {platformProfile.topology.officeIngress.description}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  className="border-white/15 bg-white/5 text-white hover:bg-white/10"
                  onClick={() => void downloadPlatformIngressManifest()}
                  disabled={downloadingPlatformIngress}
                >
                  <Download className="h-4 w-4" />
                  {downloadingPlatformIngress ? '下载中...' : '下载平台 Ingress YAML'}
                </Button>
                <Button
                  className="bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90"
                  onClick={() => void deployPlatformIngress()}
                  disabled={!canDeployPlatformIngress || deployingPlatformIngress}
                >
                  <Route className={cn('h-4 w-4', deployingPlatformIngress && 'animate-pulse')} />
                  {deployingPlatformIngress ? '下发中...' : '一键下发到 K8s'}
                </Button>
                <Button
                  variant="outline"
                  className="border-white/15 bg-white/5 text-white hover:bg-white/10"
                  onClick={() => void verifyPlatformIngressStatus()}
                  disabled={!platformIngressDeployResult || verifyingPlatformIngress}
                >
                  <RefreshCcw className={cn('h-4 w-4', verifyingPlatformIngress && 'animate-spin')} />
                  {verifyingPlatformIngress ? '校验中...' : '刷新校验'}
                </Button>
                <Button
                  variant="ghost"
                  className="text-xs text-[#d5d5d5] hover:bg-white/10 hover:text-white"
                  onClick={() => void copyText('kubectl apply -f platform-office-ingress.yaml')}
                >
                  <Copy className="h-3.5 w-3.5" />
                  {copiedCommand === 'kubectl apply -f platform-office-ingress.yaml' ? '已复制命令' : '复制部署命令'}
                </Button>
              </div>
              {platformIngressDownloadError ? (
                <p className="mt-2 text-xs text-amber-200">{platformIngressDownloadError}</p>
              ) : null}
              {platformIngressVerifyTimedOut ? (
                <div className="mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-200">
                  <p>60 秒内仍有资源未就绪，请检查 Pod 事件、镜像拉取与 Ingress 控制器状态。</p>
                  <Button
                    variant="ghost"
                    className="mt-1 h-7 px-2 text-xs text-amber-100 hover:bg-amber-500/20"
                    onClick={jumpToMonitorWithContext}
                  >
                    去运维监控查看
                  </Button>
                </div>
              ) : null}
              {platformIngressDeployResult ? (
                <div className="mt-3 space-y-2 rounded-xl border border-white/10 bg-[#1f2129]/80 p-3 text-xs">
                  <p className="text-emerald-300">
                    下发完成: ns={platformIngressDeployResult.namespace} · mode={platformIngressDeployResult.mode}
                  </p>
                  <p className="text-[#d5d5d5]">
                    校验轮询: {platformIngressVerifyAttempts}/{PLATFORM_INGRESS_VERIFY_MAX_ATTEMPTS}
                  </p>
                  <p className="text-[#d5d5d5]">
                    变更结果: deploy={platformIngressDeployResult.resources.deployment} · svc={platformIngressDeployResult.resources.service} · ingress={platformIngressDeployResult.resources.ingress}
                  </p>
                  {([
                    ['namespace', platformIngressDeployResult.verification.namespace],
                    ['deployment', platformIngressDeployResult.verification.deployment],
                    ['service', platformIngressDeployResult.verification.service],
                    ['ingress', platformIngressDeployResult.verification.ingress],
                  ] as const).map(([name, item]) => (
                    <div
                      key={name}
                      className="flex flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-[#12131a]/80 px-2 py-1"
                    >
                      <StatusBadge label={name} />
                      <StatusBadge label={item.status} tone={getIngressVerificationTone(item.status)} />
                      <span className="text-[#d5d5d5]">{item.detail}</span>
                    </div>
                  ))}
                </div>
              ) : null}
              {!canDeployPlatformIngress ? (
                <p className="mt-1 text-xs text-[#d5d5d5]">下发权限: 仅管理员可执行</p>
              ) : null}
            </div>
          </CardContent>
        </Card>

        <div className="min-w-0 space-y-6 2xl:col-span-4">
          <Card className="border-[#474951] bg-[#474951]/40">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-white">
                <Container className="h-5 w-5 text-[#ff6a3d]" />
                Harbor 配置基线
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm text-[#d5d5d5]">
              <div className="rounded-xl bg-[#1f2129]/80 p-4">
                <p className="text-xs uppercase tracking-[0.2em] text-[#d5d5d5]/70">Endpoint</p>
                <p className="mt-2 text-white">{platformProfile.registry.endpoint}</p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
                <div className="rounded-xl bg-[#1f2129]/80 p-4">
                  <p className="flex items-center gap-2 text-white">
                    <Blocks className="h-4 w-4 text-[#ff6a3d]" />
                    项目策略
                  </p>
                  <p className="mt-2">{platformProfile.registry.projectStrategy}</p>
                </div>
                <div className="rounded-xl bg-[#1f2129]/80 p-4">
                  <p className="flex items-center gap-2 text-white">
                    <ShieldCheck className="h-4 w-4 text-[#ff6a3d]" />
                    信任模式
                  </p>
                  <p className="mt-2">
                    {platformProfile.registry.trustMode === 'http-insecure' ? '本地 Docker 配置 insecure registry' : '下发 CA 证书信任'}
                  </p>
                </div>
              </div>
              <div className="rounded-xl bg-[#1f2129]/80 p-4">
                <p className="text-white">保留策略</p>
                <p className="mt-2">{platformProfile.registry.retentionPolicy}</p>
              </div>
            </CardContent>
          </Card>

          <Card className="border-[#474951] bg-[#474951]/40">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-white">
                <Lock className="h-5 w-5 text-[#ff6a3d]" />
                闭环通信规则
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm text-[#d5d5d5]">
              <div className="flex flex-wrap gap-2">
                <StatusBadge label="工作区闭环" tone="success" />
                <StatusBadge label="外网主动通信禁用" tone="success" />
                <StatusBadge label="外部交换默认阻断" />
              </div>
              <p>{platformProfile.networkPolicy.officeAccess}</p>
              {platformProfile.networkPolicy.notes.map((note) => (
                <div key={note} className="rounded-xl border border-white/10 bg-[#1f2129]/80 p-3">
                  {note}
                </div>
              ))}
              {networkClosure ? (
                <div className="rounded-xl border border-white/10 bg-[#1f2129]/80 p-3 text-xs">
                  <p className="text-white">
                    报告时间: {new Date(networkClosure.generatedAt).toLocaleString('zh-CN')}
                  </p>
                  <p className="mt-1">允许目的地址数量: {networkClosure.allowedDestinations.length}</p>
                  <p className="mt-1">阻断类别数量: {networkClosure.blockedCategories.length}</p>
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-white/10 bg-[#1f2129]/50 p-3 text-xs">
                  {loadingNetwork ? '闭环报告加载中...' : '闭环报告未加载'}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <Card className="border-[#474951] bg-[#474951]/40">
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="flex items-center gap-2 text-white">
            <ShieldCheck className="h-5 w-5 text-[#ff6a3d]" />
            网络闭环审计
          </CardTitle>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              className="border-white/15 bg-white/5 text-white hover:bg-white/10"
              onClick={() => void loadNetworkReports()}
              disabled={loadingNetwork}
            >
              <RefreshCcw className={cn('h-4 w-4', loadingNetwork && 'animate-spin')} />
              刷新审计
            </Button>
            <Button
              variant="outline"
              className="border-white/15 bg-white/5 text-white hover:bg-white/10"
              onClick={exportNetworkAudit}
              disabled={!networkAudit}
            >
              <Download className="h-4 w-4" />
              导出 JSON
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {networkAudit ? (
            <>
              <div className="grid gap-3 sm:grid-cols-4">
                <div className="rounded-xl bg-[#1f2129]/80 p-3 text-sm text-[#d5d5d5]">
                  总记录: <span className="text-white">{networkAudit.summary.total}</span>
                </div>
                <div className="rounded-xl bg-[#1f2129]/80 p-3 text-sm text-[#d5d5d5]">
                  允许: <span className="text-emerald-300">{networkAudit.summary.allowed}</span>
                </div>
                <div className="rounded-xl bg-[#1f2129]/80 p-3 text-sm text-[#d5d5d5]">
                  阻断: <span className="text-amber-300">{networkAudit.summary.blocked}</span>
                </div>
                <div className="rounded-xl bg-[#1f2129]/80 p-3 text-sm text-[#d5d5d5]">
                  外部阻断: <span className="text-amber-300">{networkAudit.summary.externalBlocked}</span>
                </div>
              </div>
              <div className="space-y-2">
                {networkAudit.entries.slice(0, 5).map((entry) => (
                  <div key={entry.id} className="rounded-xl border border-white/10 bg-[#1f2129]/80 p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge label={entry.direction === 'egress' ? '出站' : '入站'} />
                      <StatusBadge
                        label={entry.decision === 'allow' ? '允许' : '阻断'}
                        tone={entry.decision === 'allow' ? 'success' : 'warning'}
                      />
                      <StatusBadge label={entry.classification} />
                      <p className="text-[#d5d5d5]">{entry.component}</p>
                    </div>
                    <p className="mt-2 text-white">{entry.destination}</p>
                    <p className="mt-1 text-xs text-[#d5d5d5]">
                      {entry.reason} · {new Date(entry.timestamp).toLocaleString('zh-CN')}
                    </p>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="rounded-2xl border border-dashed border-white/10 bg-[#1f2129]/50 p-4 text-sm text-[#d5d5d5]">
              {loadingNetwork ? '正在加载网络审计数据...' : '暂无网络审计数据。'}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="border-[#474951] bg-[#474951]/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-white">
              <Route className="h-5 w-5 text-[#ff6a3d]" />
              默认发布策略
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 text-sm text-[#d5d5d5]">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl bg-[#1f2129]/80 p-4">
                <p className="flex items-center gap-2 text-white">
                  <Building2 className="h-4 w-4 text-[#ff6a3d]" />
                  命名空间
                </p>
                <p className="mt-2">{platformProfile.deploymentPolicy.namespaceStrategy}</p>
              </div>
              <div className="rounded-xl bg-[#1f2129]/80 p-4">
                <p className="flex items-center gap-2 text-white">
                  <Cable className="h-4 w-4 text-[#ff6a3d]" />
                  服务暴露
                </p>
                <p className="mt-2">{platformProfile.deploymentPolicy.ingressStrategy}</p>
              </div>
            </div>
            <div className="rounded-xl bg-[#1f2129]/80 p-4">
              <p className="flex items-center gap-2 text-white">
                <Cpu className="h-4 w-4 text-[#ff6a3d]" />
                交付流程
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {platformProfile.deploymentPolicy.deliveryFlow.map((step, index) => (
                  <div key={step} className="flex items-center gap-2">
                    <Badge variant="secondary" className="bg-white/8 text-[#d5d5d5]">
                      {index + 1}. {step}
                    </Badge>
                    {index < platformProfile.deploymentPolicy.deliveryFlow.length - 1 ? (
                      <span className="text-[#d5d5d5]/40">→</span>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="border-[#474951] bg-[#474951]/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-white">
              <TerminalSquare className="h-5 w-5 text-[#ff6a3d]" />
              开发工具接入
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {platformProfile.supportedTools.map((tool) => (
              <div
                key={tool.name}
                className="flex flex-col gap-2 rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <p className="font-medium text-white">{tool.name}</p>
                  <p className="mt-1 text-sm text-[#d5d5d5]">{tool.integration}</p>
                </div>
                <div className="flex gap-2">
                  <StatusBadge
                    label={
                      tool.status === 'ready'
                        ? '可直接接入'
                        : tool.status === 'guide-only'
                        ? '配置指引'
                        : '规划中'
                    }
                    tone={tool.status === 'ready' ? 'success' : 'warning'}
                  />
                  <StatusBadge
                    label={
                      tool.category === 'editor'
                        ? 'IDE'
                        : tool.category === 'notebook'
                        ? 'Notebook'
                        : tool.category === 'container'
                        ? '容器'
                        : 'CLI'
                    }
                  />
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
