import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { api, type AgentKeyView } from '@/lib/api';

// 智能体凭据（AK/SK）：给机器客户端签发 AccessKeyId + SecretKey。SecretKey
// 只在创建与轮换时展示一次，请求以 HMAC 签名过线，密钥本身永不上传。

const SCOPES = ['workspace:write', 'delivery:write', 'environment:read', 'environment:operate', 'access:request'] as const;
const CLIENT_TYPES = ['generic', 'codex', 'zcode', 'claude-code', 'kimi-code'] as const;

function formatDate(value?: string): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

export function AgentKeysPanel() {
  const [keys, setKeys] = useState<AgentKeyView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [clientType, setClientType] = useState<string>('generic');
  const [scopes, setScopes] = useState<string[]>(['workspace:write', 'delivery:write', 'environment:read', 'environment:operate']);
  const [expiresInDays, setExpiresInDays] = useState(90);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [oneTime, setOneTime] = useState<{ action: string; accessKeyId: string; secretKey: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setKeys(await api.listAgentKeys());
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '读取智能体凭据失败');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const toggleScope = (scope: string) => {
    setScopes((current) => (current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope]));
  };

  const handleCreate = async () => {
    if (!name.trim() || creating) return;
    setCreating(true);
    try {
      const created = await api.createAgentKey({
        name: name.trim(),
        clientType,
        scopes,
        expiresInDays,
      });
      setOneTime({ action: '创建', accessKeyId: created.accessKeyId, secretKey: created.secretKey });
      setCopied(false);
      setName('');
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '创建智能体凭据失败');
    } finally {
      setCreating(false);
    }
  };

  const handleRotate = async (key: AgentKeyView) => {
    if (busyId) return;
    setBusyId(key.id);
    try {
      const rotated = await api.rotateAgentKeySecret(key.id);
      setOneTime({ action: '轮换', accessKeyId: rotated.accessKeyId, secretKey: rotated.secretKey });
      setCopied(false);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '轮换 SecretKey 失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleRevoke = async (key: AgentKeyView) => {
    if (busyId) return;
    if (!window.confirm(`确定吊销「${key.name}」（${key.accessKeyId}）吗？吊销后立即失效。`)) return;
    setBusyId(key.id);
    try {
      await api.revokeAgentKey(key.id);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '吊销智能体凭据失败');
    } finally {
      setBusyId(null);
    }
  };

  const copySecret = async () => {
    if (!oneTime) return;
    try {
      await navigator.clipboard.writeText(oneTime.secretKey);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="rounded-3xl border border-[#474951] bg-[linear-gradient(135deg,_rgba(71,73,81,0.9),_rgba(31,33,41,0.96))] p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">智能体凭据（AK/SK）</h2>
          <p className="mt-1 max-w-3xl text-sm text-[#d5d5d5]">
            面向机器客户端的签名凭据：AccessKeyId 标识身份，SecretKey 只用于本地计算 HMAC 签名、永不上线。创建与轮换时仅展示一次。
          </p>
        </div>
        <Badge variant="secondary" className="bg-white/10 text-[#d5d5d5]">管理员</Badge>
      </div>

      {error && (
        <div className="mt-3 rounded-lg border border-red-500/40 bg-red-500/10 p-2 text-xs text-red-200">{error}</div>
      )}

      {oneTime && (
        <div className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
          <p className="text-xs font-medium text-amber-200">
            {oneTime.action}成功。SecretKey 仅此一次展示，请立即保存到安全位置（如 0600 权限的文件），关闭后无法找回。
          </p>
          <div className="mt-2 space-y-1 font-mono text-xs text-amber-100">
            <p>AccessKeyId：{oneTime.accessKeyId}</p>
            <p className="break-all">SecretKey：{oneTime.secretKey}</p>
          </div>
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => void copySecret()}>
              {copied ? '已复制' : '复制 SecretKey'}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setOneTime(null)}>
              我已保存，关闭
            </Button>
          </div>
        </div>
      )}

      <Card className="mt-4 border-white/10 bg-black/10">
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-xs text-[#d5d5d5]">
              名称
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="例如：zcode-runner-01"
                className="w-56 rounded-lg border border-white/10 bg-[#12131a]/70 px-3 py-2 text-xs text-[#d5d5d5]"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[#d5d5d5]">
              客户端类型
              <select
                value={clientType}
                onChange={(event) => setClientType(event.target.value)}
                className="rounded-lg border border-white/10 bg-[#12131a]/70 px-3 py-2 text-xs text-[#d5d5d5]"
              >
                {CLIENT_TYPES.map((type) => (
                  <option key={type} value={type}>{type}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-[#d5d5d5]">
              有效期（天）
              <input
                type="number"
                min={1}
                max={365}
                value={expiresInDays}
                onChange={(event) => setExpiresInDays(Number(event.target.value))}
                className="w-24 rounded-lg border border-white/10 bg-[#12131a]/70 px-3 py-2 text-xs text-[#d5d5d5]"
              />
            </label>
            <Button size="sm" disabled={!name.trim() || creating} onClick={() => void handleCreate()}>
              {creating ? '创建中…' : '创建密钥'}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#d5d5d5]">
            <span>Scopes：</span>
            {SCOPES.map((scope) => (
              <button
                key={scope}
                type="button"
                onClick={() => toggleScope(scope)}
                className={`rounded-lg border px-2 py-1 ${
                  scopes.includes(scope)
                    ? 'border-orange-400/60 bg-orange-500/20 text-orange-100'
                    : 'border-white/10 bg-[#12131a]/70 text-[#8b8d98]'
                }`}
              >
                {scope}
              </button>
            ))}
          </div>
        </CardContent>
      </Card>

      <div className="mt-4 overflow-x-auto rounded-lg border border-white/10">
        <table className="w-full min-w-[880px] text-left text-xs text-[#d5d5d5]">
          <thead className="bg-[#1f2129]/80 text-[#8b8d98]">
            <tr>
              <th className="px-3 py-2">名称</th>
              <th className="px-3 py-2">AccessKeyId</th>
              <th className="px-3 py-2">客户端</th>
              <th className="px-3 py-2">Scopes</th>
              <th className="px-3 py-2">最近使用</th>
              <th className="px-3 py-2">到期 / 状态</th>
              <th className="px-3 py-2 text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {keys.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-[#8b8d98]">还没有智能体凭据</td>
              </tr>
            )}
            {keys.map((key) => (
              <tr key={key.id} className="border-t border-white/5">
                <td className="px-3 py-2 text-white">{key.name}</td>
                <td className="px-3 py-2 font-mono">{key.accessKeyId}</td>
                <td className="px-3 py-2">{key.clientType || '—'}</td>
                <td className="px-3 py-2">
                  <div className="flex flex-wrap gap-1">
                    {(key.scopes || []).map((scope) => (
                      <Badge key={scope} variant="secondary" className="bg-white/8 text-[#d5d5d5]">{scope}</Badge>
                    ))}
                  </div>
                </td>
                <td className="px-3 py-2">{formatDate(key.lastUsedAt)}</td>
                <td className="px-3 py-2">
                  {key.revokedAt
                    ? <Badge variant="secondary" className="bg-red-500/20 text-red-200">已吊销</Badge>
                    : <span>{formatDate(key.expiresAt)}</span>}
                </td>
                <td className="px-3 py-2 text-right">
                  <div className="flex justify-end gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={Boolean(key.revokedAt) || busyId === key.id}
                      onClick={() => void handleRotate(key)}
                    >
                      轮换 SK
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={Boolean(key.revokedAt) || busyId === key.id}
                      onClick={() => void handleRevoke(key)}
                    >
                      吊销
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
