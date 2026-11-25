import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';

interface LoginScreenProps {
  onLoginSuccess: () => void;
}

export function LoginScreen({ onLoginSuccess }: LoginScreenProps) {
  const showDemoHint = import.meta.env.VITE_ENABLE_DEMO_USERS === 'true';
  const [mode, setMode] = useState<'login' | 'register' | 'invite'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [inviteToken, setInviteToken] = useState('');
  const [inviteInfo, setInviteInfo] = useState<{
    email: string;
    inviteeName: string;
    role: 'admin' | 'developer' | 'viewer';
    projectName: string;
    inviterName: string;
    expiresAt: string;
  } | null>(null);
  const [loadingInvite, setLoadingInvite] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passwordPolicyMessage = '密码至少 12 位，且包含大小写字母、数字和特殊字符';

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('inviteToken');
    if (!token) {
      return;
    }

    setMode('invite');
    setInviteToken(token);
    setLoadingInvite(true);
    api.getInvitation(token)
      .then((invite) => {
        setInviteInfo(invite);
        setName(invite.inviteeName || '');
        setEmail(invite.email);
        setError(null);
      })
      .catch((err) => {
        setInviteInfo(null);
        setError(err instanceof Error ? err.message : '邀请信息读取失败');
      })
      .finally(() => setLoadingInvite(false));
  }, []);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if ((mode === 'register' || mode === 'invite') && !name.trim()) {
      setError('请输入姓名');
      return;
    }
    if (!email.trim() || !password.trim()) {
      setError(mode === 'login' ? '请输入邮箱和密码' : `请输入邮箱和密码（${passwordPolicyMessage}）`);
      return;
    }
    const isStrongPassword = password.trim().length >= 12
      && password.length <= 128
      && !['change-me', 'demo123'].includes(password.toLowerCase())
      && /[A-Z]/.test(password)
      && /[a-z]/.test(password)
      && /[0-9]/.test(password)
      && /[^A-Za-z0-9]/.test(password);
    if ((mode === 'register' || mode === 'invite') && !isStrongPassword) {
      setError(mode === 'invite' ? `激活密码不符合要求：${passwordPolicyMessage}` : `注册密码不符合要求：${passwordPolicyMessage}`);
      return;
    }
    setSubmitting(true);
    try {
      if (mode === 'register') {
        await api.register({ name: name.trim(), email: email.trim(), password });
      } else if (mode === 'invite') {
        if (!inviteToken) {
          throw new Error('邀请码缺失');
        }
        await api.acceptInvitation(inviteToken, { name: name.trim(), password });
      } else {
        await api.login({ email: email.trim(), password });
      }
      setError(null);
      onLoginSuccess();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : mode === 'register'
          ? '注册失败'
          : mode === 'invite'
          ? '接受邀请失败'
          : '登录失败'
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-[#151621]">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-2xl border border-[#474951] bg-[#1f2129] p-6 shadow-2xl"
      >
        <h1 className="text-2xl font-semibold text-white">
          {mode === 'register' ? '平台注册' : mode === 'invite' ? '接受邀请' : '平台登录'}
        </h1>
        <p className="mt-1 text-sm text-[#d5d5d5]">
          {mode === 'register'
            ? '创建账号后可登录平台（默认访客权限）。'
            : mode === 'invite'
            ? '请设置登录密码完成团队邀请激活。'
            : '请输入账号信息以继续访问平台。'}
        </p>
        {mode === 'invite' ? (
          <div className="mt-3 rounded-lg border border-[#474951] bg-[#2a2c38] px-3 py-2 text-xs text-[#d5d5d5]">
            {loadingInvite ? (
              <p>正在读取邀请信息...</p>
            ) : inviteInfo ? (
              <p>
                邀请人 {inviteInfo.inviterName} · 项目 {inviteInfo.projectName} · 角色{' '}
                {inviteInfo.role === 'admin' ? '管理员' : inviteInfo.role === 'developer' ? '开发者' : '访客'}
              </p>
            ) : (
              <p>邀请信息不可用，请联系管理员重新发送邀请。</p>
            )}
          </div>
        ) : null}

        <div className="mt-5 space-y-3">
          {mode === 'register' || mode === 'invite' ? (
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="姓名"
              className="bg-[#2a2c38] border-[#474951] text-white"
            />
          ) : null}
          <Input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="邮箱"
            className="bg-[#2a2c38] border-[#474951] text-white"
            disabled={mode === 'invite'}
          />
          <Input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={mode === 'invite' ? '设置新密码（至少 6 位）' : '密码'}
            className="bg-[#2a2c38] border-[#474951] text-white"
          />
        </div>

        {error ? <p className="mt-3 text-sm text-red-300">{error}</p> : null}

        <Button
          type="submit"
          disabled={submitting || (mode === 'invite' && (!inviteInfo || loadingInvite))}
          className="mt-5 w-full bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90"
        >
          {submitting
            ? mode === 'register'
              ? '注册中...'
              : mode === 'invite'
              ? '激活中...'
              : '登录中...'
            : mode === 'register'
            ? '注册并登录'
            : mode === 'invite'
            ? '接受邀请并登录'
            : '登录'}
        </Button>
        {mode === 'login' && showDemoHint ? (
          <div className="mt-3 rounded-lg border border-[#474951] bg-[#2a2c38] px-3 py-2 text-xs text-[#d5d5d5]">
            <p>测试账号：zhangsan@company.com / demo123（管理员）</p>
            <p>测试账号：lisi@company.com / demo123（开发者）</p>
          </div>
        ) : null}
        {mode !== 'invite' ? (
          <button
            type="button"
            className="mt-3 w-full text-sm text-[#d5d5d5] hover:text-white"
            onClick={() => {
              setMode((prev) => (prev === 'login' ? 'register' : 'login'));
              setError(null);
            }}
          >
            {mode === 'register' ? '已有账号？返回登录' : '没有账号？注册新用户'}
          </button>
        ) : null}
      </form>
    </div>
  );
}
