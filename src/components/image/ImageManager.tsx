import { useStore } from '@/hooks/useStore';
import { useRealtimeChannel } from '@/hooks/useRealtimeChannel';
import { api } from '@/lib/api';
import { canManagePlatform, isAdmin, WRITE_PERMISSION_HINT } from '@/lib/permissions';
import { formatActionError } from '@/lib/errorHints';
import { cn } from '@/lib/utils';
import type {
  HarborDiagnostics,
  HarborRepository,
  ImagePushApprovalRequest,
  ImagePushPrecheckReport,
  ImagePushTask,
} from '@/types';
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
  Boxes,
  Layers3,
  ServerCog,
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

const IMAGE_PUSH_DRAFT_KEY = 'teamwork:image-push-draft';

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
  const { images, harborProjects, platformProfile, currentUser, deleteImage, setImages } = useStore();
  const sectionRef = useRef<HTMLDivElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedProject, setSelectedProject] = useState('all');
  const [selectedImage, setSelectedImage] = useState<typeof images[0] | null>(null);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showPushDialog, setShowPushDialog] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [repositoryError, setRepositoryError] = useState<string | null>(null);
  const [repositoriesLoading, setRepositoriesLoading] = useState(false);
  const [repositories, setRepositories] = useState<HarborRepository[]>([]);
  const [diagnostics, setDiagnostics] = useState<HarborDiagnostics | null>(null);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const [lastRealtimeEventAt, setLastRealtimeEventAt] = useState<string | null>(null);
  const realtimeRefreshTimerRef = useRef<number | null>(null);
  const [pushForm, setPushForm] = useState({
    sourceImage: '',
    targetProject: '',
    targetName: '',
    targetTag: '',
    reason: '',
  });
  const [pushTasks, setPushTasks] = useState<ImagePushTask[]>([]);
  const [pushRequests, setPushRequests] = useState<ImagePushApprovalRequest[]>([]);
  const [pushPrecheck, setPushPrecheck] = useState<ImagePushPrecheckReport | null>(null);
  const [precheckLoading, setPrecheckLoading] = useState(false);
  const canManage = canManagePlatform(currentUser);
  const isCurrentAdmin = isAdmin(currentUser);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      const raw = window.localStorage.getItem(IMAGE_PUSH_DRAFT_KEY);
      if (!raw) return;
      const draft = JSON.parse(raw) as typeof pushForm;
      setPushForm((current) => ({ ...current, ...draft }));
    } catch {
      window.localStorage.removeItem(IMAGE_PUSH_DRAFT_KEY);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const hasDraft = Object.values(pushForm).some((value) => value.trim().length > 0);
    if (!hasDraft) {
      window.localStorage.removeItem(IMAGE_PUSH_DRAFT_KEY);
      return;
    }
    window.localStorage.setItem(IMAGE_PUSH_DRAFT_KEY, JSON.stringify(pushForm));
  }, [pushForm]);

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
    api.getImagePushTasks()
      .then(setPushTasks)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    api.getImagePushRequests()
      .then(setPushRequests)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    setDiagnosticsLoading(true);
    api.getHarborDiagnostics()
      .then((data) => {
        setDiagnostics(data);
        setDiagnosticsError(null);
      })
      .catch((err) => {
        setDiagnosticsError(err instanceof Error ? err.message : '读取 Harbor 诊断信息失败');
      })
      .finally(() => setDiagnosticsLoading(false));
  }, []);

  useEffect(() => {
    if (selectedProject === 'all') {
      setRepositories([]);
      setRepositoryError(null);
      return;
    }

    setRepositoriesLoading(true);
    api.getHarborRepositories(selectedProject)
      .then((data) => {
        setRepositories(data);
        setRepositoryError(null);
      })
      .catch((err) => {
        setRepositoryError(err instanceof Error ? err.message : '读取 Harbor 仓库失败');
        setRepositories([]);
      })
      .finally(() => setRepositoriesLoading(false));
  }, [selectedProject]);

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
    if (!selectedImage) return;
    if (!canManage) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }

    setSubmitting(true);
    setError(null);
    api.deleteImage(selectedImage.id)
      .then(() => {
        deleteImage(selectedImage.id);
        setShowDeleteDialog(false);
        setSelectedImage(null);
      })
      .catch((err) => setError(formatActionError(err, '删除镜像失败')))
      .finally(() => setSubmitting(false));
  };

  const handleRefresh = async () => {
    try {
      setError(null);
      const [nextImages, nextTasks, nextRequests] = await Promise.all([
        api.getImages(),
        api.getImagePushTasks().catch(() => pushTasks),
        api.getImagePushRequests().catch(() => pushRequests),
      ]);
      setImages(nextImages);
      setPushTasks(nextTasks);
      setPushRequests(nextRequests);
    } catch (err) {
      setError(formatActionError(err, '刷新镜像失败'));
    }
  };

  const realtime = useRealtimeChannel(
    'image',
    () => {
      setLastRealtimeEventAt(new Date().toISOString());
      if (realtimeRefreshTimerRef.current !== null) {
        window.clearTimeout(realtimeRefreshTimerRef.current);
      }
      realtimeRefreshTimerRef.current = window.setTimeout(() => {
        void handleRefresh();
      }, 300);
    },
    Boolean(currentUser),
  );

  useEffect(() => {
    return () => {
      if (realtimeRefreshTimerRef.current !== null) {
        window.clearTimeout(realtimeRefreshTimerRef.current);
      }
    };
  }, []);

  const handlePush = async () => {
    if (!canManage) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    if (!pushForm.sourceImage || !pushForm.targetProject || !pushForm.targetName || !pushForm.targetTag) {
      setError('请完整填写镜像推送信息');
      return;
    }

    try {
      setSubmitting(true);
      setError(null);
      const report = await api.runImagePushPrecheck(pushForm);
      setPushPrecheck(report);
      if (!report.passed) {
        const firstFailed = report.checks.find((item) => item.status === 'failed');
        setError(firstFailed?.detail || '推送前校验失败，请先修复');
        return;
      }
      if (isCurrentAdmin) {
        const task = await api.createImagePushTask(pushForm);
        setPushTasks((current) => [task, ...current.filter((item) => item.id !== task.id)].slice(0, 10));
      } else {
        const requestEntry = await api.createImagePushRequest(pushForm);
        setPushRequests((current) => [requestEntry, ...current.filter((item) => item.id !== requestEntry.id)].slice(0, 20));
        if (requestEntry.status === 'executed' && requestEntry.taskId) {
          void pollPushTask(requestEntry.taskId);
        }
      }
      setShowPushDialog(false);
      setPushForm({ sourceImage: '', targetProject: '', targetName: '', targetTag: '', reason: '' });
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(IMAGE_PUSH_DRAFT_KEY);
      }
      setPushPrecheck(null);
      if (isCurrentAdmin) {
        const tasks = await api.getImagePushTasks();
        setPushTasks(tasks);
      } else {
        const requests = await api.getImagePushRequests();
        setPushRequests(requests);
      }
    } catch (err) {
      setError(formatActionError(err, '推送镜像失败', 'image-push'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleApprovePushRequest = async (requestId: string) => {
    if (!isCurrentAdmin) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    try {
      setError(null);
      const result = await api.approveImagePushRequest(requestId, { comment: '审批通过并执行推送' });
      setPushRequests((current) =>
        current.map((item) => (item.id === requestId ? result.request : item))
      );
      setPushTasks((current) => [result.task, ...current.filter((item) => item.id !== result.task.id)].slice(0, 10));
      void pollPushTask(result.task.id);
    } catch (err) {
      setError(formatActionError(err, '审批并执行推送失败', 'image-push'));
    }
  };

  const handleRejectPushRequest = async (requestId: string) => {
    if (!isCurrentAdmin) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    try {
      setError(null);
      const updated = await api.rejectImagePushRequest(requestId, { comment: '审批驳回' });
      setPushRequests((current) =>
        current.map((item) => (item.id === requestId ? updated : item))
      );
    } catch (err) {
      setError(formatActionError(err, '驳回推送审批失败', 'image-push'));
    }
  };

  const handlePushPrecheck = async () => {
    if (!pushForm.sourceImage || !pushForm.targetProject || !pushForm.targetName || !pushForm.targetTag) {
      setError('请先填写完整推送参数再执行校验');
      return;
    }
    try {
      setPrecheckLoading(true);
      setError(null);
      const report = await api.runImagePushPrecheck(pushForm);
      setPushPrecheck(report);
    } catch (err) {
      setError(formatActionError(err, '推送前校验失败', 'image-push'));
    } finally {
      setPrecheckLoading(false);
    }
  };

  const pollPushTask = async (taskId: string) => {
    let attempts = 0;

    const poll = async (): Promise<void> => {
      attempts += 1;
      const task = await api.getImagePushTask(taskId);
      setPushTasks((current) => [task, ...current.filter((item) => item.id !== task.id)].slice(0, 10));

      if (task.status === 'succeeded') {
        const nextImages = await api.getImages();
        setImages(nextImages);
        return;
      }

      if (task.status === 'failed' || attempts >= 20) {
        return;
      }

      window.setTimeout(() => {
        void poll();
      }, 800);
    };

    try {
      await poll();
    } catch (err) {
      setError(formatActionError(err, '读取推送任务状态失败', 'image-push'));
    }
  };

  const getPushTaskBadge = (task: ImagePushTask) => {
    switch (task.status) {
      case 'queued':
        return <Badge className="border-0 bg-white/10 text-[#d5d5d5]">排队中</Badge>;
      case 'running':
        return <Badge className="border-0 bg-blue-500/20 text-blue-300">执行中</Badge>;
      case 'succeeded':
        return <Badge className="border-0 bg-green-500/20 text-green-300">成功</Badge>;
      case 'failed':
        return <Badge className="border-0 bg-red-500/20 text-red-300">失败</Badge>;
      default:
        return <Badge variant="outline">{task.status}</Badge>;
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

  const harborPortalUrl =
    diagnostics?.runtime.portalUrl ||
    `${platformProfile.registry.trustMode === 'http-insecure' ? 'http' : 'https'}://${platformProfile.registry.endpoint}`;

  const openHarborLink = (path = '') => {
    if (typeof window === 'undefined') {
      return;
    }

    window.open(`${harborPortalUrl}${path}`, '_blank', 'noopener,noreferrer');
  };

  const refillPushForm = (payload: {
    sourceImage: string;
    targetProject: string;
    targetName: string;
    targetTag: string;
    reason?: string;
  }) => {
    setPushForm({
      sourceImage: payload.sourceImage,
      targetProject: payload.targetProject,
      targetName: payload.targetName,
      targetTag: payload.targetTag,
      reason: payload.reason || '',
    });
    setPushPrecheck(null);
    setShowPushDialog(true);
  };

  const handleRetryPushTask = async (task: Pick<ImagePushTask, 'id' | 'sourceImage' | 'targetProject' | 'targetName' | 'targetTag'>) => {
    if (!canManage) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    try {
      setSubmitting(true);
      setError(null);
      const nextTask = await api.createImagePushTask({
        sourceImage: task.sourceImage,
        targetProject: task.targetProject,
        targetName: task.targetName,
        targetTag: task.targetTag,
      });
      setPushTasks((current) => [nextTask, ...current.filter((item) => item.id !== nextTask.id)].slice(0, 10));
      void pollPushTask(nextTask.id);
    } catch (err) {
      setError(formatActionError(err, '重试镜像推送失败', 'image-push'));
    } finally {
      setSubmitting(false);
    }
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
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <span
              className={cn(
                'rounded-full border px-2 py-1',
                realtime.connected
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
              )}
            >
              实时同步 {realtime.connected ? '已连接' : '重连中'}
            </span>
            {lastRealtimeEventAt ? (
              <span className="text-[#9ca3af]">
                最近事件 {new Date(lastRealtimeEventAt).toLocaleTimeString('zh-CN')}
              </span>
            ) : null}
          </div>
          {!canManage ? <p className="mt-2 text-xs text-amber-300">{WRITE_PERMISSION_HINT}</p> : null}
        </div>
        <Dialog
          open={showPushDialog}
          onOpenChange={(open) => {
            setShowPushDialog(open);
            if (!open) {
              setPushPrecheck(null);
              setError(null);
            }
          }}
        >
          <DialogTrigger asChild>
            <Button disabled={!canManage} className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white">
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
                <label className="text-sm text-[#d5d5d5] mb-2 block">源镜像</label>
                <Input
                  placeholder="例如: my-local-app:latest"
                  value={pushForm.sourceImage}
                  onChange={(e) => setPushForm((prev) => ({ ...prev, sourceImage: e.target.value }))}
                  className="bg-[#2a2c38] border-[#474951] text-white"
                />
              </div>
              <div>
                <label className="text-sm text-[#d5d5d5] mb-2 block">目标项目</label>
                <Select
                  value={pushForm.targetProject}
                  onValueChange={(value) => setPushForm((prev) => ({ ...prev, targetProject: value }))}
                >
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
                  value={pushForm.targetName}
                  onChange={(e) => setPushForm((prev) => ({ ...prev, targetName: e.target.value }))}
                  className="bg-[#2a2c38] border-[#474951] text-white"
                />
              </div>
              <div>
                <label className="text-sm text-[#d5d5d5] mb-2 block">标签</label>
                <Input
                  placeholder="例如: v1.0.0"
                  value={pushForm.targetTag}
                  onChange={(e) => setPushForm((prev) => ({ ...prev, targetTag: e.target.value }))}
                  className="bg-[#2a2c38] border-[#474951] text-white"
                />
              </div>
              {!isCurrentAdmin ? (
                <div>
                  <label className="text-sm text-[#d5d5d5] mb-2 block">申请原因（可选）</label>
                  <Input
                    placeholder="例如：发布新版本修复线上问题"
                    value={pushForm.reason}
                    onChange={(e) => setPushForm((prev) => ({ ...prev, reason: e.target.value }))}
                    className="bg-[#2a2c38] border-[#474951] text-white"
                  />
                </div>
              ) : null}
              <div className="rounded-xl border border-white/10 bg-[#151621] p-3">
                <div className="flex items-center justify-between">
                  <p className="text-sm text-[#d5d5d5]">推送前校验</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handlePushPrecheck}
                    disabled={precheckLoading || !canManage}
                    className="border-[#474951] text-[#d5d5d5] hover:text-white"
                  >
                    <RefreshCw className={`w-4 h-4 mr-1 ${precheckLoading ? 'animate-spin' : ''}`} />
                    {precheckLoading ? '校验中' : '执行校验'}
                  </Button>
                </div>
                {pushPrecheck ? (
                  <div className="mt-3 space-y-2 text-xs">
                    {pushPrecheck.checks.map((check) => (
                      <div key={check.id} className="rounded-lg bg-[#1f2129] px-2 py-1.5">
                        <p className="text-white">{check.name}</p>
                        <p
                          className={
                            check.status === 'failed'
                              ? 'text-red-300'
                              : check.status === 'warning'
                              ? 'text-yellow-300'
                              : 'text-green-300'
                          }
                        >
                          {check.detail}
                        </p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-[#9aa0b5]">建议先执行校验，再发起推送。</p>
                )}
              </div>
              {Object.values(pushForm).some((value) => value.trim().length > 0) ? (
                <p className="text-xs text-emerald-300">当前推送参数已自动保存为本地草稿，刷新页面后仍可恢复。</p>
              ) : null}
              {error && <p className="text-sm text-red-400">{error}</p>}
            </div>
            <DialogFooter className="mt-6">
              <Button
                variant="outline"
                onClick={() => setShowPushDialog(false)}
                className="border-[#474951] text-[#d5d5d5]"
              >
                取消
              </Button>
              <Button
                onClick={handlePush}
                disabled={submitting || !canManage}
                className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white"
              >
                <Upload className="w-4 h-4 mr-2" />
                {isCurrentAdmin ? '开始推送' : '提交审批'}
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
          onClick={handleRefresh}
          className="border-[#474951] text-[#d5d5d5] hover:text-white"
        >
          <RefreshCw className="w-4 h-4 mr-2" />
          刷新
        </Button>
      </div>

      <Card className="animate-section bg-[#474951]/40 border-[#474951]">
        <CardContent className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-semibold text-white">最近推送任务</h2>
              <p className="mt-1 text-sm text-[#d5d5d5]">跟踪镜像推送执行状态，定位失败原因。</p>
            </div>
            <Button
              variant="outline"
              onClick={async () => {
                try {
                  const tasks = await api.getImagePushTasks();
                  setPushTasks(tasks);
                } catch (err) {
                  setError(formatActionError(err, '读取推送任务失败', 'image-push'));
                }
              }}
              className="border-[#474951] text-[#d5d5d5] hover:text-white"
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              刷新任务
            </Button>
          </div>

          {pushTasks.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/10 bg-[#1f2129]/50 p-4 text-sm text-[#d5d5d5]">
              当前还没有镜像推送任务。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
              {pushTasks.slice(0, 6).map((task) => (
                <div key={task.id} className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-white">{task.targetImage}</p>
                      <p className="mt-1 truncate text-xs text-[#d5d5d5]">源镜像: {task.sourceImage}</p>
                    </div>
                    {getPushTaskBadge(task)}
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
                    <div className="rounded-xl bg-[#262935] p-3">
                      <p className="text-[#d5d5d5]">Provider</p>
                      <p className="mt-2 text-white">{task.provider}</p>
                    </div>
                    <div className="rounded-xl bg-[#262935] p-3">
                      <p className="text-[#d5d5d5]">提交人</p>
                      <p className="mt-2 text-white">{task.createdBy}</p>
                    </div>
                  </div>
                  <div className="mt-3 rounded-xl bg-[#262935] p-3 text-xs text-[#d5d5d5]">
                    <p>最新日志: {task.logs[task.logs.length - 1] || '暂无'}</p>
                    {task.error ? <p className="mt-2 text-red-300">失败原因: {task.error}</p> : null}
                  </div>
                  {task.status === 'failed' ? (
                    <div className="mt-3 flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!canManage || submitting}
                        className="border-[#ff6a3d]/50 text-[#ff6a3d] hover:bg-[#ff6a3d]/10"
                        onClick={() => void handleRetryPushTask(task)}
                      >
                        直接重试
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-[#d5d5d5] hover:text-white"
                        onClick={() =>
                          refillPushForm({
                            sourceImage: task.sourceImage,
                            targetProject: task.targetProject,
                            targetName: task.targetName,
                            targetTag: task.targetTag,
                            reason: `重试失败任务 ${task.id}`,
                          })
                        }
                      >
                        回填参数
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="animate-section bg-[#474951]/40 border-[#474951]">
        <CardContent className="p-5 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-lg font-semibold text-white">镜像推送审批队列</h2>
              <p className="mt-1 text-sm text-[#d5d5d5]">
                {isCurrentAdmin ? '管理员审批后执行推送任务。' : '你提交的镜像推送申请会在管理员审批后执行。'}
              </p>
            </div>
            <Button
              variant="outline"
              onClick={async () => {
                try {
                  const requests = await api.getImagePushRequests();
                  setPushRequests(requests);
                } catch (err) {
                  setError(formatActionError(err, '读取推送审批队列失败', 'image-push'));
                }
              }}
              className="border-[#474951] text-[#d5d5d5] hover:text-white"
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              刷新审批
            </Button>
          </div>
          {pushRequests.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/10 bg-[#1f2129]/50 p-4 text-sm text-[#d5d5d5]">
              当前没有镜像推送审批申请。
            </div>
          ) : (
            <div className="space-y-3">
              {pushRequests.slice(0, 10).map((requestItem) => (
                <div key={requestItem.id} className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium text-white">
                      {requestItem.sourceImage} {' -> '} {requestItem.targetName}:{requestItem.targetTag}
                    </p>
                    <Badge className="border-0 bg-white/10 text-[#d5d5d5]">{requestItem.status}</Badge>
                  </div>
                  <p className="mt-1 text-xs text-[#d5d5d5]">
                    申请人 {requestItem.requestedBy.name} · {new Date(requestItem.requestedAt).toLocaleString('zh-CN')}
                  </p>
                  {requestItem.reviewComment ? (
                    <p className="mt-1 text-xs text-[#d5d5d5]">审批意见：{requestItem.reviewComment}</p>
                  ) : null}
                  {requestItem.error ? (
                    <p className="mt-1 text-xs text-red-300">失败：{requestItem.error}</p>
                  ) : null}
                  {isCurrentAdmin && requestItem.status === 'pending' ? (
                    <div className="mt-3 flex gap-2">
                      <Button size="sm" onClick={() => void handleApprovePushRequest(requestItem.id)}>
                        审批并执行
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-red-500/40 text-red-300 hover:bg-red-500/10"
                        onClick={() => void handleRejectPushRequest(requestItem.id)}
                      >
                        驳回
                      </Button>
                    </div>
                  ) : null}
                  {(requestItem.status === 'failed' || requestItem.status === 'rejected') ? (
                    <div className="mt-3 flex gap-2">
                      {isCurrentAdmin ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!canManage || submitting}
                          className="border-[#ff6a3d]/50 text-[#ff6a3d] hover:bg-[#ff6a3d]/10"
                          onClick={() =>
                            void handleRetryPushTask({
                              id: requestItem.taskId || requestItem.id,
                              sourceImage: requestItem.sourceImage,
                              targetProject: requestItem.targetProject,
                              targetName: requestItem.targetName,
                              targetTag: requestItem.targetTag,
                            })
                          }
                        >
                          直接重试执行
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-[#d5d5d5] hover:text-white"
                        onClick={() =>
                          refillPushForm({
                            sourceImage: requestItem.sourceImage,
                            targetProject: requestItem.targetProject,
                            targetName: requestItem.targetName,
                            targetTag: requestItem.targetTag,
                            reason: '重新提交失败的推送申请',
                          })
                        }
                      >
                        回填并重提
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="animate-section bg-[#474951]/40 border-[#474951]">
        <CardContent className="p-5 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="flex items-center gap-2 text-lg font-semibold text-white">
                <ServerCog className="w-5 h-5 text-[#ff6a3d]" />
                Harbor 联调诊断
              </h2>
              <p className="mt-1 text-sm text-[#d5d5d5]">
                用于核对当前 provider、Harbor Portal 地址以及项目级仓库统计。
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                variant="outline"
                onClick={async () => {
                  try {
                    setDiagnosticsLoading(true);
                    const data = await api.getHarborDiagnostics();
                    setDiagnostics(data);
                    setDiagnosticsError(null);
                  } catch (err) {
                    setDiagnosticsError(err instanceof Error ? err.message : '读取 Harbor 诊断信息失败');
                  } finally {
                    setDiagnosticsLoading(false);
                  }
                }}
                className="border-[#474951] text-[#d5d5d5] hover:text-white"
              >
                <RefreshCw className={`w-4 h-4 mr-2 ${diagnosticsLoading ? 'animate-spin' : ''}`} />
                刷新诊断
              </Button>
              <Button
                variant="outline"
                onClick={() => openHarborLink()}
                className="border-[#474951] text-[#d5d5d5] hover:text-white"
              >
                <ExternalLink className="w-4 h-4 mr-2" />
                打开 Harbor
              </Button>
            </div>
          </div>

          {diagnosticsError ? (
            <div className="rounded-2xl border border-red-500/20 bg-red-500/10 p-4 text-sm text-red-300">
              {diagnosticsError}
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <div className="rounded-2xl bg-[#1f2129]/80 p-4">
              <p className="text-xs text-[#d5d5d5]">Provider</p>
              <p className="mt-2 text-lg font-semibold text-white">
                {diagnostics?.runtime.provider?.toUpperCase() || (diagnosticsLoading ? '加载中' : '未知')}
              </p>
            </div>
            <div className="rounded-2xl bg-[#1f2129]/80 p-4">
              <p className="text-xs text-[#d5d5d5]">项目数</p>
              <p className="mt-2 text-lg font-semibold text-white">{diagnostics?.summary.projectCount ?? '-'}</p>
            </div>
            <div className="rounded-2xl bg-[#1f2129]/80 p-4">
              <p className="text-xs text-[#d5d5d5]">仓库数</p>
              <p className="mt-2 text-lg font-semibold text-white">{diagnostics?.summary.repositoryCount ?? '-'}</p>
            </div>
            <div className="rounded-2xl bg-[#1f2129]/80 p-4">
              <p className="text-xs text-[#d5d5d5]">Tag 总数</p>
              <p className="mt-2 text-lg font-semibold text-white">{diagnostics?.summary.tagCount ?? '-'}</p>
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4 text-sm text-[#d5d5d5]">
            <p>Portal: {harborPortalUrl}</p>
            <p className="mt-2">Endpoint: {diagnostics?.runtime.endpoint || platformProfile.registry.endpoint}</p>
            {diagnostics?.runtime.configured === false && diagnostics.runtime.missingConfig?.length ? (
              <p className="mt-2 text-amber-300">
                缺失配置: {diagnostics.runtime.missingConfig.join(', ')}
              </p>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
            {diagnostics?.projects?.length ? diagnostics.projects.map((project) => (
              <div key={project.projectId} className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="font-medium text-white">{project.projectName}</p>
                    <p className="mt-1 text-xs text-[#d5d5d5]">
                      最近更新: {project.latestUpdateTime ? formatDate(project.latestUpdateTime) : '暂无'}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => openHarborLink(`/harbor/projects/${project.projectName}/repositories`)}
                    className="text-[#d5d5d5] hover:text-white"
                  >
                    <ExternalLink className="w-4 h-4 mr-2" />
                    查看
                  </Button>
                </div>
                <div className="mt-4 grid grid-cols-3 gap-3 text-sm">
                  <div className="rounded-xl bg-[#262935] p-3">
                    <p className="text-[#d5d5d5]">仓库</p>
                    <p className="mt-2 text-white">{project.repositoryCount}</p>
                  </div>
                  <div className="rounded-xl bg-[#262935] p-3">
                    <p className="text-[#d5d5d5]">Tags</p>
                    <p className="mt-2 text-white">{project.tagCount}</p>
                  </div>
                  <div className="rounded-xl bg-[#262935] p-3">
                    <p className="text-[#d5d5d5]">容量</p>
                    <p className="mt-2 text-white">{formatSize(project.totalSize)}</p>
                  </div>
                </div>
              </div>
            )) : (
              <div className="rounded-2xl border border-dashed border-white/10 bg-[#1f2129]/50 p-4 text-sm text-[#d5d5d5] xl:col-span-2">
                {diagnosticsLoading ? '正在读取 Harbor 诊断信息...' : '当前暂无 Harbor 项目诊断数据。'}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <Card className="animate-section bg-[#474951]/40 border-[#474951]">
        <CardContent className="p-5 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="flex items-center gap-2 text-lg font-semibold text-white">
                <Boxes className="w-5 h-5 text-[#ff6a3d]" />
                Harbor 仓库浏览
              </h2>
              <p className="mt-1 text-sm text-[#d5d5d5]">
                选择单个项目后可查看该项目下的仓库、标签数量和最近推送时间。
              </p>
            </div>
            {selectedProject !== 'all' && (
              <Button
                variant="outline"
                onClick={async () => {
                  try {
                    setRepositoriesLoading(true);
                    const data = await api.getHarborRepositories(selectedProject);
                    setRepositories(data);
                    setRepositoryError(null);
                  } catch (err) {
                    setRepositoryError(err instanceof Error ? err.message : '读取 Harbor 仓库失败');
                  } finally {
                    setRepositoriesLoading(false);
                  }
                }}
                className="border-[#474951] text-[#d5d5d5] hover:text-white"
              >
                <RefreshCw className={`w-4 h-4 mr-2 ${repositoriesLoading ? 'animate-spin' : ''}`} />
                刷新仓库
              </Button>
            )}
          </div>

          {selectedProject === 'all' ? (
            <div className="rounded-2xl border border-dashed border-white/10 bg-[#1f2129]/50 p-4 text-sm text-[#d5d5d5]">
              请先在上方筛选中选择一个 Harbor 项目，再查看仓库摘要。
            </div>
          ) : repositoryError ? (
            <div className="rounded-2xl border border-red-500/20 bg-red-500/10 p-4 text-sm text-red-300">
              {repositoryError}
            </div>
          ) : repositories.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/10 bg-[#1f2129]/50 p-4 text-sm text-[#d5d5d5]">
              {repositoriesLoading ? '正在读取 Harbor 仓库...' : '当前项目暂无仓库数据。'}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              {repositories.map((repository) => (
                <div
                  key={repository.id}
                  className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-white">{repository.name}</p>
                      <p className="mt-1 truncate text-xs text-[#d5d5d5]">{repository.fullName}</p>
                    </div>
                    <Badge className="bg-[#ff6a3d]/15 text-[#ffb199] border-0">
                      {repository.tagCount} Tags
                    </Badge>
                  </div>
                  <div className="mt-4 grid grid-cols-3 gap-3 text-sm">
                    <div className="rounded-xl bg-[#262935] p-3">
                      <p className="text-[#d5d5d5]">制品数</p>
                      <p className="mt-2 text-white">{repository.artifactCount}</p>
                    </div>
                    <div className="rounded-xl bg-[#262935] p-3">
                      <p className="text-[#d5d5d5]">总大小</p>
                      <p className="mt-2 text-white">{formatSize(repository.totalSize)}</p>
                    </div>
                    <div className="rounded-xl bg-[#262935] p-3">
                      <p className="text-[#d5d5d5]">最近更新</p>
                      <p className="mt-2 text-white">{formatDate(repository.updateTime)}</p>
                    </div>
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Badge className="bg-white/10 text-[#d5d5d5] border-0">
                      <Layers3 className="w-3 h-3 mr-1" />
                      {repository.tags.slice(0, 3).join(', ')}
                    </Badge>
                    {repository.tags.length > 3 && (
                      <Badge className="bg-white/10 text-[#d5d5d5] border-0">
                        +{repository.tags.length - 3}
                      </Badge>
                    )}
                    {getVulnerabilityBadge(repository.vulnerabilities)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Images Grid */}
      {error && <div className="animate-section text-sm text-red-400">{error}</div>}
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
                    <DropdownMenuItem
                      className="text-white hover:bg-[#474951] cursor-pointer"
                      onClick={() =>
                        openHarborLink(
                          `/harbor/projects/${harborProjects.find((project) => project.id === image.projectId)?.name || image.projectId}/repositories/${image.name}`
                        )
                      }
                    >
                      <ExternalLink className="w-4 h-4 mr-2" />
                      在 Harbor 中查看
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="text-red-400 hover:bg-red-500/10 cursor-pointer"
                      disabled={!canManage}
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
              disabled={submitting || !canManage}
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
