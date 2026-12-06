import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useStore } from '@/hooks/useStore';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { DevEnvironment, MigrationRun, TeamProject } from '@/types';

export function MigrationCenter({ onClose }: { onClose?: () => void }) {
  const { currentUser } = useStore();
  const [projects, setProjects] = useState<Array<Omit<TeamProject, 'members'> & { members: string[] }>>([]);
  const [environments, setEnvironments] = useState<DevEnvironment[]>([]);
  const [selectedRun, setSelectedRun] = useState<MigrationRun | null>(null);
  const [projectId, setProjectId] = useState('');
  const [environmentId, setEnvironmentId] = useState('');
  const [namespace, setNamespace] = useState('');
  const [sourceReference, setSourceReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canWrite = currentUser?.role === 'admin' || currentUser?.role === 'developer';
  const selectedRisks = selectedRun?.plan.risks || [];

  useEffect(() => {
    void Promise.all([api.getProjects(), api.getEnvironments(), api.getMigrations()])
      .then(([projectData, environmentData, migrationData]) => {
        setProjects(projectData);
        setEnvironments(environmentData);
        if (migrationData[0]) setSelectedRun(migrationData[0]);
      })
      .catch((err) => setError(err instanceof Error ? err.message : '加载迁移数据失败'));
  }, []);

  async function refreshRun(id: string) {
    const run = await api.getMigration(id);
    setSelectedRun(run);
    return run;
  }

  async function execute(action: () => Promise<MigrationRun>) {
    setBusy(true);
    setError(null);
    try {
      const run = await action();
      await refreshRun(run.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '迁移操作失败');
    } finally {
      setBusy(false);
    }
  }

  function submitInventory() {
    if (!projectId || !environmentId || !namespace || !sourceReference.trim()) {
      setError('请选择项目、执行环境、namespace 并填写 Docker 来源');
      return;
    }
    void execute(() => api.createMigration({
      name: sourceReference.trim(),
      projectId,
      environmentId,
      namespace,
      sourceReference: sourceReference.trim(),
    }));
  }

  return (
    <Card className="animate-section border-[#474951] bg-[#474951]/40" data-testid="migration-center">
      <CardHeader className="flex flex-row items-center justify-between">
        <div>
          <CardTitle className="text-white">迁移中心</CardTitle>
          <p className="mt-1 text-sm text-[#d5d5d5]">Docker Desktop → Kubernetes，所有阶段以服务端运行单为准</p>
        </div>
        {onClose ? <Button variant="ghost" onClick={onClose}>关闭</Button> : null}
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          <div>
            <Label htmlFor="migration-project">目标项目</Label>
            <select
              id="migration-project"
              data-testid="migration-project"
              className="mt-1 h-10 w-full rounded-md border border-[#474951] bg-[#1f2129] px-3 text-sm text-white"
              value={projectId}
              onChange={(event) => {
                const value = event.target.value;
                setProjectId(value);
                setNamespace(projects.find((item) => item.id === value)?.namespaces?.[0] || '');
              }}
            >
              <option value="">请选择项目</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </div>
          <div>
            <Label htmlFor="migration-environment">执行 Agent</Label>
            <select
              id="migration-environment"
              data-testid="migration-environment"
              className="mt-1 h-10 w-full rounded-md border border-[#474951] bg-[#1f2129] px-3 text-sm text-white"
              value={environmentId}
              onChange={(event) => setEnvironmentId(event.target.value)}
            >
              <option value="">请选择执行环境</option>
              {environments.map((environment) => (
                <option key={environment.id} value={environment.id}>
                  {environment.deviceName} · {environment.lastHeartbeatClientType || 'generic'}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="migration-namespace">目标 namespace</Label>
            <Input id="migration-namespace" data-testid="migration-namespace" value={namespace} onChange={(event) => setNamespace(event.target.value)} className="mt-1 bg-[#1f2129] text-white" />
          </div>
          <div>
            <Label htmlFor="migration-source">Docker 来源</Label>
            <Input id="migration-source" data-testid="migration-source" value={sourceReference} onChange={(event) => setSourceReference(event.target.value)} placeholder="Compose 项目或容器名称" className="mt-1 bg-[#1f2129] text-white" />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button data-testid="migration-start-inventory" disabled={busy || !canWrite} onClick={submitInventory} className="bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90">开始只读盘点</Button>
          <Button variant="outline" disabled={busy} onClick={() => void refreshRun(selectedRun?.id || '')}>刷新状态</Button>
        </div>
        {error ? <p className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{error}</p> : null}

        {selectedRun ? (
          <div className="space-y-4 rounded-xl border border-white/10 bg-[#1f2129]/70 p-4" data-testid="migration-run">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-lg font-medium text-white">{selectedRun.name}</p>
                <p className="mt-1 text-xs text-[#d5d5d5]">{selectedRun.id} · {selectedRun.target.namespace}</p>
              </div>
              <div className="flex gap-2 text-xs">
                <span className="rounded-full border border-white/15 px-2 py-1 text-white">{selectedRun.status}</span>
                <span className="rounded-full border border-white/15 px-2 py-1 text-white">{selectedRun.currentStage}</span>
                {selectedRun.status === 'blocked' ? <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-amber-200">对账中</span> : null}
              </div>
            </div>

            <div className="space-y-2">
              {selectedRun.stages.map((stage) => (
                <div key={stage.stage} className="flex items-center justify-between rounded-lg bg-[#171922] px-3 py-2 text-xs">
                  <span className="text-white">{stage.stage}</span>
                  <span className="text-[#d5d5d5]">{stage.status}{stage.detail ? ` · ${stage.detail}` : ''}</span>
                </div>
              ))}
            </div>

            {selectedRisks.length ? (
              <div className="space-y-1 rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-xs">
                {selectedRisks.map((risk) => <p key={risk.code} className={risk.blocking ? 'text-amber-300' : 'text-[#d5d5d5]'}>{risk.message}</p>)}
              </div>
            ) : null}

            <div className="flex flex-wrap gap-2">
              {selectedRun.status === 'draft' ? <Button data-testid="migration-confirm-plan" disabled={busy || !canWrite} onClick={() => void execute(() => api.confirmMigrationPlan(selectedRun.id))}>确认迁移计划</Button> : null}
              {selectedRun.status === 'ready' ? <Button data-testid="migration-start" disabled={busy || !canWrite} onClick={() => void execute(() => api.startMigration(selectedRun.id))} className="bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90">执行迁移</Button> : null}
              {['failed', 'blocked'].includes(selectedRun.status) ? <Button data-testid="migration-retry" variant="outline" disabled={busy || !canWrite} onClick={() => void execute(() => api.retryMigration(selectedRun.id))}>从安全检查点恢复</Button> : null}
              {['awaiting_cutover', 'blocked', 'failed'].includes(selectedRun.status) && currentUser?.role === 'admin' ? <Button data-testid="migration-rollback" variant="outline" disabled={busy} onClick={() => void execute(() => api.rollbackMigration(selectedRun.id))}>回滚目标资源</Button> : null}
            </div>
            {selectedRun.status === 'awaiting_cutover' ? (
              <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/10 p-3 text-sm text-emerald-200">
                <p className="font-medium">人工切换说明</p>
                <p className="mt-1 text-xs">资源与业务验证已通过。请按变更窗口人工切换流量；旧 Docker 应用与源数据保持原状。</p>
              </div>
            ) : null}
          </div>
        ) : <p className="text-sm text-[#d5d5d5]">尚未创建迁移运行单。</p>}
      </CardContent>
    </Card>
  );
}
