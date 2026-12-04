import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useStore } from '@/hooks/useStore';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { DeliveryCreateDialog } from './DeliveryCreateDialog';
import { DeliveryRunDetail } from './DeliveryRunDetail';
import type { DeliveryRun } from '@/types';

const STATUS_LABEL: Record<DeliveryRun['status'], string> = {
  building: '构建中',
  pushing: '推送中',
  verifying: '部署与验证中',
  succeeded: '已成功',
  failed: '已失败',
  cancelled: '已取消',
  blocked: '已阻塞',
};

function sourceLabel(run: DeliveryRun): string {
  if (run.source?.kind === 'git') return `Git · ${run.source.repository} @ ${run.source.commitSha.slice(0, 12)}`;
  if (run.source?.kind === 'workspace') return run.source.workspaceName || run.source.workspaceId;
  return '—';
}

export function DeliveryCenter() {
  const { currentUser } = useStore();
  const canWrite = currentUser?.role === 'admin' || currentUser?.role === 'developer';
  const [runs, setRuns] = useState<DeliveryRun[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const message = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

  useEffect(() => {
    let active = true;
    void api.getDeliveries()
      .then((list) => { if (active) setRuns(list); })
      .catch((err: unknown) => { if (active) setError(message(err, '加载交付失败')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  function refresh() {
    void api.getDeliveries()
      .then(setRuns)
      .catch((err: unknown) => setError(message(err, '加载交付失败')));
  }

  function follow(run: DeliveryRun) {
    // The list takes the run the server answered with, then reads everything again.
    setRuns((current) => [run, ...current.filter((item) => item.id !== run.id)]
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt)));
    setSelectedId(run.id);
    refresh();
  }

  return (
    <Card data-testid="delivery-center" className="animate-section border-[#474951] bg-[#474951]/40">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <CardTitle className="text-white">交付中心</CardTitle>
          <p className="mt-1 text-sm text-[#d5d5d5]">从工作区或 Git 提交构建镜像，推送到 Harbor，再部署到项目的固定 UAT 环境；进度以服务端运行单为准</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" className="border-[#474951] text-[#d5d5d5] hover:text-white" onClick={refresh}>
            刷新
          </Button>
          <Button
            data-testid="delivery-create-open"
            disabled={!canWrite}
            onClick={() => setCreateOpen(true)}
            className="bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90"
          >
            新建交付
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        {error ? (
          <p role="alert" data-testid="delivery-center-error" className="break-words rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>
        ) : null}

        <div data-overflow-check className="min-w-0 space-y-2">
          {loading ? <p className="text-sm text-[#d5d5d5]">正在加载交付...</p> : null}
          {!loading && runs.length === 0 ? <p className="text-sm text-[#d5d5d5]">还没有交付。新建一次交付，或让编码代理通过受控接口发起。</p> : null}
          {runs.map((run) => {
            const selected = run.id === selectedId;
            return (
              <button
                key={run.id}
                type="button"
                data-testid={`delivery-run-${run.id}`}
                aria-pressed={selected}
                onClick={() => setSelectedId(run.id)}
                className={`flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-left text-sm transition-colors ${selected ? 'border-[#ff6a3d]/60 bg-[#ff6a3d]/10' : 'border-white/10 bg-[#1f2129]/70 hover:border-white/25'}`}
              >
                <span className="min-w-0 flex-1 basis-40 break-all">
                  <span className="font-medium text-white">{run.tag || run.id}</span>
                  <span className="ml-2 text-xs text-[#d5d5d5]">{run.id}</span>
                  {run.rollbackOfDeliveryId ? <span className="ml-2 text-xs text-[#d5d5d5]">回滚自 {run.rollbackOfDeliveryId}</span> : null}
                </span>
                <span className="flex flex-wrap items-center gap-2 text-xs text-[#d5d5d5]">
                  <span className="break-all">{sourceLabel(run)}</span>
                  <span className="whitespace-nowrap">{new Date(run.createdAt).toLocaleString('zh-CN')}</span>
                  <span className={`rounded-full border px-2 py-1 ${run.status === 'succeeded' ? 'border-emerald-500/30 text-emerald-300' : run.status === 'failed' || run.status === 'blocked' ? 'border-red-500/30 text-red-300' : 'border-white/15 text-white'}`}>
                    {run.status} · {STATUS_LABEL[run.status] || run.status}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {selectedId ? (
          <DeliveryRunDetail key={selectedId} runId={selectedId} canWrite={canWrite} onChanged={follow} />
        ) : null}
      </CardContent>

      <DeliveryCreateDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={follow} />
    </Card>
  );
}
