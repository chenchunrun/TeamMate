import { useStore } from '@/hooks/useStore';
import {
  Container,
  Search,
  Filter,
  Trash2,
  Upload,
  RefreshCw,
  Clock,
  User,
  AlertTriangle,
  Check,
  ChevronDown,
  Tag,
  Copy,
  ExternalLink,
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
import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';

function formatSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = bytes;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex++;
  }
  return `${size.toFixed(2)} ${units[unitIndex]}`;
}

function formatDate(dateString: string): string {
  const date = new Date(dateString);
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  
  if (days === 0) {
    const hours = Math.floor(diff / (1000 * 60 * 60));
    if (hours === 0) {
      const minutes = Math.floor(diff / (1000 * 60));
      return minutes === 0 ? '刚刚' : `${minutes} 分钟前`;
    }
    return `${hours} 小时前`;
  } else if (days === 1) {
    return '昨天';
  } else if (days < 7) {
    return `${days} 天前`;
  } else {
    return date.toLocaleDateString('zh-CN');
  }
}

export function ImageManager() {
  const { images, harborProjects, deleteImage } = useStore();
  const sectionRef = useRef<HTMLDivElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedProject, setSelectedProject] = useState('all');
  const [selectedImage, setSelectedImage] = useState<typeof images[0] | null>(null);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showPushDialog, setShowPushDialog] = useState(false);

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

  const filteredImages = images.filter((image) => {
    const matchesSearch =
      image.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      image.tag.toLowerCase().includes(searchQuery.toLowerCase()) ||
      image.pushedBy.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesProject =
      selectedProject === 'all' || image.projectId === selectedProject;
    return matchesSearch && matchesProject;
  });

  const handleDelete = () => {
    if (selectedImage) {
      deleteImage(selectedImage.id);
      setShowDeleteDialog(false);
      setSelectedImage(null);
    }
  };

  const getVulnerabilityBadge = (vulns: typeof images[0]['vulnerabilities']) => {
    const total = vulns.critical + vulns.high + vulns.medium + vulns.low;
    if (vulns.critical > 0) {
      return (
        <Badge className="bg-red-500/20 text-red-500 border-0">
          <AlertTriangle className="w-3 h-3 mr-1" />
          {vulns.critical} 严重
        </Badge>
      );
    } else if (vulns.high > 0) {
      return (
        <Badge className="bg-orange-500/20 text-orange-500 border-0">
          <AlertTriangle className="w-3 h-3 mr-1" />
          {vulns.high} 高危
        </Badge>
      );
    } else if (total > 0) {
      return (
        <Badge className="bg-yellow-500/20 text-yellow-500 border-0">
          {total} 漏洞
        </Badge>
      );
    }
    return (
      <Badge className="bg-green-500/20 text-green-500 border-0">
        <Check className="w-3 h-3 mr-1" />
        安全
      </Badge>
    );
  };

  return (
    <div ref={sectionRef} className="p-6 space-y-6">
      {/* Page Title */}
      <div className="animate-section flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">镜像管理</h1>
          <p className="text-[#d5d5d5] mt-1">
            对接 Harbor 镜像库，管理 AI 应用镜像的推送、查看和删除
          </p>
        </div>
        <Dialog open={showPushDialog} onOpenChange={setShowPushDialog}>
          <DialogTrigger asChild>
            <Button className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white">
              <Upload className="w-4 h-4 mr-2" />
              推送镜像
            </Button>
          </DialogTrigger>
          <DialogContent className="bg-[#1f2129] border-[#474951] text-white">
            <DialogHeader>
              <DialogTitle>推送镜像到 Harbor</DialogTitle>
              <DialogDescription className="text-[#d5d5d5]">
                将本地构建的镜像推送到 Harbor 镜像库
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 mt-4">
              <div>
                <label className="text-sm text-[#d5d5d5] mb-2 block">选择本地镜像</label>
                <Select>
                  <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white">
                    <SelectValue placeholder="选择镜像" />
                  </SelectTrigger>
                  <SelectContent className="bg-[#1f2129] border-[#474951]">
                    <SelectItem value="local1">ai-model-server:local</SelectItem>
                    <SelectItem value="local2">data-pipeline:dev</SelectItem>
                    <SelectItem value="local3">jupyter-gpu:test</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-sm text-[#d5d5d5] mb-2 block">目标项目</label>
                <Select>
                  <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white">
                    <SelectValue placeholder="选择项目" />
                  </SelectTrigger>
                  <SelectContent className="bg-[#1f2129] border-[#474951]">
                    {harborProjects.map((project) => (
                      <SelectItem key={project.id} value={project.id}>
                        {project.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-sm text-[#d5d5d5] mb-2 block">镜像名称</label>
                <Input
                  placeholder="输入镜像名称"
                  className="bg-[#2a2c38] border-[#474951] text-white"
                />
              </div>
              <div>
                <label className="text-sm text-[#d5d5d5] mb-2 block">标签</label>
                <Input
                  placeholder="例如: v1.0.0"
                  className="bg-[#2a2c38] border-[#474951] text-white"
                />
              </div>
            </div>
            <DialogFooter className="mt-6">
              <Button
                variant="outline"
                onClick={() => setShowPushDialog(false)}
                className="border-[#474951] text-[#d5d5d5]"
              >
                取消
              </Button>
              <Button className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white">
                <Upload className="w-4 h-4 mr-2" />
                开始推送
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
            placeholder="搜索镜像名称、标签或推送者..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-10 bg-[#1f2129] border-[#474951] text-white"
          />
        </div>
        <Select value={selectedProject} onValueChange={setSelectedProject}>
          <SelectTrigger className="w-48 bg-[#1f2129] border-[#474951] text-white">
            <Filter className="w-4 h-4 mr-2" />
            <SelectValue placeholder="筛选项目" />
          </SelectTrigger>
          <SelectContent className="bg-[#1f2129] border-[#474951]">
            <SelectItem value="all">全部项目</SelectItem>
            {harborProjects.map((project) => (
              <SelectItem key={project.id} value={project.id}>
                {project.name}
              </SelectItem>
            ))}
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

      {/* Images Grid */}
      <div className="animate-section grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
        {filteredImages.map((image, index) => (
          <Card
            key={image.id}
            className="bg-[#474951]/50 border-[#474951] hover:border-[#ff6a3d]/50 transition-all duration-300 group"
            style={{ animationDelay: `${index * 0.05}s` }}
          >
            <CardContent className="p-5">
              {/* Header */}
              <div className="flex items-start justify-between mb-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-lg bg-[#1f2129] flex items-center justify-center">
                    <Container className="w-5 h-5 text-[#ff6a3d]" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-white font-semibold truncate">{image.name}</h3>
                    <div className="flex items-center gap-2">
                      <Tag className="w-3 h-3 text-[#d5d5d5]" />
                      <span className="text-[#ff6a3d] text-sm">{image.tag}</span>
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
                    <DropdownMenuItem
                      className="text-white hover:bg-[#474951] cursor-pointer"
                      onClick={() => navigator.clipboard.writeText(image.fullName)}
                    >
                      <Copy className="w-4 h-4 mr-2" />
                      复制完整名称
                    </DropdownMenuItem>
                    <DropdownMenuItem className="text-white hover:bg-[#474951] cursor-pointer">
                      <ExternalLink className="w-4 h-4 mr-2" />
                      在 Harbor 中查看
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="text-red-400 hover:bg-red-500/10 cursor-pointer"
                      onClick={() => {
                        setSelectedImage(image);
                        setShowDeleteDialog(true);
                      }}
                    >
                      <Trash2 className="w-4 h-4 mr-2" />
                      删除镜像
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {/* Info */}
              <div className="space-y-2 mb-4">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-[#d5d5d5]">大小</span>
                  <span className="text-white">{formatSize(image.size)}</span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-[#d5d5d5]">Digest</span>
                  <span className="text-white font-mono text-xs">
                    {image.digest.slice(0, 20)}...
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-[#d5d5d5]">推送时间</span>
                  <div className="flex items-center gap-1 text-white">
                    <Clock className="w-3 h-3" />
                    {formatDate(image.pushedAt)}
                  </div>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-[#d5d5d5]">推送者</span>
                  <div className="flex items-center gap-1 text-white">
                    <User className="w-3 h-3" />
                    {image.pushedBy}
                  </div>
                </div>
              </div>

              {/* Vulnerabilities */}
              <div className="pt-3 border-t border-[#474951]">
                <div className="flex items-center justify-between">
                  <span className="text-[#d5d5d5] text-sm">安全扫描</span>
                  {getVulnerabilityBadge(image.vulnerabilities)}
                </div>
                {(image.vulnerabilities.critical > 0 || image.vulnerabilities.high > 0) && (
                  <div className="flex gap-2 mt-2">
                    {image.vulnerabilities.critical > 0 && (
                      <span className="text-xs text-red-400">
                        {image.vulnerabilities.critical} 严重
                      </span>
                    )}
                    {image.vulnerabilities.high > 0 && (
                      <span className="text-xs text-orange-400">
                        {image.vulnerabilities.high} 高危
                      </span>
                    )}
                    {image.vulnerabilities.medium > 0 && (
                      <span className="text-xs text-yellow-400">
                        {image.vulnerabilities.medium} 中危
                      </span>
                    )}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Empty State */}
      {filteredImages.length === 0 && (
        <div className="animate-section flex flex-col items-center justify-center py-16">
          <div className="w-20 h-20 rounded-full bg-[#1f2129] flex items-center justify-center mb-4">
            <Container className="w-10 h-10 text-[#d5d5d5]" />
          </div>
          <h3 className="text-white font-semibold mb-2">未找到镜像</h3>
          <p className="text-[#d5d5d5] text-sm">
            尝试调整搜索条件或推送新镜像
          </p>
        </div>
      )}

      {/* Delete Dialog */}
      <Dialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <DialogContent className="bg-[#1f2129] border-[#474951] text-white">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-red-500" />
              确认删除镜像
            </DialogTitle>
            <DialogDescription className="text-[#d5d5d5]">
              此操作不可撤销。镜像删除后将无法恢复。
            </DialogDescription>
          </DialogHeader>
          {selectedImage && (
            <div className="mt-4 p-4 rounded-lg bg-[#2a2c38]">
              <p className="text-white font-medium">{selectedImage.name}:{selectedImage.tag}</p>
              <p className="text-[#d5d5d5] text-sm mt-1">{selectedImage.fullName}</p>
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
