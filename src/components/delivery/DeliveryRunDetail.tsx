import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { formatActionError } from '@/lib/errorHints';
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
import { deliveryStatusLabel, isFinishedDelivery } from './deliveryStatus';
import type { DeliveryDetail, DeliveryRun, DeliveryStageView } from '@/types';

/** How often a run that is not finished yet is read again. The server moves a run on by itself. */
const DETAIL_POLL_MS = 2500;
const MAX_LOG_LINES = 200;

type Action = 'cancel' | 'retry' | 'rollback';

const ACTION_LABEL: Record<Action, string> = { cancel: '取消交付', retry: '重试', rollback: '回滚到此版本' };

function when(value?: string): string {
  return value ? new Date(value).toLocaleString('zh-CN') : '';
}

function stageTone(status: DeliveryStageView['status']): string {
  if (status === 'succeeded') return 'text-emerald-300';
  if (status === 'failed') return 'text-red-300';
  if (status === 'running') return 'text-sky-300';
  return 'text-[#d5d5d5]';
}

export function DeliveryRunDetail({ runId, canWrite, onChanged }: {
  runId: string;
  canWrite: boolean;
  /** The list follows the run the server answered with, and shows it: a rollback is a new run. */
  onChanged: (run: DeliveryRun) => void;
}) {
  const [detail, setDetail] = useState<DeliveryDetail | null>(null);
  // An action's error stays until the next action; a failed read is cleared by the next good one.
  const [actionError, setActionError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Action | null>(null);
  const inFlight = useRef(false);
  const status = detail?.status;
  const finished = detail ? isFinishedDelivery(detail.status) : false;

  // The run is read at once and, until the server says it is finished, again
  // after each answer, never on top of a read still in flight. The page shows
  // what each reading holds and never moves a stage on by itself. The page
  // renders one instance per run (its key is the run id), so nothing carries over.
  useEffect(() => {
    if (finished) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const readAgain = () => {
      void api.getDelivery(runId).then(
        (fresh) => {
          if (!active) return;
          setDetail(fresh);
          setReadError(null);
          if (!isFinishedDelivery(fresh.status)) timer = setTimeout(readAgain, DETAIL_POLL_MS);
        },
        (err: unknown) => {
          if (!active) return;
          setReadError(formatActionError(err, '读取交付失败'));
          timer = setTimeout(readAgain, DETAIL_POLL_MS);
        },
      );
    };
    readAgain();
    return () => { active = false; if (timer) clearTimeout(timer); };
  }, [runId, finished]);

  async function act(action: Action) {
    if (inFlight.current || !detail) return;
    inFlight.current = true;
    setBusy(true);
    setActionError(null);
    setConfirm(null);
    try {
      if (action === 'rollback') {
        const created = await api.rollbackDelivery(detail.id);
        onChanged(created);
        return;
      }
      const run = action === 'cancel' ? await api.cancelDelivery(detail.id) : await api.retryDelivery(detail.id);
      onChanged(run);
      setDetail(await api.getDelivery(runId));
    } catch (err) {
      setActionError(formatActionError(err, `${ACTION_LABEL[action]}失败`));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const image = detail?.image;
  const canCancel = status !== undefined && !finished;
  const canRetry = status === 'failed' && detail?.error?.retryable === true;
  const canRollback = status === 'succeeded';

  return (
    <div data-testid="delivery-run-detail" data-overflow-check className="min-w-0 space-y-4 rounded-xl border border-white/10 bg-[#1f2129]/70 p-4">
      {detail ? (
        <>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 basis-60">
              <p data-testid="delivery-run-id" className="break-all text-lg font-medium text-white">{detail.id}</p>
              <p className="mt-1 break-all text-xs text-[#d5d5d5]">
                {when(detail.createdAt)} · {detail.durationMs !== undefined ? `${Math.round(detail.durationMs / 1000)} 秒` : '进行中'}
                {detail.rollbackOfDeliveryId ? (
                  <>
                    {' · 回滚自 '}
                    <span data-testid="delivery-rollback-of" className="text-white">{detail.rollbackOfDeliveryId}</span>
                  </>
                ) : null}
              </p>
            </div>
            <span className="flex items-center gap-2 text-xs">
              <span
                data-testid="delivery-status"
                className={`rounded-full border px-3 py-1 ${finished ? 'border-white/15 text-white' : 'border-sky-500/40 bg-sky-500/10 text-sky-200'}`}
              >
                {detail.status}
              </span>
              <span className="text-[#d5d5d5]">{deliveryStatusLabel(detail.status)}</span>
            </span>
          </div>

          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-xs text-[#d5d5d5]">来源</dt>
              <dd className="break-all text-white">
                {detail.source?.kind === 'git'
                  ? `${detail.source.repository} @ ${detail.source.commitSha.slice(0, 12)}`
                  : detail.source?.kind === 'workspace'
                    ? `工作区 ${detail.source.workspaceName || detail.source.workspaceId}`
                    : '—'}
              </dd>
            </div>
            {image ? (
              <div className="min-w-0">
                <dt className="text-xs text-[#d5d5d5]">镜像</dt>
                <dd data-testid="delivery-image" className="break-all text-white">
                  {image.repository ? `${image.repository}:${image.tag || 'latest'}` : image.tag}
                  {image.digest ? <span className="block text-xs text-[#d5d5d5]">{image.digest}</span> : null}
                </dd>
              </div>
            ) : null}
            {detail.url ? (
              <div className="min-w-0">
                <dt className="text-xs text-[#d5d5d5]">UAT 环境</dt>
                <dd>
                  <a data-testid="delivery-run-url" href={detail.url} target="_blank" rel="noreferrer" className="break-all text-[#ff8f6b] hover:underline">
                    {detail.url}
                  </a>
                </dd>
              </div>
            ) : null}
          </dl>

          {detail.error ? (
            <p data-testid="delivery-error" className="break-words rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">
              {detail.error.message}
              <span className="ml-2 text-xs">{detail.error.code}</span>
            </p>
          ) : null}

          <ol data-testid="delivery-stages" className="space-y-2">
            {detail.stages.map((stage) => (
              <li
                key={stage.name}
                data-testid={`delivery-stage-${stage.name}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#171922] px-3 py-2 text-xs"
              >
                <span className="text-white">{stage.name}</span>
                <span className={stageTone(stage.status)}>{stage.status}</span>
                {stage.error ? <span className="w-full break-words text-red-300">{stage.error.message}</span> : null}
                <span className="w-full break-all text-[#8b8d98]">
                  {when(stage.startedAt)}{stage.completedAt ? ` → ${when(stage.completedAt)}` : ''}
                </span>
              </li>
            ))}
          </ol>

          <div className="flex flex-wrap gap-2">
            {canCancel ? (
              <Button data-testid="delivery-cancel" variant="outline" disabled={busy || !canWrite} onClick={() => setConfirm('cancel')} className="border-[#474951] text-[#d5d5d5] hover:text-white">
                {ACTION_LABEL.cancel}
              </Button>
            ) : null}
            {canRetry ? (
              <Button data-testid="delivery-retry" disabled={busy || !canWrite} onClick={() => void act('retry')} className="bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90">
                {ACTION_LABEL.retry}
              </Button>
            ) : null}
            {canRollback ? (
              <Button data-testid="delivery-rollback" variant="outline" disabled={busy || !canWrite} onClick={() => setConfirm('rollback')} className="border-[#474951] text-[#d5d5d5] hover:text-white">
                {ACTION_LABEL.rollback}
              </Button>
            ) : null}
          </div>

          <section data-testid="delivery-logs" className="space-y-3">
            {detail.logs.length === 0 ? <p className="text-sm text-[#d5d5d5]">暂无日志。</p> : null}
            {detail.logs.map((group) => (
              <div key={group.stage} className="min-w-0">
                <p className="text-xs text-[#d5d5d5]">{group.stage}{group.operationId ? ` · ${group.operationId}` : ''}</p>
                <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[#171922] p-3 text-xs text-[#d5d5d5]">
                  {group.lines.slice(-MAX_LOG_LINES).join('\n')}
                </pre>
              </div>
            ))}
          </section>
        </>
      ) : null}

      {readError ? (
        <p role="alert" data-testid="delivery-read-error" className="break-words rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{readError}</p>
      ) : null}
      {actionError ? (
        <p role="alert" data-testid="delivery-action-error" className="break-words rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{actionError}</p>
      ) : null}
      {!detail && !readError ? <p className="text-sm text-[#d5d5d5]">正在读取运行单...</p> : null}

      <AlertDialog open={confirm !== null} onOpenChange={(open) => { if (!open && !inFlight.current) setConfirm(null); }}>
        <AlertDialogContent data-testid="delivery-confirm" className="border-[#474951] bg-[#1f2129] text-white">
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === 'rollback' ? '回滚到此版本？' : '取消这次交付？'}</AlertDialogTitle>
            <AlertDialogDescription className="text-[#d5d5d5]">
              {confirm === 'rollback'
                ? '会新建一条交付，把这个已验证的版本重新部署到 UAT；原交付记录保持不变。'
                : '还没开始的阶段不会再执行；已经构建或推送的镜像会留在 Harbor。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>返回</AlertDialogCancel>
            <AlertDialogAction
              data-testid="delivery-confirm-accept"
              disabled={busy}
              onClick={() => { if (confirm) void act(confirm); }}
              className="bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90"
            >
              确认{confirm === 'rollback' ? '回滚' : '取消'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
