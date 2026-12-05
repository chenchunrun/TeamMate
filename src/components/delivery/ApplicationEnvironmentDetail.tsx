import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { formatActionError } from '@/lib/errorHints';
import { redactLogLines } from '@/lib/redaction';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { AccessManager } from './AccessManager';
import { selectClass, when } from './uatView';
import type {
  AccessEnvironment,
  ApplicationEnvironmentDetail as Environment,
  DeliveryRun,
  EnvironmentAccess,
  EnvironmentVersionView,
} from '@/types';

const MAX_LOG_LINES = 200;

const STATUS_LABEL: Record<string, string> = {
  ready: '运行中',
  updating: '更新中',
  degraded: '副本未就绪或验证失败',
  stopped: '已停止',
  blocked: '已阻塞',
};

type LifecycleAction = 'restart' | 'stop' | 'start';

const LIFECYCLE_LABEL: Record<LifecycleAction, string> = { restart: '重启环境', stop: '停止环境', start: '启动环境' };

/**
 * Reads the environment with its access view, which the card cannot do without,
 * and the history and the log beside them, which it can: a history or log that
 * fails to load leaves the rest of the card standing (undefined for that part).
 */
async function readEnvironment(environmentId: string) {
  const [detail, access, history, lines] = await Promise.all([
    api.getApplicationEnvironment(environmentId),
    api.getEnvironmentAccess(environmentId),
    api.getEnvironmentVersions(environmentId).then((result) => result.versions, () => undefined),
    api.getEnvironmentLogs(environmentId).then((result) => result.lines, () => undefined),
  ]);
  return { detail, access, history, lines };
}

export function ApplicationEnvironmentDetail({ onDeliveryCreated }: {
  /** A rollback from the version history is a new delivery; the delivery list is told about it. */
  onDeliveryCreated?: (run: DeliveryRun) => void;
}) {
  const [environments, setEnvironments] = useState<AccessEnvironment[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void api.getAccessEnvironments()
      .then((list) => {
        if (!active) return;
        setEnvironments(list);
        setSelectedId((current) => current || list[0]?.id || '');
      })
      .catch((err: unknown) => { if (active) setError(formatActionError(err, '加载 UAT 环境失败')); });
    return () => { active = false; };
  }, []);

  return (
    <div data-overflow-check className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor="uat-environment" className="text-sm text-[#d5d5d5]">UAT 环境</label>
        <select
          id="uat-environment"
          data-testid="uat-environment"
          className={selectClass}
          value={selectedId}
          onChange={(event) => setSelectedId(event.target.value)}
        >
          {environments.length === 0 ? <option value="">还没有 UAT 环境</option> : null}
          {environments.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}{item.status ? ` · ${item.status}` : ''}{item.access === 'denied' ? ' · 未授权' : ''}
            </option>
          ))}
        </select>
        <p className="text-xs text-[#d5d5d5]">每个项目有一个固定的 UAT 环境，在第一次交付时创建。</p>
      </div>
      {error ? (
        <p role="alert" data-testid="uat-error" className="break-words rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>
      ) : null}
      {selectedId ? (
        <UatEnvironmentCard key={selectedId} environmentId={selectedId} onDeliveryCreated={onDeliveryCreated} />
      ) : null}
    </div>
  );
}

