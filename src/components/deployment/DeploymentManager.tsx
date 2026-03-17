import { useStore } from '@/hooks/useStore';
import { cn } from '@/lib/utils';
import {
  Rocket,
  Plus,
  Search,
  Filter,
  RefreshCw,
  Play,
  Square,
  RotateCcw,
  Trash2,
  ExternalLink,
  Clock,
  ChevronDown,
  AlertCircle,
} from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';

export function DeploymentManager() {
  const {
    deployments,
    images,
    createDeployment,
    deleteDeployment,
    restartDeployment,
    stopDeployment,
  } = useStore();
  const sectionRef = useRef<HTMLDivElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('all');
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [selectedDeployment, setSelectedDeployment] = useState<typeof deployments[0] | null>(null);

  // Form state
  const [formData, setFormData] = useState({
    name: '',
    namespace: 'default',
    image: '',
    tag: '',
    replicas: 1,
    containerPort: 8080,
    servicePort: 80,
    ingressEnabled: false,
    ingressHost: '',
  });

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

  const filteredDeployments = deployments.filter((deployment) => {
    const matchesSearch =
      deployment.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      deployment.namespace.toLowerCase().includes(searchQuery.toLowerCase()) ||
      deployment.image.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesStatus =
      selectedStatus === 'all' || deployment.status === selectedStatus;
    return matchesSearch && matchesStatus;
  });

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'running':
        return (
          <Badge className="bg-green-500/20 text-green-500 border-0">
            <div className="w-1.5 h-1.5 rounded-full bg-green-500 mr-1.5 animate-pulse" />
            运行中
          </Badge>
        );
      case 'pending':
        return (
          <Badge className="bg-yellow-500/20 text-yellow-500 border-0">
            <div className="w-1.5 h-1.5 rounded-full bg-yellow-500 mr-1.5 animate-pulse" />
            等待中
          </Badge>
        );
      case 'stopped':
        return (
          <Badge className="bg-gray-500/20 text-gray-400 border-0">
            <div className="w-1.5 h-1.5 rounded-full bg-gray-400 mr-1.5" />
            已停止
          </Badge>
        );
      case 'failed':
        return (
          <Badge className="bg-red-500/20 text-red-500 border-0">
            <AlertCircle className="w-3 h-3 mr-1" />
            失败
          </Badge>
        );
      default:
        return <Badge variant="outline">{status}</Badge>;
    }
  };

  const handleCreate = () => {
    const newDeployment = {
      id: Date.now().toString(),
      name: formData.name,
      namespace: formData.namespace,
      image: formData.image,
      replicas: formData.replicas,
      availableReplicas: 0,
      ports: [
        {
          containerPort: formData.containerPort,
          servicePort: formData.servicePort,
          protocol: 'TCP' as const,
        },
      ],
      ingressEnabled: formData.ingressEnabled,
      ingressHost: formData.ingressHost,
      status: 'pending' as const,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      labels: { app: formData.name },
      env: {},
    };
    createDeployment(newDeployment);
    setShowCreateDialog(false);
    setFormData({
      name: '',
      namespace: 'default',
      image: '',
      tag: '',
      replicas: 1,
      containerPort: 8080,
      servicePort: 80,
      ingressEnabled: false,
      ingressHost: '',
    });
  };

  const handleDelete = () => {
    if (selectedDeployment) {
      deleteDeployment(selectedDeployment.id);
      setShowDeleteDialog(false);
      setSelectedDeployment(null);
    }
  };

  return (
    <div ref={sectionRef} className="p-6 space-y-6">
      {/* Page Title */}
      <div className="animate-section flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">应用部署</h1>
          <p className="text-[#d5d5d5] mt-1">
            管理 K8s 应用部署，支持镜像选择、端口配置和 Ingress 规则关联
          </p>
        </div>
        <Dialog open={showCreateDialog} onOpenChange={setShowCreateDialog}>
          <DialogTrigger asChild>
            <Button className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white">
              <Plus className="w-4 h-4 mr-2" />
              创建部署
            </Button>
          </DialogTrigger>
          <DialogContent className="bg-[#1f2129] border-[#474951] text-white max-w-2xl max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>创建新部署</DialogTitle>
              <DialogDescription className="text-[#d5d5d5]">
                配置应用部署参数，自动生成 K8s 部署配置
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 mt-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label className="text-[#d5d5d5]">应用名称</Label>
                  <Input
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    placeholder="my-app"
                    className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                  />
                </div>
                <div>
                  <Label className="text-[#d5d5d5]">命名空间</Label>
                  <Select
                    value={formData.namespace}
                    onValueChange={(value) => setFormData({ ...formData, namespace: value })}
                  >
                    <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white mt-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-[#1f2129] border-[#474951]">
                      <SelectItem value="default">default</SelectItem>
                      <SelectItem value="production">production</SelectItem>
                      <SelectItem value="staging">staging</SelectItem>
                      <SelectItem value="ai-platform">ai-platform</SelectItem>
                      <SelectItem value="data-science">data-science</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div>
                <Label className="text-[#d5d5d5]">选择镜像</Label>
                <Select
                  value={formData.image}
                  onValueChange={(value) => {
                    const image = images.find((i) => i.id === value);
                    if (image) {
                      setFormData({
                        ...formData,
                        image: image.fullName,
                        tag: image.tag,
                      });
                    }
                  }}
                >
                  <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white mt-1">
                    <SelectValue placeholder="选择 Harbor 镜像" />
                  </SelectTrigger>
                  <SelectContent className="bg-[#1f2129] border-[#474951]">
                    {images.map((image) => (
                      <SelectItem key={image.id} value={image.id}>
                        {image.name}:{image.tag}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label className="text-[#d5d5d5]">副本数</Label>
                <div className="flex items-center gap-4 mt-1">
                  <Input
                    type="number"
                    min={1}
                    max={10}
                    value={formData.replicas}
                    onChange={(e) =>
                      setFormData({ ...formData, replicas: parseInt(e.target.value) || 1 })
                    }
                    className="bg-[#2a2c38] border-[#474951] text-white w-24"
                  />
                  <span className="text-[#d5d5d5] text-sm">Pod 实例数量</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label className="text-[#d5d5d5]">容器端口</Label>
                  <Input
                    type="number"
                    value={formData.containerPort}
                    onChange={(e) =>
                      setFormData({ ...formData, containerPort: parseInt(e.target.value) || 80 })
                    }
                    className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                  />
                </div>
                <div>
                  <Label className="text-[#d5d5d5]">服务端口</Label>
                  <Input
                    type="number"
                    value={formData.servicePort}
                    onChange={(e) =>
                      setFormData({ ...formData, servicePort: parseInt(e.target.value) || 80 })
                    }
                    className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                  />
                </div>
              </div>

              <div className="flex items-center gap-4">
                <Switch
                  checked={formData.ingressEnabled}
                  onCheckedChange={(checked) =>
                    setFormData({ ...formData, ingressEnabled: checked })
                  }
                />
                <Label className="text-[#d5d5d5]">启用 Ingress 访问</Label>
              </div>

              {formData.ingressEnabled && (
                <div>
                  <Label className="text-[#d5d5d5]">Ingress 域名</Label>
                  <Input
                    value={formData.ingressHost}
                    onChange={(e) => setFormData({ ...formData, ingressHost: e.target.value })}
                    placeholder="app.company.com"
                    className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                  />
                </div>
              )}
            </div>
            <DialogFooter className="mt-6">
              <Button
                variant="outline"
                onClick={() => setShowCreateDialog(false)}
                className="border-[#474951] text-[#d5d5d5]"
              >
                取消
              </Button>
              <Button
                onClick={handleCreate}
                disabled={!formData.name || !formData.image}
                className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white"
              >
                <Rocket className="w-4 h-4 mr-2" />
                创建部署
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {/* Filters */}
      <div className="animate-section flex flex-col sm:flex-row gap-4">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#d5d5d5]" />
          <Input
            placeholder="搜索部署名称、命名空间或镜像..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-10 bg-[#1f2129] border-[#474951] text-white"
          />
        </div>
        <Select value={selectedStatus} onValueChange={setSelectedStatus}>
          <SelectTrigger className="w-40 bg-[#1f2129] border-[#474951] text-white">
            <Filter className="w-4 h-4 mr-2" />
            <SelectValue placeholder="状态筛选" />
          </SelectTrigger>
          <SelectContent className="bg-[#1f2129] border-[#474951]">
            <SelectItem value="all">全部状态</SelectItem>
            <SelectItem value="running">运行中</SelectItem>
            <SelectItem value="pending">等待中</SelectItem>
            <SelectItem value="stopped">已停止</SelectItem>
            <SelectItem value="failed">失败</SelectItem>
          </SelectContent>
        </Select>
        <Button
          variant="outline"
          className="border-[#474951] text-[#d5d5d5] hover:text-white"
        >
          <RefreshCw className="w-4 h-4 mr-2" />
          刷新
        </Button>
      </div>

      {/* Deployments Grid */}
      <div className="animate-section grid grid-cols-1 lg:grid-cols-2 gap-4">
        {filteredDeployments.map((deployment, index) => (
          <Card
            key={deployment.id}
            className="bg-[#474951]/50 border-[#474951] hover:border-[#ff6a3d]/50 transition-all duration-300"
            style={{ animationDelay: `${index * 0.05}s` }}
          >
            <CardContent className="p-5">
              {/* Header */}
              <div className="flex items-start justify-between mb-4">
                <div className="flex items-center gap-3">
                  <div
                    className={cn(
                      'w-10 h-10 rounded-lg flex items-center justify-center',
                      deployment.status === 'running'
                        ? 'bg-green-500/20'
                        : deployment.status === 'pending'
                        ? 'bg-yellow-500/20'
                        : 'bg-gray-500/20'
                    )}
                  >
                    <Rocket
                      className={cn(
                        'w-5 h-5',
                        deployment.status === 'running'
                          ? 'text-green-500'
                          : deployment.status === 'pending'
                          ? 'text-yellow-500'
                          : 'text-gray-400'
                      )}
                    />
                  </div>
                  <div>
                    <h3 className="text-white font-semibold">{deployment.name}</h3>
                    <div className="flex items-center gap-2 mt-0.5">
                      <Badge variant="outline" className="text-xs border-[#474951]">
                        {deployment.namespace}
                      </Badge>
                      {getStatusBadge(deployment.status)}
                    </div>
                  </div>
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-[#d5d5d5] hover:text-white"
                    >
                      <ChevronDown className="w-4 h-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="bg-[#1f2129] border-[#474951]">
                    {deployment.status === 'running' && (
                      <DropdownMenuItem
                        className="text-white hover:bg-[#474951] cursor-pointer"
                        onClick={() => stopDeployment(deployment.id)}
                      >
                        <Square className="w-4 h-4 mr-2" />
                        停止
                      </DropdownMenuItem>
                    )}
                    {(deployment.status === 'stopped' || deployment.status === 'failed') && (
                      <DropdownMenuItem
                        className="text-white hover:bg-[#474951] cursor-pointer"
                        onClick={() => restartDeployment(deployment.id)}
                      >
                        <Play className="w-4 h-4 mr-2" />
                        启动
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem
                      className="text-white hover:bg-[#474951] cursor-pointer"
                      onClick={() => restartDeployment(deployment.id)}
                    >
                      <RotateCcw className="w-4 h-4 mr-2" />
                      重启
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="text-red-400 hover:bg-red-500/10 cursor-pointer"
                      onClick={() => {
                        setSelectedDeployment(deployment);
                        setShowDeleteDialog(true);
                      }}
                    >
                      <Trash2 className="w-4 h-4 mr-2" />
                      删除
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {/* Info */}
              <div className="space-y-2 mb-4">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-[#d5d5d5]">镜像</span>
                  <span className="text-white font-mono text-xs truncate max-w-[200px]">
                    {deployment.image}
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-[#d5d5d5]">副本</span>
                  <span className="text-white">
                    {deployment.availableReplicas}/{deployment.replicas} 可用
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-[#d5d5d5]">端口映射</span>
                  <span className="text-white font-mono text-xs">
                    {deployment.ports.map((p) => `${p.containerPort}:${p.servicePort}`).join(', ')}
                  </span>
                </div>
                {deployment.ingressEnabled && (
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-[#d5d5d5]">访问地址</span>
                    <a
                      href={`http://${deployment.ingressHost}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[#ff6a3d] hover:underline flex items-center gap-1"
                    >
                      {deployment.ingressHost}
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="flex items-center justify-between pt-3 border-t border-[#474951]">
                <div className="flex items-center gap-1 text-xs text-[#d5d5d5]">
                  <Clock className="w-3 h-3" />
                  更新于 {new Date(deployment.updatedAt).toLocaleString('zh-CN')}
                </div>
                <div className="flex gap-2">
                  {deployment.status === 'running' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-yellow-500 hover:text-yellow-400 hover:bg-yellow-500/10"
                      onClick={() => stopDeployment(deployment.id)}
                    >
                      <Square className="w-4 h-4" />
                    </Button>
                  )}
                  {(deployment.status === 'stopped' || deployment.status === 'failed') && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-green-500 hover:text-green-400 hover:bg-green-500/10"
                      onClick={() => restartDeployment(deployment.id)}
                    >
                      <Play className="w-4 h-4" />
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-[#ff6a3d] hover:text-[#ff6a3d] hover:bg-[#ff6a3d]/10"
                    onClick={() => restartDeployment(deployment.id)}
                  >
                    <RotateCcw className="w-4 h-4" />
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Empty State */}
      {filteredDeployments.length === 0 && (
        <div className="animate-section flex flex-col items-center justify-center py-16">
          <div className="w-20 h-20 rounded-full bg-[#1f2129] flex items-center justify-center mb-4">
            <Rocket className="w-10 h-10 text-[#d5d5d5]" />
          </div>
          <h3 className="text-white font-semibold mb-2">未找到部署</h3>
          <p className="text-[#d5d5d5] text-sm">
            尝试调整筛选条件或创建新部署
          </p>
        </div>
      )}

      {/* Delete Dialog */}
      <Dialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <DialogContent className="bg-[#1f2129] border-[#474951] text-white">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertCircle className="w-5 h-5 text-red-500" />
              确认删除部署
            </DialogTitle>
            <DialogDescription className="text-[#d5d5d5]">
              此操作将删除该部署及其所有关联资源，不可撤销。
            </DialogDescription>
          </DialogHeader>
          {selectedDeployment && (
            <div className="mt-4 p-4 rounded-lg bg-[#2a2c38]">
              <p className="text-white font-medium">{selectedDeployment.name}</p>
              <p className="text-[#d5d5d5] text-sm">
                命名空间: {selectedDeployment.namespace}
              </p>
            </div>
          )}
          <DialogFooter className="mt-6">
            <Button
              variant="outline"
              onClick={() => setShowDeleteDialog(false)}
              className="border-[#474951] text-[#d5d5d5]"
            >
              取消
            </Button>
            <Button
              onClick={handleDelete}
              className="bg-red-500 hover:bg-red-600 text-white"
            >
              <Trash2 className="w-4 h-4 mr-2" />
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
