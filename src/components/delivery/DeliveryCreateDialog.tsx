import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { CreateDeliveryPayload, DeliveryRun, DeliveryWorkspace } from '@/types';

const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/;

interface FormState {
  workspaceId: string;
  source: 'workspace' | 'git';
  repository: string;
  commitSha: string;
  credentialRef: string;
  appName: string;
  port: string;
  replicas: string;
  healthPath: string;
  protocol: 'http' | 'tcp';
  tag: string;
}

const initialForm: FormState = {
  workspaceId: '',
  source: 'workspace',
  repository: '',
  commitSha: '',
  credentialRef: '',
  appName: '',
  port: '8080',
  replicas: '1',
  healthPath: '/health',
  protocol: 'http',
  tag: '',
};

const inputClass = 'mt-1 bg-[#1f2129] text-white';
const selectClass = 'mt-1 h-10 w-full rounded-md border border-[#474951] bg-[#1f2129] px-3 text-sm text-white';

function formError(form: FormState): string | null {
  if (!form.workspaceId) return '请选择工作区';
  if (form.source === 'git') {
    if (!form.repository.trim()) return '请填写 Git 仓库地址';
    if (!COMMIT_SHA_PATTERN.test(form.commitSha.trim())) return 'Commit SHA 必须是完整的 40 位十六进制提交';
  }
  if (!form.appName.trim()) return '请填写应用名称';
  const port = Number(form.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return '端口必须是 1 到 65535 之间的整数';
  const replicas = Number(form.replicas);
  if (!Number.isInteger(replicas) || replicas < 1) return '副本数必须是大于 0 的整数';
  if (!form.healthPath.trim().startsWith('/')) return '健康检查路径必须以 / 开头';
  return null;
}

export function DeliveryCreateDialog({ open, onOpenChange, onCreated }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Receives the run the server created. */
  onCreated: (run: DeliveryRun) => void;
}) {
  const [workspaces, setWorkspaces] = useState<DeliveryWorkspace[]>([]);
  const [form, setForm] = useState<FormState>(initialForm);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  // One key for as long as the form is open: sending it twice replays the same run.
  const idempotencyKey = useRef('');

  useEffect(() => {
    if (!open) return;
    idempotencyKey.current = crypto.randomUUID();
    setForm(initialForm);
    setError(null);
    void api.getWorkspaces()
      .then(setWorkspaces)
      .catch((err) => setError(err instanceof Error ? err.message : '加载工作区失败'));
  }, [open]);

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function submit() {
    if (inFlight.current) return;
    const invalid = formError(form);
    if (invalid) {
      setError(invalid);
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    // The credential itself is never typed here: only the name the runner knows it by.
    const payload: CreateDeliveryPayload = {
      workspaceId: form.workspaceId,
      config: {
        appName: form.appName.trim(),
        port: Number(form.port),
        replicas: Number(form.replicas),
        healthPath: form.healthPath.trim(),
        protocol: form.protocol,
      },
      ...(form.tag.trim() ? { tag: form.tag.trim() } : {}),
      ...(form.source === 'git'
        ? {
            source: {
              kind: 'git' as const,
              repository: form.repository.trim(),
              commitSha: form.commitSha.trim(),
              ...(form.credentialRef.trim() ? { credentialRef: form.credentialRef.trim() } : {}),
            },
          }
        : {}),
    };
    try {
      const run = await api.createDelivery(payload, idempotencyKey.current);
      onOpenChange(false);
      onCreated(run);
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建交付失败');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!inFlight.current) onOpenChange(next); }}>
      <DialogContent
        data-testid="delivery-create-dialog"
        data-overflow-check
        className="max-h-[85vh] max-w-2xl overflow-y-auto border-[#474951] bg-[#1f2129] text-white"
      >
        <DialogHeader>
          <DialogTitle>新建交付</DialogTitle>
          <DialogDescription className="text-[#d5d5d5]">
            构建镜像、推送到 Harbor，再部署到项目的固定 UAT 环境。进度以服务端运行单为准。
          </DialogDescription>
        </DialogHeader>

        <div className="mt-4 space-y-4">
          <div>
            <Label htmlFor="delivery-workspace" className="text-[#d5d5d5]">工作区</Label>
            <select
              id="delivery-workspace"
              data-testid="delivery-workspace"
              className={selectClass}
              value={form.workspaceId}
              disabled={busy}
              onChange={(event) => set('workspaceId', event.target.value)}
            >
              <option value="">请选择工作区</option>
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>{workspace.name}</option>
              ))}
            </select>
            <p className="mt-1 text-xs text-[#d5d5d5]">只能选择已登记的受管工作区，不接受宿主机路径。</p>
          </div>

          <fieldset className="space-y-2" disabled={busy}>
            <legend className="text-sm text-[#d5d5d5]">构建来源</legend>
            <div className="flex flex-wrap gap-4 text-sm text-white">
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  data-testid="delivery-source-workspace"
                  checked={form.source === 'workspace'}
                  onChange={() => set('source', 'workspace')}
                />
                工作区当前内容
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  data-testid="delivery-source-git"
                  checked={form.source === 'git'}
                  onChange={() => set('source', 'git')}
                />
                Git 提交
              </label>
            </div>
            {form.source === 'git' ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <Label htmlFor="delivery-repository" className="text-[#d5d5d5]">仓库地址</Label>
                  <Input
                    id="delivery-repository"
                    data-testid="delivery-repository"
                    className={inputClass}
                    placeholder="https://git.company.local/team/app.git"
                    value={form.repository}
                    onChange={(event) => set('repository', event.target.value)}
                  />
                </div>
                <div>
                  <Label htmlFor="delivery-commit" className="text-[#d5d5d5]">Commit SHA</Label>
                  <Input
                    id="delivery-commit"
                    data-testid="delivery-commit"
                    className={inputClass}
                    placeholder="完整的 40 位提交"
                    value={form.commitSha}
                    onChange={(event) => set('commitSha', event.target.value)}
                  />
                </div>
                <div>
                  <Label htmlFor="delivery-credential" className="text-[#d5d5d5]">凭据名称（可选）</Label>
                  <Input
                    id="delivery-credential"
                    data-testid="delivery-credential-name"
                    className={inputClass}
                    autoComplete="off"
                    value={form.credentialRef}
                    onChange={(event) => set('credentialRef', event.target.value)}
                  />
                </div>
                <p className="text-xs text-[#d5d5d5] sm:col-span-2">
                  只填 runner 上已配置的凭据名称；平台不接收密码或令牌本身，分支名不能代替提交。
                </p>
              </div>
            ) : null}
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="delivery-app-name" className="text-[#d5d5d5]">应用名称</Label>
              <Input
                id="delivery-app-name"
                data-testid="delivery-app-name"
                className={inputClass}
                value={form.appName}
                disabled={busy}
                onChange={(event) => set('appName', event.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="delivery-tag" className="text-[#d5d5d5]">镜像标签（可选）</Label>
              <Input
                id="delivery-tag"
                data-testid="delivery-tag"
                className={inputClass}
                placeholder="默认使用镜像的来源版本"
                value={form.tag}
                disabled={busy}
                onChange={(event) => set('tag', event.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="delivery-port" className="text-[#d5d5d5]">容器端口</Label>
              <Input
                id="delivery-port"
                data-testid="delivery-port"
                type="number"
                className={inputClass}
                value={form.port}
                disabled={busy}
                onChange={(event) => set('port', event.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="delivery-replicas" className="text-[#d5d5d5]">副本数</Label>
              <Input
                id="delivery-replicas"
                data-testid="delivery-replicas"
                type="number"
                min={1}
                className={inputClass}
                value={form.replicas}
                disabled={busy}
                onChange={(event) => set('replicas', event.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="delivery-protocol" className="text-[#d5d5d5]">协议</Label>
              <select
                id="delivery-protocol"
                data-testid="delivery-protocol"
                className={selectClass}
                value={form.protocol}
                disabled={busy}
                onChange={(event) => set('protocol', event.target.value as 'http' | 'tcp')}
              >
                <option value="http">http</option>
                <option value="tcp">tcp</option>
              </select>
            </div>
            <div>
              <Label htmlFor="delivery-health" className="text-[#d5d5d5]">健康检查路径</Label>
              <Input
                id="delivery-health"
                data-testid="delivery-health"
                className={inputClass}
                value={form.healthPath}
                disabled={busy}
                onChange={(event) => set('healthPath', event.target.value)}
              />
            </div>
          </div>

          {error ? (
            <p role="alert" data-testid="delivery-create-error" className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter className="mt-4 gap-2">
          <Button data-testid="delivery-create-cancel" variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>取消</Button>
          <Button
            data-testid="delivery-create-submit"
            disabled={busy}
            onClick={() => void submit()}
            className="bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90"
          >
            {busy ? '正在创建...' : '创建交付'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