function UatEnvironmentCard({ environmentId, onDeliveryCreated }: {
  environmentId: string;
  onDeliveryCreated?: (run: DeliveryRun) => void;
}) {
  const [detail, setDetail] = useState<Environment | null>(null);
  const [versions, setVersions] = useState<EnvironmentVersionView[]>([]);
  const [logs, setLogs] = useState<string[]>([]);
  const [access, setAccess] = useState<EnvironmentAccess | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<LifecycleAction | null>(null);
  const [copied, setCopied] = useState(false);
  const inFlight = useRef(false);

  const show = useCallback((read: Awaited<ReturnType<typeof readEnvironment>>) => {
    setDetail(read.detail);
    setAccess(read.access);
    // A part that failed to load keeps what was shown before, which is nothing on the first read.
    if (read.history) setVersions(read.history);
    if (read.lines) setLogs(read.lines);
    setReadError(read.history && read.lines ? null : '版本历史或日志读取失败，其余状态已更新');
  }, []);

  // The page renders one card per environment, so the first read is keyed by the environment alone.
  useEffect(() => {
    let active = true;
    void readEnvironment(environmentId).then(
      (read) => { if (active) show(read); },
      (err: unknown) => { if (active) setReadError(formatActionError(err, '读取环境失败')); },
    );
    return () => { active = false; };
  }, [environmentId, show]);

  /** Reads the environment and its access state again. */
  function refresh() {
    void readEnvironment(environmentId).then(
      show,
      (err: unknown) => setReadError(formatActionError(err, '读取环境失败')),
    );
  }

  async function run(action: LifecycleAction) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setActionError(null);
    setConfirm(null);
    try {
      if (action === 'restart') await api.restartEnvironment(environmentId);
      if (action === 'stop') await api.stopEnvironment(environmentId);
      if (action === 'start') await api.startEnvironment(environmentId);
      show(await readEnvironment(environmentId));
    } catch (err) {
      setActionError(formatActionError(err, `${LIFECYCLE_LABEL[action]}失败`));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function rollbackTo(version: EnvironmentVersionView) {
    if (!version.deliveryId || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const run = await api.rollbackDelivery(version.deliveryId);
      setNotice(`已创建回滚交付 ${run.id}，进度见“交付记录”`);
      onDeliveryCreated?.(run);
    } catch (err) {
      setActionError(formatActionError(err, '回滚到此版本失败'));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function copyOffice() {
    if (!detail?.urls.office) return;
    try {
      await navigator.clipboard.writeText(detail.urls.office);
      setCopied(true);
    } catch {
      // A clipboard refusal is about the browser, not the platform; the platform's hints would mislead.
      setActionError('复制失败，请手动选择地址');
    }
  }

  const runtime = detail?.runtime;
  const status = detail?.status;
  const stopped = status === 'stopped';
  // The server's own answer to who may change this environment: restart, stop, start and roll back
  // all ask for the same write access to the project.
  const canOperate = access?.canManage === true;

  return (
    <div data-testid="uat-card" data-overflow-check className="min-w-0 space-y-4 rounded-xl border border-white/10 bg-[#1f2129]/70 p-4">
      {detail ? (
        <>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 basis-56">
              <p className="break-all text-lg font-medium text-white">{detail.name}</p>
              <p className="mt-1 break-all text-xs text-[#d5d5d5]">
                {detail.namespace || 'default'} · 创建于 {when(detail.createdAt)} · 更新于 {when(detail.updatedAt)}
              </p>
            </div>
            <span className="flex items-center gap-2 text-xs">
              <span
                data-testid="uat-status"
                className={`rounded-full border px-3 py-1 ${stopped ? 'border-white/15 text-white' : status === 'ready' ? 'border-emerald-500/30 text-emerald-300' : 'border-amber-500/40 bg-amber-500/10 text-amber-200'}`}
              >
                {status || 'unknown'}
              </span>
              <span className="text-[#d5d5d5]">{(status && STATUS_LABEL[status]) || '状态未知'}</span>
            </span>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button data-testid="uat-refresh" variant="outline" disabled={busy} onClick={refresh} className="border-[#474951] text-[#d5d5d5] hover:text-white">刷新状态</Button>
            <Button data-testid="uat-restart" variant="outline" disabled={busy || !canOperate || stopped} onClick={() => setConfirm('restart')} className="border-[#474951] text-[#d5d5d5] hover:text-white">重启</Button>
            <Button data-testid="uat-stop" variant="outline" disabled={busy || !canOperate || stopped} onClick={() => setConfirm('stop')} className="border-[#474951] text-[#d5d5d5] hover:text-white">停止</Button>
            {stopped ? (
              <Button data-testid="uat-start" disabled={busy || !canOperate} onClick={() => void run('start')} className="bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90">启动</Button>
            ) : null}
          </div>

          <dl className="grid gap-4 text-sm sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-xs text-[#d5d5d5]">副本</dt>
              <dd className="text-white">
                {runtime && 'unavailable' in runtime ? (
                  <>
                    <span data-testid="uat-replicas">未知</span>
                    <span className="block break-words text-xs text-amber-300">{runtime.reason}</span>
                  </>
                ) : (
                  <span data-testid="uat-replicas">
                    {runtime?.readyReplicas}{runtime?.expectedReplicas !== undefined ? ` / ${runtime.expectedReplicas}` : ''}
                  </span>
                )}
              </dd>
              <ul data-testid="uat-pods" className="mt-2 space-y-1 text-xs text-[#d5d5d5]">
                {runtime && !('unavailable' in runtime) && runtime.pods.length === 0 ? <li>当前没有 Pod。</li> : null}
                {runtime && !('unavailable' in runtime) ? runtime.pods.map((pod) => (
                  <li key={pod.name} className="break-all">
                    {pod.name} · <span className={pod.status === 'Running' ? 'text-emerald-300' : 'text-amber-300'}>{pod.status}</span>
                    {pod.restarts > 0 ? ` · 重启 ${pod.restarts} 次` : ''}
                  </li>
                )) : null}
              </ul>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-[#d5d5d5]">当前版本</dt>
              <dd data-testid="uat-current-version" className="break-all text-white">
                {detail.currentVersion ? (
                  <>
                    {detail.currentVersion.tag} · {detail.currentVersion.image}
                    {detail.currentVersion.imageDigest ? <span className="block text-xs text-[#d5d5d5]">{detail.currentVersion.imageDigest}</span> : null}
                    {detail.currentVersion.verifiedAt ? <span className="block text-xs text-[#d5d5d5]">验证于 {when(detail.currentVersion.verifiedAt)}</span> : null}
                  </>
                ) : '还没有版本'}
              </dd>
            </div>
            {detail.desiredVersion ? (
              <div className="min-w-0">
                <dt className="text-xs text-[#d5d5d5]">目标版本</dt>
                <dd data-testid="uat-desired-version" className="break-all text-white">
                  {detail.desiredVersion.tag} · {detail.desiredVersion.image}
                  <span className="block text-xs text-[#d5d5d5]">{detail.desiredVersion.status === 'candidate' ? '候选版本，验证通过后替换当前版本' : detail.desiredVersion.status}</span>
                </dd>
              </div>
            ) : null}
            <div className="min-w-0">
              <dt className="text-xs text-[#d5d5d5]">稳定地址</dt>
              <dd className="space-y-1">
                {detail.urls.office ? (
                  <span className="flex flex-wrap items-center gap-2">
                    <a data-testid="uat-office-url" href={detail.urls.office} target="_blank" rel="noreferrer" className="break-all text-[#ff8f6b] hover:underline">{detail.urls.office}</a>
                    <Button data-testid="uat-office-copy" variant="ghost" className="h-7 px-2 text-xs text-[#d5d5d5] hover:text-white" onClick={() => void copyOffice()}>
                      {copied ? '已复制' : '复制办公网地址'}
                    </Button>
                  </span>
                ) : null}
                {detail.urls.public ? (
                  <a data-testid="uat-public-url" href={detail.urls.public} target="_blank" rel="noreferrer" className="block break-all text-[#ff8f6b] hover:underline">{detail.urls.public}</a>
                ) : null}
              </dd>
            </div>
          </dl>

          <section className="space-y-2">
            <h4 className="text-sm font-medium text-white">版本历史</h4>
            <ol data-testid="uat-versions" className="space-y-2">
              {versions.length === 0 ? <li className="text-sm text-[#d5d5d5]">还没有版本。</li> : null}
              {versions.map((version) => (
                <li key={version.id} data-testid={`uat-version-${version.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#171922] px-3 py-2 text-xs">
                  <span className="flex min-w-0 flex-1 basis-48 flex-wrap items-center gap-2">
                    <span className="font-medium text-white">{version.tag}</span>
                    <span className="break-all text-[#d5d5d5]">{version.image}</span>
                    <span className={version.status === 'verified' ? 'text-emerald-300' : 'text-amber-300'}>{version.status}</span>
                    <span className="text-[#8b8d98]">{when(version.verifiedAt || version.createdAt)}</span>
                  </span>
                  {version.status === 'verified' && version.deliveryId && version.id !== detail.currentVersionId && canOperate ? (
                    <Button data-testid={`uat-rollback-${version.id}`} variant="outline" disabled={busy} onClick={() => void rollbackTo(version)} className="h-7 border-[#474951] px-2 text-xs text-[#d5d5d5] hover:text-white">
                      回滚到此版本
                    </Button>
                  ) : null}
                </li>
              ))}
            </ol>
          </section>

          <section className="min-w-0 space-y-2">
            <h4 className="text-sm font-medium text-white">日志 <span className="font-normal text-[#d5d5d5]">最近 {Math.min(logs.length, MAX_LOG_LINES)} 行，已脱敏</span></h4>
            <pre data-testid="uat-logs" className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[#171922] p-3 text-xs text-[#d5d5d5]">
              {redactLogLines(logs.slice(-MAX_LOG_LINES)).join('\n') || '暂无日志。'}
            </pre>
          </section>
        </>
      ) : null}

      {notice ? <p className="break-all rounded-lg border border-emerald-500/20 bg-emerald-500/10 p-3 text-sm text-emerald-300">{notice}</p> : null}
      {readError ? (
        <p role="alert" data-testid="uat-read-error" className="break-words rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{readError}</p>
      ) : null}
      {actionError ? (
        <p role="alert" data-testid="uat-action-error" className="break-words rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{actionError}</p>
      ) : null}
      {!detail && !readError ? <p className="text-sm text-[#d5d5d5]">正在读取环境...</p> : null}

      <AlertDialog open={confirm !== null} onOpenChange={(open) => { if (!open && !inFlight.current) setConfirm(null); }}>
        <AlertDialogContent data-testid="uat-confirm" className="border-[#474951] bg-[#1f2129] text-white">
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === 'stop' ? '停止这个环境？' : '重启这个环境？'}</AlertDialogTitle>
            <AlertDialogDescription className="text-[#d5d5d5]">
              {confirm === 'stop'
                ? '副本会缩为零，环境、版本和数据都保留；测试人员在此期间无法访问。'
                : '服务会短暂中断，副本数和版本保持不变。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="uat-confirm-cancel" disabled={busy}>返回</AlertDialogCancel>
            <AlertDialogAction data-testid="uat-confirm-accept" disabled={busy} onClick={() => { if (confirm) void run(confirm); }} className="bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90">
              确认
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {access ? (
        <AccessManager environmentId={environmentId} projectId={detail?.projectId} access={access} onChanged={refresh} />
      ) : null}
    </div>
  );
}
