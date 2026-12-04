import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { formatActionError } from '@/lib/errorHints';
import { useStore } from '@/hooks/useStore';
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
import { selectClass, when } from './uatView';
import type { AccessRole, EnvironmentAccess, HarborProjectMemberAccess, PublicExposureView, ShareLink } from '@/types';

const EXPOSURE_STATE_LABEL: Record<PublicExposureView['state'] | 'none', string> = {
  none: '未申请',
  pending: '等待审批',
  active: '已开放',
  expired: '已过期',
  revoked: '已撤销',
};

const EXPOSURE_STATE_NOTE: Record<PublicExposureView['state'] | 'none', string> = {
  none: '',
  pending: '等待管理员审批；审批需要启用 TLS，公网入口默认 24 小时后过期。',
  active: '公网入口已开放',
  expired: '公网入口已关闭',
  revoked: '公网入口已关闭',
};

const GRANT_STATUS_LABEL: Record<EnvironmentAccess['grants'][number]['effectiveStatus'], string> = {
  active: '有效',
  expired: '已过期',
  revoked: '已撤销',
};

type Confirm =
  | { kind: 'revoke-grant'; grantId: string; who: string }
  | { kind: 'approve-exposure' }
  | { kind: 'revoke-exposure' };

const formSelectClass = `${selectClass} w-full min-w-0`;

