import { useStore } from '@/hooks/useStore';
import { cn } from '@/lib/utils';
import {
  Laptop,
  Check,
  X,
  RefreshCw,
  Plus,
  Terminal,
  Settings,
  ExternalLink,
  Code2,
  Brain,
  BookOpen,
  Container,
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
    status: 'online' | 'offline';
  };
  delay: number;
}

function EnvCard({ env, delay }: EnvCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);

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
        </div>

        {/* Actions */}
        <div className="flex gap-2 mt-4">
          <Button
            variant="outline"
            size="sm"
            className="flex-1 border-[#474951] text-[#d5d5d5] hover:text-white hover:border-[#ff6a3d]"
          >
            <RefreshCw className="w-4 h-4 mr-1" />
            刷新
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="flex-1 border-[#474951] text-[#d5d5d5] hover:text-white hover:border-[#ff6a3d]"
          >
            <Settings className="w-4 h-4 mr-1" />
            配置
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function DevEnvironmentModule() {
  const { devEnvironments, teamProjects } = useStore();
  const sectionRef = useRef<HTMLDivElement>(null);
  const [showGuide, setShowGuide] = useState(false);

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

  const dockerConfigSteps = [
    {
      title: '配置 Docker Daemon',
      command: `sudo mkdir -p /etc/docker
sudo tee /etc/docker/daemon.json <<EOF
{
  "insecure-registries": ["harbor.company.com"]
}
EOF
sudo systemctl restart docker`,
    },
    {
      title: '登录 Harbor',
      command: 'docker login harbor.company.com -u your-username',
    },
    {
      title: '验证配置',
      command: 'docker pull harbor.company.com/library/hello-world',
    },
  ];

  return (
    <div ref={sectionRef} className="p-6 space-y-6">
      {/* Page Title */}
      <div className="animate-section flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">开发环境绑定</h1>
          <p className="text-[#d5d5d5] mt-1">
            管理办公区个人电脑与平台的绑定关系，自动配置 Docker 信任 Harbor 地址
          </p>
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
          <Button className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white">
            <Plus className="w-4 h-4 mr-2" />
            绑定新环境
          </Button>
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
        <h2 className="text-lg font-semibold text-white mb-4">已绑定环境</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {devEnvironments.map((env, index) => (
            <EnvCard key={env.id} env={env} delay={0.3 + index * 0.1} />
          ))}
          
          {/* Add New Card */}
          <Card className="bg-[#474951]/30 border-dashed border-[#474951] hover:border-[#ff6a3d]/50 transition-all duration-300 cursor-pointer group">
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
          {[
            { name: 'VS Code', icon: Code2, desc: '安装 Docker 扩展，配置 Harbor 证书', configured: true },
            { name: 'PyCharm', icon: Brain, desc: '配置 Docker 远程解释器', configured: true },
            { name: 'JupyterLab', icon: BookOpen, desc: '配置 Notebook 服务器与镜像推送', configured: false },
            { name: 'Docker Desktop', icon: Container, desc: '配置 Harbor 为不安全注册表', configured: true },
          ].map((tool, index) => {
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
    </div>
  );
}
