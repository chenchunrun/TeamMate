import { useStore } from '@/hooks/useStore';
import { api } from '@/lib/api';
import { canManagePlatform, WRITE_PERMISSION_HINT } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import type {
  DevEnvironmentBindingPackage,
  DevEnvironmentBindingResult,
  DevEnvironmentHeartbeatDiagnosticReport,
  DevEnvironmentHeartbeatGuide,
} from '@/types';
import {
  Laptop,
  Check,
  X,
  RefreshCw,
  Plus,
  Terminal,
  Settings,
  ExternalLink,
  Copy,
  ShieldCheck,
  Code2,
  Brain,
  BookOpen,
  Container,
  Trash2,
} from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';

const toolIcons: Record<string, React.ElementType> = {
  'VS Code': Code2,
  'PyCharm': Brain,
  'JupyterLab': BookOpen,
  'Docker Desktop': Container,
};

const toolIntegrationGuides = [
  {
    name: 'VS Code',
    icon: Code2,
    desc: '安装 Docker 扩展并接入 Harbor 推送流程',
    configured: true,
    steps: [
      '安装 Docker 与 Kubernetes 扩展（Microsoft 官方）',
      '在 VS Code 终端执行绑定包中的 Docker 信任配置命令',
      '使用绑定包中的 Harbor 登录命令完成凭据配置',
      '在项目中执行 docker build / docker push 到团队 Harbor 项目',
    ],
  },
  {
    name: 'PyCharm',
    icon: Brain,
    desc: '配置 Docker 解释器与镜像构建',
    configured: true,
    steps: [
      'Settings -> Build, Execution, Deployment -> Docker 中添加本机 Docker',
      '在 Terminal 执行绑定包中的 Docker 信任配置命令',
      '配置 Image Name 为 harbor/team-project/app:tag 规范',
      '使用 Run Configuration 执行镜像构建并推送',
    ],
  },
  {
    name: 'JupyterLab',
    icon: BookOpen,
    desc: '将 Notebook 训练环境打包并推送 Harbor',
    configured: false,
    steps: [
      '在工作站安装 Docker 与 Node.js 18+',
      '执行绑定包安装脚本，完成 Harbor 信任与绑定',
      '将 Notebook 环境依赖写入 Dockerfile 或 requirements.txt',
      '构建镜像后推送到 Harbor，再在平台执行部署',
    ],
  },
  {
    name: 'Docker Desktop',
    icon: Container,
    desc: '配置 Harbor 信任与镜像登录',
    configured: true,
    steps: [
      '按操作系统执行绑定包中的 Docker 信任配置命令',
      '重启 Docker Desktop 使 daemon 配置生效',
      '执行 docker login 登录 Harbor',
      '验证 docker pull harbor/... 是否可正常拉取',
    ],
  },
] as const;

interface EnvCardProps {
  env: {
    id: string;
    userId: string;
    deviceName: string;
    ipAddress: string;
    dockerConfigured: boolean;
    harborTrusted: boolean;
    associatedTools: { id: string; name: string; configured: boolean }[];
    lastConnected: string;
    lastHeartbeatTransport?: 'http' | 'ws';
    lastHeartbeatClientType?: string;
    lastHeartbeatUserAgent?: string;
    agentProtocolVersion?: string;
    agentCapabilities?: string[];
    status: 'online' | 'offline';
  };
  delay: number;
  heartbeatGuideBusy: boolean;
  canManage: boolean;
  onOpenHeartbeatGuide: (environmentId: string) => void;
  onUnbindEnvironment: (environmentId: string, deviceName: string) => void;
  onPermissionDenied: () => void;
}