export function AccessManager({ environmentId, projectId, access, onChanged }: {
  environmentId: string;
  projectId?: string;
  /** The server's view of who may reach the environment and of who may change that. */
  access: EnvironmentAccess;
  /** Reads the environment and its access state again; a change to the public exposure moves its address too. */
  onChanged: () => void;
}) {
  const { currentUser } = useStore();
  const isAdmin = currentUser?.role === 'admin';
  const [members, setMembers] = useState<HarborProjectMemberAccess[]>([]);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  // The signed link is held here, in memory, until its dialog closes. It is never logged or stored.
  const [share, setShare] = useState<ShareLink | null>(null);
  const [userId, setUserId] = useState('');
  const [role, setRole] = useState<AccessRole>('tester');
  const [expiresAt, setExpiresAt] = useState('');
  const [publicHost, setPublicHost] = useState('');
  const inFlight = useRef(false);
  const canManage = access.canManage === true;
  const exposure = access.publicExposure;

  // Project managers may hold any platform role, and the user list is for admins only;
  // the member report names a project's members for everyone who can see the project.
  useEffect(() => {
    if (!canManage || !projectId) return;
    let active = true;
    void api.getHarborAccessReport().then(
      (report) => { if (active) setMembers(report.projects.find((item) => item.projectId === projectId)?.members || []); },
      (err: unknown) => { if (active) setMembersError(formatActionError(err, '加载项目成员失败')); },
    );
    return () => { active = false; };
  }, [canManage, projectId]);

  /** Runs one change, has the page read the state back, and answers what the change returned. */
  async function perform<T>(action: () => Promise<T>, fallback: string): Promise<T | undefined> {
    if (inFlight.current) return undefined;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setConfirm(null);
    try {
      const result = await action();
      onChanged();
      return result;
    } catch (err) {
      setError(formatActionError(err, fallback));
      return undefined;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function addGrant() {
    if (!userId) return;
    const expiry = expiresAt ? new Date(expiresAt) : undefined;
    if (expiry && (!Number.isFinite(expiry.getTime()) || expiry.getTime() <= Date.now())) {
      setError('有效期必须是未来的时间');
      return;
    }
    void perform(
      () => api.createAccessGrant({ environmentId, userId, role, ...(expiry ? { expiresAt: expiry.toISOString() } : {}) }),
      '添加授权失败',
    ).then((created) => {
      // The member leaves the list of candidates, so the form must not keep asking for them.
      if (created) setUserId('');
    });
  }

  async function copyShare() {
    if (!share) return;
    try {
      await navigator.clipboard.writeText(share.url);
    } catch {
      // A clipboard refusal is about the browser, not the platform; the platform's hints would mislead.
      setError('复制失败，请手动选择链接');
    }
  }

  function requestExposure() {
    if (!publicHost.trim()) {
      setError('请填写公网域名');
      return;
    }
    void perform(() => api.requestPublicExposure(environmentId, publicHost.trim()), '申请公网访问失败');
  }

  const grantedUserIds = new Set(access.grants.filter((grant) => grant.effectiveStatus === 'active').map((grant) => grant.userId));
  const candidates = members.filter((member) => !grantedUserIds.has(member.userId));
  const state = exposure ? exposure.state : 'none';
  const caller = access.callerAccess;
  // Requesting is a read-level act on the server (any project member); approving it is not.
  const canRequest = state === 'none' || state === 'expired' || state === 'revoked';

  return (
    <section data-testid="access-manager" data-overflow-check className="min-w-0 space-y-5 rounded-xl border border-white/10 bg-[#1f2129]/70 p-4">
      <div>
        <h4 className="text-sm font-medium text-white">访问管理</h4>
        <p data-testid="access-caller" className="mt-1 break-all text-xs text-[#d5d5d5]">
          {caller.access === 'granted'
            ? `你的访问：${caller.role}${caller.expiresAt ? `，有效期至 ${when(caller.expiresAt)}` : ''}`
            : '你还没有这个环境的访问授权，联系项目管理员。'}
        </p>
      </div>

      <div className="space-y-2">
        <h4 className="text-xs text-[#d5d5d5]">测试授权</h4>
        <ul className="space-y-2">
          {access.grants.map((grant) => (
            <li key={grant.id} data-testid={`access-grant-${grant.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#171922] px-3 py-2 text-xs">
              <span className="min-w-0 flex-1 basis-48 break-all">
                <span className="font-medium text-white">{grant.userName || grant.userId}</span>
                {grant.userEmail ? <span className="ml-2 text-[#d5d5d5]">{grant.userEmail}</span> : null}
                <span className="ml-2 text-[#d5d5d5]">{grant.role}</span>
                <span className={`ml-2 ${grant.effectiveStatus === 'active' ? 'text-emerald-300' : 'text-[#8b8d98]'}`}>{GRANT_STATUS_LABEL[grant.effectiveStatus] || grant.effectiveStatus}</span>
                <span className="ml-2 text-[#8b8d98]">授权于 {when(grant.createdAt)}{grant.expiresAt ? ` · 有效期至 ${when(grant.expiresAt)}` : ''}</span>
              </span>
              <Button
                data-testid={`access-revoke-${grant.id}`}
                variant="outline"
                disabled={busy || !canManage || grant.effectiveStatus !== 'active'}
                onClick={() => setConfirm({ kind: 'revoke-grant', grantId: grant.id, who: grant.userName || grant.userId })}
                className="h-7 border-[#474951] px-2 text-xs text-[#d5d5d5] hover:text-white"
              >
                撤销
              </Button>
            </li>
          ))}
        </ul>
        {canManage ? (
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-4">
            <div className="min-w-0">
              <Label htmlFor="access-user" className="text-xs text-[#d5d5d5]">项目成员</Label>
              <select id="access-user" data-testid="access-user" className={formSelectClass} value={userId} disabled={busy} onChange={(event) => setUserId(event.target.value)}>
                <option value="">选择要授权的成员</option>
                {candidates.map((member) => (
                  <option key={member.userId} value={member.userId}>{member.name} · {member.email}</option>
                ))}
              </select>
              {membersError ? (
                <p role="alert" data-testid="access-members-error" className="mt-1 break-words text-xs text-red-300">{membersError}</p>
              ) : null}
            </div>
            <div className="min-w-0">
              <Label htmlFor="access-role" className="text-xs text-[#d5d5d5]">角色</Label>
              <select id="access-role" data-testid="access-role" className={formSelectClass} value={role} disabled={busy} onChange={(event) => setRole(event.target.value as AccessRole)}>
                <option value="tester">tester</option>
                <option value="viewer">viewer</option>
              </select>
            </div>
            <div className="min-w-0">
              <Label htmlFor="access-expires" className="text-xs text-[#d5d5d5]">有效期（可选）</Label>
              <Input id="access-expires" data-testid="access-expires" type="datetime-local" className="bg-[#1f2129] text-white" value={expiresAt} disabled={busy} onChange={(event) => setExpiresAt(event.target.value)} />
            </div>
            <div className="flex min-w-0 items-end">
              <Button data-testid="access-grant-submit" disabled={busy || !userId} onClick={addGrant} className="bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90">添加授权</Button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="space-y-3">
        <h4 className="text-xs text-[#d5d5d5]">公网访问</h4>
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span data-testid="exposure-state" title={state} className="rounded-full border border-white/15 px-3 py-1 text-xs text-white">{EXPOSURE_STATE_LABEL[state]}</span>
          <span className="text-xs text-[#8b8d98]">{state}</span>
          {EXPOSURE_STATE_NOTE[state] ? <span className="text-[#d5d5d5]">{EXPOSURE_STATE_NOTE[state]}</span> : null}
        </p>
        {exposure ? (
          <p className="break-all text-xs text-[#d5d5d5]">
            {exposure.publicHost} · 申请人 {exposure.requestedByName || '—'} · 申请于 {when(exposure.requestedAt)}
            {exposure.approvedAt ? ` · 审批人 ${exposure.approvedByName || '—'} · 审批于 ${when(exposure.approvedAt)}` : ''}
            {exposure.expiresAt ? ` · 到期 ${when(exposure.expiresAt)}` : ''}
            {exposure.revokedAt ? ` · 撤销人 ${exposure.revokedByName || '—'} · 撤销于 ${when(exposure.revokedAt)}` : ''}
          </p>
        ) : null}

        {canRequest ? (
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1 basis-56">
              <Label htmlFor="exposure-host" className="text-xs text-[#d5d5d5]">公网域名</Label>
              <Input id="exposure-host" data-testid="exposure-host" className="bg-[#1f2129] text-white" placeholder="uat-xxxx.example.com" value={publicHost} disabled={busy} onChange={(event) => setPublicHost(event.target.value)} />
            </div>
            <Button data-testid="exposure-request" variant="outline" disabled={busy || !publicHost.trim()} onClick={requestExposure} className="border-[#474951] text-[#d5d5d5] hover:text-white">申请公网访问</Button>
          </div>
        ) : null}

        {isAdmin && exposure ? (
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs text-[#d5d5d5]">
              <input type="checkbox" data-testid="exposure-tls" checked disabled readOnly aria-label="启用 TLS（必需）" />
              启用 TLS（公网访问必需，不可关闭）
            </label>
            {state === 'pending' ? (
              <Button data-testid="exposure-approve" disabled={busy} onClick={() => setConfirm({ kind: 'approve-exposure' })} className="bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90">审批并开放</Button>
            ) : null}
            {state !== 'revoked' ? (
              <Button data-testid="exposure-revoke" variant="outline" disabled={busy} onClick={() => setConfirm({ kind: 'revoke-exposure' })} className="border-[#474951] text-[#d5d5d5] hover:text-white">
                {state === 'pending' ? '驳回申请' : '撤销公网访问'}
              </Button>
            ) : null}
          </div>
        ) : null}

        {state === 'active' && isAdmin && canManage ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              data-testid="share-create"
              variant="outline"
              disabled={busy}
              onClick={() => void perform(() => api.createShareLink(environmentId, exposure!.publicHost), '生成分享链接失败').then((link) => { if (link) setShare(link); })}
              className="border-[#474951] text-[#d5d5d5] hover:text-white"
            >
              生成分享链接
            </Button>
            <span className="text-xs text-[#d5d5d5]">链接 10 分钟内有效且只能使用一次，换取的访问最长 4 小时。</span>
          </div>
        ) : null}
      </div>

      {error ? (
        <p role="alert" data-testid="access-error" className="break-words rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>
      ) : null}

      <AlertDialog open={confirm !== null} onOpenChange={(open) => { if (!open && !inFlight.current) setConfirm(null); }}>
        <AlertDialogContent data-testid="access-confirm" className="border-[#474951] bg-[#1f2129] text-white">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.kind === 'revoke-grant' ? `撤销 ${confirm.who} 的授权？` : confirm?.kind === 'approve-exposure' ? '开放公网访问？' : state === 'pending' ? '驳回这份公网申请？' : '撤销公网访问？'}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-[#d5d5d5]">
              {confirm?.kind === 'revoke-grant'
                ? '撤销后，这位测试人员立即失去这个环境的访问。'
                : confirm?.kind === 'approve-exposure'
                  ? `会为 ${exposure?.publicHost || ''} 启用 TLS 并开放公网入口，默认 24 小时后过期。审批会留下审计记录。`
                  : state === 'pending'
                    ? '公网入口保持关闭；需要时可以重新申请。'
                    : '公网入口立即关闭，已签发的分享链接和访问凭证随之失效。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>返回</AlertDialogCancel>
            <AlertDialogAction
              data-testid="access-confirm-accept"
              disabled={busy}
              onClick={() => {
                if (!confirm) return;
                if (confirm.kind === 'revoke-grant') void perform(() => api.revokeAccessGrant(confirm.grantId), '撤销授权失败');
                if (confirm.kind === 'approve-exposure') void perform(() => api.approvePublicExposure(environmentId), '审批失败');
                if (confirm.kind === 'revoke-exposure') void perform(() => api.revokePublicExposure(environmentId), '撤销公网访问失败');
              }}
              className="bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90"
            >
              确认
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {share ? (
        // Rendered only while a link exists, so closing it drops the link from the page.
        <Dialog open onOpenChange={(open) => { if (!open) setShare(null); }}>
          <DialogContent data-testid="share-dialog" className="border-[#474951] bg-[#1f2129] text-white">
            <DialogHeader>
              <DialogTitle>分享链接</DialogTitle>
              <DialogDescription className="text-[#d5d5d5]">只显示这一次：10 分钟内有效，只能使用一次。关闭后无法找回，需要时请重新生成。</DialogDescription>
            </DialogHeader>
            <p data-testid="share-url" className="break-all rounded-lg bg-[#171922] p-3 text-xs text-[#ff8f6b]">{share.url}</p>
            <DialogFooter className="sm:justify-start">
              <Button data-testid="share-copy" variant="outline" className="border-[#474951] text-[#d5d5d5] hover:text-white" onClick={() => void copyShare()}>复制</Button>
              <Button data-testid="share-close" variant="ghost" onClick={() => setShare(null)}>关闭</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}