function EnvCard({
  env,
  delay,
  heartbeatGuideBusy,
  canManage,
  onOpenHeartbeatGuide,
  onUnbindEnvironment,
  onPermissionDenied,
}: EnvCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const { updateDevEnvironment } = useStore();
  const [busy, setBusy] = useState<'docker' | 'harbor' | null>(null);
  const lastConnectedAt = new Date(env.lastConnected).getTime();
  const minutesSinceHeartbeat = Number.isFinite(lastConnectedAt)
    ? Math.max(0, Math.floor((Date.now() - lastConnectedAt) / (1000 * 60)))
    : 0;
  const transportLabel =
    env.lastHeartbeatTransport === 'ws'
      ? 'WebSocket'
      : env.lastHeartbeatTransport === 'http'
      ? 'HTTP'
      : '未上报';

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

  const handleConfigureDocker = async () => {
    if (!canManage) {
      onPermissionDenied();
      return;
    }
    try {
      setBusy('docker');
      const updated = await api.configureEnvironmentDocker(env.id);
      updateDevEnvironment(updated);
    } finally {
      setBusy(null);
    }
  };

  const handleConfigureHarbor = async () => {
    if (!canManage) {
      onPermissionDenied();
      return;
    }
    try {
      setBusy('harbor');
      const updated = await api.configureEnvironmentHarbor(env.id);
      updateDevEnvironment(updated);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card
      ref={cardRef}
      className="bg-[#474951]/50 border-[#474951] hover:border-[#ff6a3d]/50 transition-all duration-300 card-hover"
    >
      <CardContent className="p-6">
        <div className="flex items-start justify-between mb-4">
          <div className="flex items-center gap-3">
            <div
              className={cn(
                'w-12 h-12 rounded-xl flex items-center justify-center',
                env.status === 'online'
                  ? 'bg-green-500/20'
                  : 'bg-[#1f2129]'
              )}
            >
              <Laptop
                className={cn(
                  'w-6 h-6',
                  env.status === 'online' ? 'text-green-500' : 'text-[#d5d5d5]'
                )}
              />
            </div>
            <div>
              <h3 className="text-white font-semibold">{env.deviceName}</h3>
              <p className="text-[#d5d5d5] text-sm">{env.ipAddress}</p>
            </div>
          </div>
          <Badge
            variant="outline"
            className={cn(
              env.status === 'online'
                ? 'border-green-500 text-green-500'
                : 'border-[#d5d5d5] text-[#d5d5d5]'
            )}
          >
            {env.status === 'online' ? '在线' : '离线'}
          </Badge>
        </div>

        <div className="space-y-3">
          {/* Docker Status */}
          <div className="flex items-center justify-between p-3 rounded-lg bg-[#1f2129]/50">
            <div className="flex items-center gap-2">
              <Container className="w-4 h-4 text-[#d5d5d5]" />
              <span className="text-sm text-[#d5d5d5]">Docker 配置</span>
            </div>
            {env.dockerConfigured ? (
              <Check className="w-4 h-4 text-green-500" />
            ) : (
              <X className="w-4 h-4 text-red-500" />
            )}
          </div>

          {/* Harbor Trust */}
          <div className="flex items-center justify-between p-3 rounded-lg bg-[#1f2129]/50">
            <div className="flex items-center gap-2">
              <ExternalLink className="w-4 h-4 text-[#d5d5d5]" />
              <span className="text-sm text-[#d5d5d5]">Harbor 信任</span>
            </div>
            {env.harborTrusted ? (
              <Check className="w-4 h-4 text-green-500" />
            ) : (
              <X className="w-4 h-4 text-red-500" />
            )}
          </div>

          {/* Associated Tools */}
          <div className="pt-2">
            <p className="text-[#d5d5d5] text-sm mb-2">关联工具</p>
            <div className="flex flex-wrap gap-2">
              {env.associatedTools.map((tool: { id: string; name: string; configured: boolean }) => {
                const Icon = toolIcons[tool.name] || Code2;
                return (
                  <div
                    key={tool.id}
                    className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[#1f2129] text-xs text-white"
                  >
                    <Icon className="w-3 h-3" />
                    {tool.name}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Last Connected */}
          <div className="flex items-center justify-between pt-2 text-xs text-[#d5d5d5]">
            <span>最后连接</span>
            <span>
              {new Date(env.lastConnected).toLocaleString('zh-CN', {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          </div>
          <div className="flex items-center justify-between text-xs text-[#d5d5d5]">
            <span>最近心跳</span>
            <span className={env.status === 'offline' ? 'text-yellow-400' : 'text-[#d5d5d5]'}>
              {minutesSinceHeartbeat} 分钟前
              {env.status === 'offline' ? '（超时）' : ''}
            </span>
          </div>
          <div className="flex items-center justify-between text-xs text-[#d5d5d5]">
            <span>心跳通道</span>
            <span className={env.lastHeartbeatTransport === 'ws' ? 'text-green-400' : 'text-[#d5d5d5]'}>
              {transportLabel}
            </span>
          </div>
          <div className="flex items-center justify-between text-xs text-[#d5d5d5]">
            <span>Agent 类型</span>
            <span className="max-w-[14rem] truncate text-right">{env.lastHeartbeatClientType || '未上报'}</span>
          </div>
          <div className="flex items-center justify-between text-xs text-[#d5d5d5]">
            <span>协议版本</span>
            <span>{env.agentProtocolVersion || '未上报'}</span>
          </div>
          <div className="flex items-center justify-between gap-3 text-xs text-[#d5d5d5]">
            <span>能力</span>
            <span className="text-right">{env.agentCapabilities?.length ? env.agentCapabilities.join('、') : '未上报'}</span>
          </div>
        </div>

        {/* Actions */}
        <div className="flex gap-2 mt-4">
          <Button
            variant="outline"
            size="sm"
            onClick={handleConfigureDocker}
            disabled={!canManage}
            className="flex-1 border-[#474951] text-[#d5d5d5] hover:text-white hover:border-[#ff6a3d]"
          >
            <RefreshCw className="w-4 h-4 mr-1" />
            {busy === 'docker' ? '处理中' : 'Docker'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={handleConfigureHarbor}
            disabled={!canManage}
            className="flex-1 border-[#474951] text-[#d5d5d5] hover:text-white hover:border-[#ff6a3d]"
          >
            <Settings className="w-4 h-4 mr-1" />
            {busy === 'harbor' ? '处理中' : 'Harbor'}
          </Button>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => onOpenHeartbeatGuide(env.id)}
          disabled={heartbeatGuideBusy}
          className="mt-2 w-full border-[#474951] text-[#d5d5d5] hover:text-white hover:border-[#ff6a3d]"
        >
          <Terminal className="w-4 h-4 mr-1" />
          {heartbeatGuideBusy ? '加载中...' : '心跳重连指引'}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => onUnbindEnvironment(env.id, env.deviceName)}
          disabled={!canManage}
          className="mt-2 w-full border-amber-500/40 text-amber-200 hover:text-amber-100 hover:bg-amber-500/10"
        >
          <Trash2 className="w-4 h-4 mr-1" />
          解除绑定
        </Button>
      </CardContent>
    </Card>
  );
}

export function DevEnvironmentModule() {
  const { devEnvironments, teamProjects, setDevEnvironments, platformProfile, currentUser } = useStore();
  const sectionRef = useRef<HTMLDivElement>(null);
  const [showGuide, setShowGuide] = useState(false);
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [showBindingDialog, setShowBindingDialog] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formData, setFormData] = useState({ deviceName: '', ipAddress: '' });
  const [bindingDeviceName, setBindingDeviceName] = useState('');
  const [bindingIpAddress, setBindingIpAddress] = useState('');
  const [bindingPackage, setBindingPackage] = useState<DevEnvironmentBindingPackage | null>(null);
  const [bindingResult, setBindingResult] = useState<DevEnvironmentBindingResult | null>(null);
  const [bindingPackageOs, setBindingPackageOs] = useState<
    'linux' | 'macos' | 'windowsPowerShell' | 'windowsCmd'
  >('linux');
  const [bindingBusy, setBindingBusy] = useState(false);
  const [bindingActivateBusy, setBindingActivateBusy] = useState(false);
  const [showOnlyOffline, setShowOnlyOffline] = useState(false);
  const [heartbeatGuide, setHeartbeatGuide] = useState<DevEnvironmentHeartbeatGuide | null>(null);
  const [showHeartbeatGuideDialog, setShowHeartbeatGuideDialog] = useState(false);
  const [heartbeatGuideLoadingEnvironmentId, setHeartbeatGuideLoadingEnvironmentId] = useState<string | null>(null);
  const [heartbeatCommandOs, setHeartbeatCommandOs] = useState<
    'linux' | 'macos' | 'windowsPowerShell' | 'windowsCmd'
  >('linux');
  const [heartbeatDiagnosticReport, setHeartbeatDiagnosticReport] = useState<DevEnvironmentHeartbeatDiagnosticReport | null>(null);
  const [heartbeatDiagnosticBusy, setHeartbeatDiagnosticBusy] = useState(false);
  const [activeToolGuide, setActiveToolGuide] = useState<(typeof toolIntegrationGuides)[number] | null>(null);
  const canManage = canManagePlatform(currentUser);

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
    let cancelled = false;

    const pullEnvironments = async () => {
      try {
        const environments = await api.getEnvironments();
        if (!cancelled) {
          setDevEnvironments(environments);
        }
      } catch {
        // Ignore periodic refresh failures; manual refresh still available.
      }
    };

    void pullEnvironments();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void pullEnvironments();
      }
    }, 15000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [setDevEnvironments]);

  const dockerConfigSteps = [
    {
      title: '配置 Docker Daemon',
      command: `sudo mkdir -p /etc/docker
sudo tee /etc/docker/daemon.json <<EOF
{
  "insecure-registries": ["${platformProfile.registry.endpoint}"]
}
EOF
sudo systemctl restart docker`,
    },
    {
      title: '登录 Harbor',
      command: `docker login ${platformProfile.registry.endpoint} -u your-username`,
    },
    {
      title: '验证配置',
      command: `docker pull ${platformProfile.registry.endpoint}/library/hello-world`,
    },
  ];

  const networkPortRequirements = [
    {
      target: '平台 API',
      source: '开发机 -> 平台服务',
      protocol: 'TCP',
      port: '3001',
      purpose: '绑定激活、心跳上报（HTTP）',
    },
    {
      target: '平台 WebSocket',
      source: '开发机 -> 平台服务',
      protocol: 'TCP',
      port: '3001',
      purpose: '心跳长连接（WS/WSS）',
    },
    {
      target: 'Harbor Registry',
      source: '开发机 -> Harbor 节点',
      protocol: 'TCP',
      port: '80 / 443',
      purpose: 'docker login / push / pull',
    },
    {
      target: 'K8s API',
      source: '平台服务 -> K8s 控制平面',
      protocol: 'TCP',
      port: '6443',
      purpose: '部署与运维控制',
    },
    {
      target: '办公网 Ingress',
      source: '办公终端 -> Ingress 节点',
      protocol: 'TCP',
      port: '80 / 443',
      purpose: '访问平台与已发布应用',
    },
  ] as const;

  const handleRefresh = async () => {
    try {
      setError(null);
      const environments = await api.getEnvironments();
      setDevEnvironments(environments);
    } catch (err) {
      setError(err instanceof Error ? err.message : '刷新开发环境失败');
    }
  };

  const handleCreate = async () => {
    if (!canManage) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    try {
      setError(null);
      const created = await api.createEnvironment({
        deviceName: formData.deviceName,
        ipAddress: formData.ipAddress,
        associatedTools: [],
      });
      setDevEnvironments([created, ...devEnvironments]);
      setShowCreateDialog(false);
      setFormData({ deviceName: '', ipAddress: '' });
    } catch (err) {
      setError(err instanceof Error ? err.message : '绑定开发环境失败');
    }
  };

  const handleUnbindEnvironment = async (environmentId: string, deviceName: string) => {
    if (!canManage) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    const confirmed = window.confirm(`确认解除开发环境绑定：${deviceName}？`);
    if (!confirmed) {
      return;
    }
    try {
      setError(null);
      await api.unbindEnvironment(environmentId);
      const environments = await api.getEnvironments();
      setDevEnvironments(environments);
    } catch (err) {
      setError(err instanceof Error ? err.message : '解除开发环境绑定失败');
    }
  };

  const handleCreateBindingPackage = async () => {
    if (!canManage) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    if (!bindingDeviceName.trim()) {
      setError('请填写设备名称后再生成绑定包');
      return;
    }

    try {
      setBindingBusy(true);
      setError(null);
      const nextPackage = await api.createEnvironmentBindingPackage({
        deviceName: bindingDeviceName,
      });
      setBindingPackage(nextPackage);
      setBindingPackageOs('linux');
      setBindingResult(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成绑定包失败');
    } finally {
      setBindingBusy(false);
    }
  };

  const handleBindWithToken = async () => {
    if (!canManage) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    if (!bindingPackage) {
      setError('请先生成绑定包');
      return;
    }

    if (!bindingIpAddress.trim()) {
      setError('请填写设备 IP 地址后再完成绑定');
      return;
    }

    try {
      setBindingActivateBusy(true);
      setError(null);
      const result = await api.bindEnvironmentWithToken({
        token: bindingPackage.token,
        deviceName: bindingPackage.deviceName,
        ipAddress: bindingIpAddress.trim(),
      });
      setBindingResult(result);
      setDevEnvironments([
        result.environment,
        ...devEnvironments.filter((env) => env.id !== result.environment.id),
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '完成绑定失败');
    } finally {
      setBindingActivateBusy(false);
    }
  };

  const handleOpenHeartbeatGuide = async (environmentId: string) => {
    try {
      setError(null);
      setHeartbeatGuideLoadingEnvironmentId(environmentId);
      const guide = await api.getEnvironmentHeartbeatGuide(environmentId);
      setHeartbeatGuide(guide);
      setHeartbeatCommandOs('linux');
      setHeartbeatDiagnosticReport(null);
      setShowHeartbeatGuideDialog(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载心跳指引失败');
    } finally {
      setHeartbeatGuideLoadingEnvironmentId(null);
    }
  };

  const handleRotateHeartbeatToken = async () => {
    if (!heartbeatGuide) return;
    try {
      setError(null);
      const guide = await api.rotateEnvironmentAgentToken(heartbeatGuide.environmentId);
      setHeartbeatGuide(guide);
      setHeartbeatDiagnosticReport(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '轮换 Agent 凭据失败');
    }
  };

  const handleRunHeartbeatDiagnostics = async () => {
    if (!heartbeatGuide) {
      setError('请先加载心跳重连指引');
      return;
    }

    try {
      setHeartbeatDiagnosticBusy(true);
      setError(null);
      const report = await api.runEnvironmentHeartbeatDiagnostics(heartbeatGuide.environmentId);
      setHeartbeatDiagnosticReport(report);
    } catch (err) {
      setError(err instanceof Error ? err.message : '运行心跳诊断失败');
    } finally {
      setHeartbeatDiagnosticBusy(false);
    }
  };

  const visibleEnvironments = showOnlyOffline
    ? devEnvironments.filter((env) => env.status === 'offline')
    : devEnvironments;
  const heartbeatConnectivityCommand = heartbeatGuide
    ? {
        linux: `curl -i "${heartbeatGuide.endpoint}" -H "Content-Type: application/json" -d '{"environmentId":"${heartbeatGuide.environmentId}","token":"${heartbeatGuide.token}"}'`,
        macos: `curl -i "${heartbeatGuide.endpoint}" -H "Content-Type: application/json" -d '{"environmentId":"${heartbeatGuide.environmentId}","token":"${heartbeatGuide.token}"}'`,
        windowsPowerShell: `Invoke-RestMethod -Uri "${heartbeatGuide.endpoint}" -Method Post -ContentType "application/json" -Body '{"environmentId":"${heartbeatGuide.environmentId}","token":"${heartbeatGuide.token}"}'`,
        windowsCmd: `curl -i "${heartbeatGuide.endpoint}" -H "Content-Type: application/json" -d "{\\"environmentId\\":\\"${heartbeatGuide.environmentId}\\",\\"token\\":\\"${heartbeatGuide.token}\\"}"`,
      }[heartbeatCommandOs]
    : '';
  const heartbeatNodeVersionCommand =
    heartbeatCommandOs === 'windowsPowerShell' || heartbeatCommandOs === 'windowsCmd' ? 'node -v' : 'node --version';
  const heartbeatWorkingDirCommand =
    heartbeatCommandOs === 'windowsPowerShell'
      ? 'Get-Location'
      : heartbeatCommandOs === 'windowsCmd'
      ? 'cd'
      : 'pwd';
  const bindingDockerTrustCommand = bindingPackage
    ? bindingPackage.dockerTrustConfigProfiles[bindingPackageOs]
    : '';
  const bindingActivationCommand = bindingPackage
    ? bindingPackage.activationCommandProfiles[bindingPackageOs]
    : '';
  const bindingInstallScript = bindingPackage
    ? bindingPackage.installScriptProfiles[bindingPackageOs]
    : '';
  const bindingAgentCommandTemplate = bindingPackage
    ? bindingPackage.agentCommandTemplateProfiles[bindingPackageOs]
    : '';

  return (
    <div ref={sectionRef} className="p-6 space-y-6">
      {/* Page Title */}
      <div className="animate-section flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">开发环境绑定</h1>
          <p className="text-[#d5d5d5] mt-1">
            管理办公区个人电脑与平台的绑定关系，自动配置 Docker 信任 Harbor 地址
          </p>
          {!canManage ? <p className="mt-2 text-xs text-amber-300">{WRITE_PERMISSION_HINT}</p> : null}
        </div>
        <div className="flex gap-2">
          <Dialog open={showGuide} onOpenChange={setShowGuide}>
            <DialogTrigger asChild>
              <Button
                variant="outline"
                className="border-[#474951] text-[#d5d5d5] hover:text-white hover:border-[#ff6a3d]"
              >
                <Terminal className="w-4 h-4 mr-2" />
                配置指南
              </Button>
            </DialogTrigger>
            <DialogContent className="bg-[#1f2129] border-[#474951] text-white max-w-2xl max-h-[80vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle className="text-xl">Docker 配置指南</DialogTitle>
              </DialogHeader>
              <div className="space-y-6 mt-4">
                {dockerConfigSteps.map((step, index) => (
                  <div key={index} className="space-y-2">
                    <h4 className="text-[#ff6a3d] font-medium">
                      步骤 {index + 1}: {step.title}
                    </h4>
                    <div className="relative">
                      <pre className="p-4 rounded-lg bg-[#2a2c38] text-sm text-[#d5d5d5] overflow-x-auto">
                        <code>{step.command}</code>
                      </pre>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="absolute top-2 right-2 text-[#d5d5d5] hover:text-white"
                        onClick={() => navigator.clipboard.writeText(step.command)}
                      >
                        复制
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </DialogContent>
          </Dialog>
          <Button
            variant="outline"
            onClick={handleRefresh}
            className="border-[#474951] text-[#d5d5d5] hover:text-white hover:border-[#ff6a3d]"
          >
            <RefreshCw className="w-4 h-4 mr-2" />
            刷新列表
          </Button>
          <Button
            variant="outline"
            onClick={() => setShowOnlyOffline((prev) => !prev)}
            className={cn(
              'border-[#474951] text-[#d5d5d5] hover:text-white hover:border-[#ff6a3d]',
              showOnlyOffline && 'border-yellow-500 text-yellow-400'
            )}
          >
            {showOnlyOffline ? '显示全部设备' : '仅看离线设备'}
          </Button>
          <span className="self-center text-xs text-[#d5d5d5]">状态自动刷新: 15 秒</span>
          <Dialog open={showBindingDialog} onOpenChange={setShowBindingDialog}>
            <DialogTrigger asChild>
              <Button
                disabled={!canManage}
                variant="outline"
                className="border-[#474951] text-[#d5d5d5] hover:text-white hover:border-[#ff6a3d]"
              >
                <ShieldCheck className="w-4 h-4 mr-2" />
                生成绑定包
              </Button>
            </DialogTrigger>
            <DialogContent className="bg-[#1f2129] border-[#474951] text-white max-w-3xl max-h-[85vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>工作站绑定包</DialogTitle>
              </DialogHeader>
              <div className="mt-4 space-y-4">
                <input
                  value={bindingDeviceName}
                  onChange={(e) => setBindingDeviceName(e.target.value)}
                  placeholder="设备名称，例如 MacBook-Pro-zhangsan"
                  className="w-full rounded-md border border-[#474951] bg-[#2a2c38] px-3 py-2 text-white"
                />
              <Button
                  onClick={handleCreateBindingPackage}
                  disabled={!canManage || !bindingDeviceName || bindingBusy}
                  className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white"
                >
                  {bindingBusy ? '生成中...' : '生成绑定包'}
                </Button>

                <div className="rounded-2xl border border-white/10 bg-[#2a2c38] p-4 text-sm text-[#d5d5d5]">
                  <p className="font-medium text-white">步骤 2：执行绑定并生成真实 Agent 命令</p>
                  <div className="mt-3 space-y-3">
                    <input
                      value={bindingIpAddress}
                      onChange={(e) => setBindingIpAddress(e.target.value)}
                      placeholder="设备 IP 地址，例如 192.168.1.23"
                      className="w-full rounded-md border border-[#474951] bg-[#1f2129] px-3 py-2 text-white"
                    />
                    <Button
                      onClick={handleBindWithToken}
                      disabled={!canManage || !bindingPackage || !bindingIpAddress || bindingActivateBusy}
                      className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white"
                    >
                      {bindingActivateBusy ? '绑定中...' : '完成绑定并生成 Agent 命令'}
                    </Button>
                  </div>
                </div>

                {bindingPackage ? (
                  <div className="space-y-4">
                    <div className="rounded-2xl border border-white/10 bg-[#2a2c38] p-4 text-sm text-[#d5d5d5]">
                      <p>设备: {bindingPackage.deviceName}</p>
                      <p className="mt-2">Harbor: {bindingPackage.harborEndpoint}</p>
                      <p className="mt-2">令牌有效期至: {new Date(bindingPackage.expiresAt).toLocaleString('zh-CN')}</p>
                    </div>

                    <div className="space-y-2">
                      <h4 className="font-medium text-[#ff6a3d]">选择系统脚本模板</h4>
                      <div className="flex flex-wrap gap-2">
                        {[
                          { key: 'linux', label: 'Linux' },
                          { key: 'macos', label: 'macOS' },
                          { key: 'windowsPowerShell', label: 'Windows PowerShell' },
                          { key: 'windowsCmd', label: 'Windows CMD' },
                        ].map((item) => (
                          <Button
                            key={item.key}
                            size="sm"
                            variant="outline"
                            className={cn(
                              'border-[#474951] text-[#d5d5d5] hover:text-white hover:border-[#ff6a3d]',
                              bindingPackageOs === item.key && 'border-[#ff6a3d] text-[#ff6a3d]'
                            )}
                            onClick={() => setBindingPackageOs(item.key as typeof bindingPackageOs)}
                          >
                            {item.label}
                          </Button>
                        ))}
                      </div>
                    </div>

                    {[
                      { title: '绑定令牌', content: bindingPackage.token },
                      { title: 'Harbor 登录命令', content: bindingPackage.harborLoginCommand },
                      { title: 'Docker 信任配置命令', content: bindingDockerTrustCommand },
                      { title: '激活命令', content: bindingActivationCommand },
                      { title: '心跳上报接口', content: bindingPackage.heartbeatEndpoint },
                      { title: 'WebSocket Endpoint', content: bindingPackage.heartbeatWsEndpoint },
                      { title: '心跳 Agent 启动模板', content: bindingAgentCommandTemplate },
                      { title: '一键安装脚本', content: bindingInstallScript },
                    ].map((item) => (
                      <div key={item.title} className="space-y-2">
                        <div className="flex items-center justify-between">
                          <h4 className="font-medium text-[#ff6a3d]">{item.title}</h4>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-[#d5d5d5] hover:text-white"
                            onClick={() => navigator.clipboard.writeText(item.content)}
                          >
                            <Copy className="w-4 h-4 mr-1" />
                            复制
                          </Button>
                        </div>
                        <pre className="overflow-x-auto rounded-lg bg-[#11131a] p-4 text-xs text-[#d5d5d5]">
                          <code>{item.content}</code>
                        </pre>
                      </div>
                    ))}

                    {bindingResult ? (
                      <>
                        <div className="rounded-2xl border border-green-500/30 bg-green-500/10 p-4 text-sm text-green-300">
                          绑定成功，环境 ID: {bindingResult.environment.id}
                        </div>
                        {[
                          { title: '实际心跳 Environment ID', content: bindingResult.heartbeat.environmentId },
                          { title: '实际心跳 Token', content: bindingResult.heartbeat.token },
                          { title: '实际 WebSocket Endpoint', content: bindingResult.heartbeat.wsEndpoint },
                          { title: '实际心跳 Agent 启动命令', content: bindingResult.heartbeat.agentCommand },
                        ].map((item) => (
                          <div key={item.title} className="space-y-2">
                            <div className="flex items-center justify-between">
                              <h4 className="font-medium text-green-300">{item.title}</h4>
                              <Button
                                size="sm"
                                variant="ghost"
                                className="text-[#d5d5d5] hover:text-white"
                                onClick={() => navigator.clipboard.writeText(item.content)}
                              >
                                <Copy className="w-4 h-4 mr-1" />
                                复制
                              </Button>
                            </div>
                            <pre className="overflow-x-auto rounded-lg bg-[#11131a] p-4 text-xs text-[#d5d5d5]">
                              <code>{item.content}</code>
                            </pre>
                          </div>
                        ))}
                      </>
                    ) : null}
                  </div>
                ) : (
                  <div className="rounded-2xl border border-dashed border-white/10 bg-[#1f2129]/50 p-4 text-sm text-[#d5d5d5]">
                    生成后可直接复制脚本到办公电脑执行，脚本会配置 Docker Harbor 信任并调用平台绑定接口。
                  </div>
                )}
              </div>
            </DialogContent>
          </Dialog>
          <Dialog open={showCreateDialog} onOpenChange={setShowCreateDialog}>
            <DialogTrigger asChild>
              <Button disabled={!canManage} className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white">
                <Plus className="w-4 h-4 mr-2" />
                绑定新环境
              </Button>
            </DialogTrigger>
            <DialogContent className="bg-[#1f2129] border-[#474951] text-white">
              <DialogHeader>
                <DialogTitle>绑定新环境</DialogTitle>
              </DialogHeader>
              <div className="mt-4 space-y-4">
                <input
                  value={formData.deviceName}
                  onChange={(e) => setFormData((prev) => ({ ...prev, deviceName: e.target.value }))}
                  placeholder="设备名称"
                  className="w-full rounded-md border border-[#474951] bg-[#2a2c38] px-3 py-2 text-white"
                />
                <input
                  value={formData.ipAddress}
                  onChange={(e) => setFormData((prev) => ({ ...prev, ipAddress: e.target.value }))}
                  placeholder="IP 地址"
                  className="w-full rounded-md border border-[#474951] bg-[#2a2c38] px-3 py-2 text-white"
                />
                <Button
                  onClick={handleCreate}
                  disabled={!canManage || !formData.deviceName || !formData.ipAddress}
                  className="w-full bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white"
                >
                  提交绑定
                </Button>
              </div>
            </DialogContent>
          </Dialog>
          <Dialog open={showHeartbeatGuideDialog} onOpenChange={setShowHeartbeatGuideDialog}>
            <DialogContent className="bg-[#1f2129] border-[#474951] text-white max-w-3xl max-h-[85vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>离线设备心跳重连指引</DialogTitle>
              </DialogHeader>
              {heartbeatGuide ? (
                <div className="mt-4 space-y-4">
                  <div className="flex justify-end">
                    <Button
                      variant="outline"
                      className="border-[#474951] text-[#d5d5d5] hover:text-white hover:border-[#ff6a3d]"
                      onClick={handleRunHeartbeatDiagnostics}
                      disabled={heartbeatDiagnosticBusy}
                    >
                      <RefreshCw className="w-4 h-4 mr-2" />
                      {heartbeatDiagnosticBusy ? '诊断中...' : '运行自动诊断'}
                    </Button>
                  </div>
                  {heartbeatGuide.token ? null : (
                    <div className="rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-sm text-amber-200">
                      <p>已有长期凭据不再回显。轮换后将生成一次性 Agent 启动命令。</p>
                      <Button className="mt-2 bg-[#ff6a3d] text-white hover:bg-[#ff6a3d]/90" onClick={handleRotateHeartbeatToken}>
                        轮换 Agent 凭据
                      </Button>
                    </div>
                  )}
                  {[
                    { title: '环境 ID', content: heartbeatGuide.environmentId },
                    { title: '心跳接口', content: heartbeatGuide.endpoint },
                    { title: 'WebSocket Endpoint', content: heartbeatGuide.wsEndpoint },
                    { title: '心跳 Token', content: heartbeatGuide.token || '已有凭据不再回显' },
                    { title: '推荐上报间隔(秒)', content: String(heartbeatGuide.intervalSeconds) },
                  ].map((item) => (
                    <div key={item.title} className="space-y-2">
                      <div className="flex items-center justify-between">
                        <h4 className="font-medium text-[#ff6a3d]">{item.title}</h4>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-[#d5d5d5] hover:text-white"
                          onClick={() => navigator.clipboard.writeText(item.content)}
                        >
                          <Copy className="w-4 h-4 mr-1" />
                          复制
                        </Button>
                      </div>
                      <pre className="overflow-x-auto rounded-lg bg-[#11131a] p-4 text-xs text-[#d5d5d5]">
                        <code>{item.content}</code>
                      </pre>
                    </div>
                  ))}
                  <div className="space-y-2">
                    <h4 className="font-medium text-[#ff6a3d]">选择系统命令模板</h4>
                    <div className="flex flex-wrap gap-2">
                      {[
                        { key: 'linux', label: 'Linux' },
                        { key: 'macos', label: 'macOS' },
                        { key: 'windowsPowerShell', label: 'Windows PowerShell' },
                        { key: 'windowsCmd', label: 'Windows CMD' },
                      ].map((item) => (
                        <Button
                          key={item.key}
                          size="sm"
                          variant="outline"
                          className={cn(
                            'border-[#474951] text-[#d5d5d5] hover:text-white hover:border-[#ff6a3d]',
                            heartbeatCommandOs === item.key && 'border-[#ff6a3d] text-[#ff6a3d]'
                          )}
                          onClick={() => setHeartbeatCommandOs(item.key as typeof heartbeatCommandOs)}
                        >
                          {item.label}
                        </Button>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-2">
                    <h4 className="font-medium text-[#ff6a3d]">执行前检查清单</h4>
                    <div className="rounded-lg border border-white/10 bg-[#11131a] p-3 text-xs text-[#d5d5d5] space-y-2">
                      <p>1. Node.js 可用：运行 <code>{heartbeatNodeVersionCommand}</code>，版本需 &gt;= 18。</p>
                      <p>2. 目录正确：运行 <code>{heartbeatWorkingDirCommand}</code>，确认当前目录包含 <code>tools/workstation-agent.mjs</code>。</p>
                      <p>3. 接口连通：先执行连通性检查命令，返回 200 且 <code>success=true</code>。</p>
                    </div>
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h4 className="font-medium text-[#ff6a3d]">连通性检查命令</h4>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-[#d5d5d5] hover:text-white"
                        onClick={() => navigator.clipboard.writeText(heartbeatConnectivityCommand)}
                      >
                        <Copy className="w-4 h-4 mr-1" />
                        复制
                      </Button>
                    </div>
                    <pre className="overflow-x-auto rounded-lg bg-[#11131a] p-4 text-xs text-[#d5d5d5]">
                      <code>{heartbeatConnectivityCommand}</code>
                    </pre>
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h4 className="font-medium text-[#ff6a3d]">Agent 启动命令</h4>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-[#d5d5d5] hover:text-white"
                        onClick={() =>
                          navigator.clipboard.writeText(heartbeatGuide.commandProfiles[heartbeatCommandOs])
                        }
                      >
                        <Copy className="w-4 h-4 mr-1" />
                        复制
                      </Button>
                    </div>
                    <pre className="overflow-x-auto rounded-lg bg-[#11131a] p-4 text-xs text-[#d5d5d5]">
                      <code>{heartbeatGuide.commandProfiles[heartbeatCommandOs]}</code>
                    </pre>
                  </div>
                  {heartbeatDiagnosticReport ? (
                    <div className="space-y-3 rounded-lg border border-white/10 bg-[#11131a] p-4">
                      <div className="flex flex-wrap items-center gap-3 text-xs">
                        <span className="text-[#d5d5d5]">
                          诊断时间: {new Date(heartbeatDiagnosticReport.executedAt).toLocaleString('zh-CN')}
                        </span>
                        <span className="text-green-400">通过 {heartbeatDiagnosticReport.summary.passed}</span>
                        <span className="text-yellow-400">警告 {heartbeatDiagnosticReport.summary.warning}</span>
                        <span className="text-red-400">失败 {heartbeatDiagnosticReport.summary.failed}</span>
                      </div>
                      <div className="space-y-2">
                        {heartbeatDiagnosticReport.checks.map((check) => (
                          <div key={check.id} className="rounded-md border border-white/10 bg-[#1f2129] p-3 text-xs">
                            <div className="flex items-center justify-between">
                              <p className="text-white font-medium">{check.name}</p>
                              <Badge
                                variant="outline"
                                className={cn(
                                  check.status === 'passed' && 'border-green-500 text-green-400',
                                  check.status === 'warning' && 'border-yellow-500 text-yellow-400',
                                  check.status === 'failed' && 'border-red-500 text-red-400'
                                )}
                              >
                                {check.status === 'passed'
                                  ? '通过'
                                  : check.status === 'warning'
                                  ? '警告'
                                  : '失败'}
                              </Badge>
                            </div>
                            <p className="mt-1 text-[#d5d5d5]">{check.detail}</p>
                            {check.recommendedCommand ? (
                              <div className="mt-2">
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-6 px-2 text-[#d5d5d5] hover:text-white"
                                  onClick={() => navigator.clipboard.writeText(check.recommendedCommand || '')}
                                >
                                  <Copy className="w-3 h-3 mr-1" />
                                  复制建议命令
                                </Button>
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="mt-4 rounded-2xl border border-dashed border-white/10 bg-[#1f2129]/50 p-4 text-sm text-[#d5d5d5]">
                  暂无可用指引，请稍后重试。
                </div>
              )}
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {error && <div className="animate-section text-sm text-red-400">{error}</div>}

      <div className="animate-section rounded-2xl border border-white/10 bg-[#1f2129]/70 p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-white">联调端口要求（核心）</h2>
          <Badge variant="outline" className="border-[#ff6a3d]/40 text-[#ffb49e]">
            办公网闭环
          </Badge>
        </div>
        <div className="mt-3 overflow-x-auto">
          <table className="min-w-full text-left text-xs text-[#d5d5d5]">
            <thead>
              <tr className="border-b border-white/10 text-[#ffb49e]">
                <th className="px-2 py-2 font-medium">目标</th>
                <th className="px-2 py-2 font-medium">通信方向</th>
                <th className="px-2 py-2 font-medium">协议</th>
                <th className="px-2 py-2 font-medium">端口</th>
                <th className="px-2 py-2 font-medium">用途</th>
              </tr>
            </thead>
            <tbody>
              {networkPortRequirements.map((item) => (
                <tr key={`${item.target}-${item.port}`} className="border-b border-white/5">
                  <td className="px-2 py-2 text-white">{item.target}</td>
                  <td className="px-2 py-2">{item.source}</td>
                  <td className="px-2 py-2">{item.protocol}</td>
                  <td className="px-2 py-2">{item.port}</td>
                  <td className="px-2 py-2">{item.purpose}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Team Projects */}
      <div className="animate-section">
        <h2 className="text-lg font-semibold text-white mb-4">团队项目</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {teamProjects.map((project, index) => (
            <Card
              key={project.id}
              className="bg-[#474951]/50 border-[#474951] hover:border-[#ff6a3d]/50 transition-all duration-300 card-hover"
              style={{ animationDelay: `${index * 0.1}s` }}
            >
              <CardContent className="p-5">
                <div className="flex items-start justify-between mb-3">
                  <h3 className="text-white font-semibold">{project.name}</h3>
                  <Badge variant="outline" className="border-[#ff6a3d] text-[#ff6a3d]">
                    {project.harborProjectId}
                  </Badge>
                </div>
                <p className="text-[#d5d5d5] text-sm mb-4">{project.description}</p>
                <div className="flex items-center justify-between">
                  <div className="flex -space-x-2">
                    {project.members.slice(0, 3).map((member) => (
                      <img
                        key={member.id}
                        src={member.avatar}
                        alt={member.name}
                        className="w-8 h-8 rounded-full border-2 border-[#474951] bg-[#1f2129]"
                        title={member.name}
                      />
                    ))}
                    {project.members.length > 3 && (
                      <div className="w-8 h-8 rounded-full border-2 border-[#474951] bg-[#1f2129] flex items-center justify-center text-xs text-[#d5d5d5]">
                        +{project.members.length - 3}
                      </div>
                    )}
                  </div>
                  <span className="text-[#d5d5d5] text-xs">
                    {project.members.length} 成员
                  </span>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>

      {/* Bound Environments */}
      <div className="animate-section">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-white">已绑定环境</h2>
          <span className="text-sm text-[#d5d5d5]">
            当前显示 {visibleEnvironments.length} / {devEnvironments.length}
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {visibleEnvironments.map((env, index) => (
            <EnvCard
              key={env.id}
              env={env}
              delay={0.3 + index * 0.1}
              canManage={canManage}
              heartbeatGuideBusy={heartbeatGuideLoadingEnvironmentId === env.id}
              onOpenHeartbeatGuide={handleOpenHeartbeatGuide}
              onUnbindEnvironment={handleUnbindEnvironment}
              onPermissionDenied={() => setError(WRITE_PERMISSION_HINT)}
            />
          ))}
          
          {/* Add New Card */}
          <Card
            onClick={() => {
              if (!canManage) {
                setError(WRITE_PERMISSION_HINT);
                return;
              }
              setShowCreateDialog(true);
            }}
            className="bg-[#474951]/30 border-dashed border-[#474951] hover:border-[#ff6a3d]/50 transition-all duration-300 cursor-pointer group"
          >
            <CardContent className="p-6 flex flex-col items-center justify-center h-full min-h-[300px]">
              <div className="w-16 h-16 rounded-full bg-[#1f2129] flex items-center justify-center mb-4 group-hover:bg-[#ff6a3d]/20 transition-colors duration-300">
                <Plus className="w-8 h-8 text-[#d5d5d5] group-hover:text-[#ff6a3d] transition-colors duration-300" />
              </div>
              <h3 className="text-white font-semibold mb-2">绑定新环境</h3>
              <p className="text-[#d5d5d5] text-sm text-center">
                将您的开发设备与平台绑定
              </p>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Tool Integration Guide */}
      <div className="animate-section">
        <h2 className="text-lg font-semibold text-white mb-4">工具集成指引</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {toolIntegrationGuides.map((tool, index) => {
            const Icon = tool.icon;
            return (
              <Card
                key={tool.name}
                className="bg-[#474951]/50 border-[#474951] hover:border-[#ff6a3d]/50 transition-all duration-300"
                style={{ animationDelay: `${index * 0.1}s` }}
              >
                <CardContent className="p-5">
                  <div className="flex items-start justify-between mb-3">
                    <div className="w-10 h-10 rounded-lg bg-[#1f2129] flex items-center justify-center">
                      <Icon className="w-5 h-5 text-[#ff6a3d]" />
                    </div>
                    {tool.configured ? (
                      <Badge className="bg-green-500/20 text-green-500 border-0">
                        已配置
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="border-[#d5d5d5] text-[#d5d5d5]">
                        未配置
                      </Badge>
                    )}
                  </div>
                  <h3 className="text-white font-semibold mb-1">{tool.name}</h3>
                  <p className="text-[#d5d5d5] text-sm">{tool.desc}</p>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="mt-3 text-[#ff6a3d] hover:text-[#ff6a3d] hover:bg-[#ff6a3d]/10 p-0"
                    onClick={() => setActiveToolGuide(tool)}
                  >
                    查看指引
                    <ExternalLink className="w-3 h-3 ml-1" />
                  </Button>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </div>
      <Dialog open={Boolean(activeToolGuide)} onOpenChange={(open) => !open && setActiveToolGuide(null)}>
        <DialogContent className="bg-[#1f2129] border-[#474951] text-white max-w-2xl">
          <DialogHeader>
            <DialogTitle>{activeToolGuide?.name} 集成指引</DialogTitle>
          </DialogHeader>
          {activeToolGuide ? (
            <div className="space-y-4 mt-2">
              <p className="text-sm text-[#d5d5d5]">{activeToolGuide.desc}</p>
              <div className="rounded-lg border border-white/10 bg-[#11131a] p-4">
                <ol className="space-y-2 text-sm text-[#d5d5d5] list-decimal list-inside">
                  {activeToolGuide.steps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
              </div>
              <p className="text-xs text-amber-300">
                建议先在“生成绑定包”中完成当前设备绑定，再回到开发工具执行构建/推送。
              </p>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
