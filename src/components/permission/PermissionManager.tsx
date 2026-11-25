import { useStore } from '@/hooks/useStore';
import { api } from '@/lib/api';
import { isAdmin, WRITE_PERMISSION_HINT } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import type { HarborAccessReport, InviteUserResult } from '@/types';
import {
  UserPlus,
  UserMinus,
  Search,
  Shield,
  ShieldCheck,
  ShieldAlert,
  MoreHorizontal,
  Mail,
  Check,
  Copy,
  Edit2,
  FolderPlus,
  Trash2,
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

interface PermissionMatrix {
  resource: string;
  actions: {
    create: boolean;
    read: boolean;
    update: boolean;
    delete: boolean;
  };
}

const defaultPermissions: PermissionMatrix[] = [
  { resource: '镜像管理', actions: { create: false, read: true, update: false, delete: false } },
  { resource: '应用部署', actions: { create: false, read: true, update: false, delete: false } },
  { resource: '运维监控', actions: { create: false, read: true, update: false, delete: false } },
  { resource: '用户管理', actions: { create: false, read: false, update: false, delete: false } },
];

const rolePermissions: Record<string, PermissionMatrix[]> = {
  admin: [
    { resource: '镜像管理', actions: { create: true, read: true, update: true, delete: true } },
    { resource: '应用部署', actions: { create: true, read: true, update: true, delete: true } },
    { resource: '运维监控', actions: { create: true, read: true, update: true, delete: true } },
    { resource: '用户管理', actions: { create: true, read: true, update: true, delete: true } },
  ],
  developer: [
    { resource: '镜像管理', actions: { create: true, read: true, update: true, delete: false } },
    { resource: '应用部署', actions: { create: true, read: true, update: true, delete: false } },
    { resource: '运维监控', actions: { create: false, read: true, update: false, delete: false } },
    { resource: '用户管理', actions: { create: false, read: false, update: false, delete: false } },
  ],
  viewer: [
    { resource: '镜像管理', actions: { create: false, read: true, update: false, delete: false } },
    { resource: '应用部署', actions: { create: false, read: true, update: false, delete: false } },
    { resource: '运维监控', actions: { create: false, read: true, update: false, delete: false } },
    { resource: '用户管理', actions: { create: false, read: false, update: false, delete: false } },
  ],
};

export function PermissionManager() {
  const { users, teamProjects, currentUser, setUsers, setTeamProjects } = useStore();
  const sectionRef = useRef<HTMLDivElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [showInviteDialog, setShowInviteDialog] = useState(false);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [selectedUser, setSelectedUser] = useState<typeof users[0] | null>(null);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('developer');
  const [inviteProject, setInviteProject] = useState('');
  const [editingRole, setEditingRole] = useState<'admin' | 'developer' | 'viewer'>('developer');
  const [error, setError] = useState<string | null>(null);
  const [harborAccessReport, setHarborAccessReport] = useState<HarborAccessReport | null>(null);
  const [harborAccessBusy, setHarborAccessBusy] = useState(false);
  const [accessCheckUserId, setAccessCheckUserId] = useState('');
  const [accessCheckProjectId, setAccessCheckProjectId] = useState('');
  const [accessCheckAction, setAccessCheckAction] = useState('deployment:create');
  const [accessCheckResult, setAccessCheckResult] = useState<{
    allowed: boolean;
    reason: string;
    expectedHarborRole?: string;
  } | null>(null);
  const [inviteFeedback, setInviteFeedback] = useState<InviteUserResult | null>(null);
  const [showCreateProjectDialog, setShowCreateProjectDialog] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [projectDescription, setProjectDescription] = useState('');
  const [projectHarborId, setProjectHarborId] = useState('');
  const [projectNamespaces, setProjectNamespaces] = useState('');
  const [showProjectMembersDialog, setShowProjectMembersDialog] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [pendingMemberId, setPendingMemberId] = useState('');
  const canManageUsers = isAdmin(currentUser);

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
    let mounted = true;
    setHarborAccessBusy(true);
    api.getHarborAccessReport()
      .then((report) => {
        if (!mounted) return;
        setHarborAccessReport(report);
      })
      .catch(() => {
        if (!mounted) return;
        setHarborAccessReport(null);
      })
      .finally(() => {
        if (!mounted) return;
        setHarborAccessBusy(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const filteredUsers = users.filter(
    (user) =>
      user.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      user.email.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const getRoleBadge = (role: string) => {
    switch (role) {
      case 'admin':
        return (
          <Badge className="bg-purple-500/20 text-purple-400 border-0">
            <ShieldCheck className="w-3 h-3 mr-1" />
            管理员
          </Badge>
        );
      case 'developer':
        return (
          <Badge className="bg-blue-500/20 text-blue-400 border-0">
            <Shield className="w-3 h-3 mr-1" />
            开发者
          </Badge>
        );
      case 'viewer':
        return (
          <Badge className="bg-gray-500/20 text-gray-400 border-0">
            <ShieldAlert className="w-3 h-3 mr-1" />
            访客
          </Badge>
        );
      default:
        return <Badge variant="outline">{role}</Badge>;
    }
  };

  const reloadPermissionData = async () => {
    const [nextUsers, rawProjects, accessReport] = await Promise.all([
      api.getUsers(),
      api.getProjects(),
      api.getHarborAccessReport(),
    ]);
    const normalizedProjects = rawProjects.map((project) => ({
      ...project,
      members: project.members
        .map((memberId) => nextUsers.find((user) => user.id === memberId))
        .filter((member): member is NonNullable<typeof member> => Boolean(member)),
    }));
    setUsers(nextUsers);
    setTeamProjects(normalizedProjects);
    setHarborAccessReport(accessReport);
  };

  const handleCheckHarborAccess = async () => {
    if (!accessCheckUserId || !accessCheckProjectId || !accessCheckAction) {
      setError('请选择用户、项目和动作后再校验');
      return;
    }

    try {
      setError(null);
      const result = await api.checkHarborAccess({
        userId: accessCheckUserId,
        projectId: accessCheckProjectId,
        action: accessCheckAction,
      });
      setAccessCheckResult({
        allowed: result.allowed,
        reason: result.reason,
        expectedHarborRole: result.expectedHarborRole,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '权限校验失败');
    }
  };

  const handleInvite = async () => {
    if (!canManageUsers) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    try {
      setError(null);
      const result = await api.inviteUser({
        name: inviteName,
        email: inviteEmail,
        role: inviteRole as 'admin' | 'developer' | 'viewer',
        projectId: inviteProject,
      });
      setInviteFeedback(result);
      await reloadPermissionData();
      setShowInviteDialog(false);
      setInviteName('');
      setInviteEmail('');
      setInviteRole('developer');
      setInviteProject('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '邀请成员失败');
    }
  };

  const handleCopyInviteLink = async () => {
    if (!inviteFeedback?.inviteAcceptUrl) {
      setError('当前邀请没有可复制的激活链接');
      return;
    }
    try {
      await navigator.clipboard.writeText(inviteFeedback.inviteAcceptUrl);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '复制邀请链接失败');
    }
  };

  const handleEdit = async () => {
    if (!canManageUsers) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    if (!selectedUser) return;
    try {
      setError(null);
      await api.updateUserRole(selectedUser.id, editingRole);
      await reloadPermissionData();
      setShowEditDialog(false);
      setSelectedUser(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新角色失败');
    }
  };

  const handleDelete = async () => {
    if (!canManageUsers) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    if (!selectedUser) return;
    try {
      setError(null);
      await api.deleteUser(selectedUser.id);
      await reloadPermissionData();
      setShowDeleteDialog(false);
      setSelectedUser(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '移除成员失败');
    }
  };

  const permissions = selectedUser
    ? rolePermissions[editingRole] || defaultPermissions
    : defaultPermissions;
  const selectedProject = teamProjects.find((project) => project.id === selectedProjectId) || null;
  const availableProjectMembers = selectedProject
    ? users.filter((user) => !selectedProject.members.some((member) => member.id === user.id))
    : [];

  const openProjectMembersDialog = (projectId: string) => {
    setSelectedProjectId(projectId);
    setPendingMemberId('');
    setShowProjectMembersDialog(true);
  };

  const handleInviteFromProject = (projectId: string) => {
    setInviteProject(projectId);
    setInviteName('');
    setInviteEmail('');
    setInviteRole('developer');
    setShowProjectMembersDialog(false);
    setShowInviteDialog(true);
  };

  const handleCreateProject = async () => {
    if (!canManageUsers) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    if (!projectName.trim()) {
      setError('请输入项目名称');
      return;
    }
    try {
      setError(null);
      const created = await api.createProject({
        name: projectName.trim(),
        description: projectDescription.trim(),
        harborProjectId: projectHarborId.trim() || undefined,
        namespaces: projectNamespaces.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean),
      });
      await reloadPermissionData();
      setShowCreateProjectDialog(false);
      setProjectName('');
      setProjectDescription('');
      setProjectHarborId('');
      setProjectNamespaces('');
      setInviteProject(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建项目失败');
    }
  };

  const handleDeleteProject = async (projectId: string) => {
    if (!canManageUsers) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    try {
      setError(null);
      await api.deleteProject(projectId);
      await reloadPermissionData();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除项目失败');
    }
  };

  const handleAddMemberToProject = async () => {
    if (!canManageUsers) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    if (!selectedProjectId || !pendingMemberId) {
      setError('请选择待添加成员');
      return;
    }
    try {
      setError(null);
      await api.addProjectMember(selectedProjectId, pendingMemberId);
      await reloadPermissionData();
      setPendingMemberId('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '添加项目成员失败');
    }
  };

  const handleRemoveMemberFromProject = async (projectId: string, userId: string) => {
    if (!canManageUsers) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    try {
      setError(null);
      await api.removeProjectMember(projectId, userId);
      await reloadPermissionData();
    } catch (err) {
      setError(err instanceof Error ? err.message : '移除项目成员失败');
    }
  };

  return (
    <div ref={sectionRef} className="p-6 space-y-6">
      {/* Page Title */}
      <div className="animate-section flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">权限管理</h1>
          <p className="text-[#d5d5d5] mt-1">
            基于 Harbor 团队项目权限，管理用户操作范围
          </p>
          {!canManageUsers ? <p className="mt-2 text-xs text-amber-300">{WRITE_PERMISSION_HINT}</p> : null}
        </div>
        <div className="flex items-center gap-2">
          <Dialog open={showCreateProjectDialog} onOpenChange={setShowCreateProjectDialog}>
            <DialogTrigger asChild>
              <Button disabled={!canManageUsers} variant="outline" className="border-[#474951] text-[#d5d5d5] hover:text-white">
                <FolderPlus className="w-4 h-4 mr-2" />
                新建项目
              </Button>
            </DialogTrigger>
            <DialogContent className="bg-[#1f2129] border-[#474951] text-white">
              <DialogHeader>
                <DialogTitle>新建团队项目</DialogTitle>
                <DialogDescription className="text-[#d5d5d5]">
                  先创建项目，再邀请成员或分配成员。
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 mt-4">
                <div>
                  <Label className="text-[#d5d5d5]">项目名称</Label>
                  <Input
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    placeholder="如：智能客服组"
                    className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                  />
                </div>
                <div>
                  <Label className="text-[#d5d5d5]">项目描述</Label>
                  <Input
                    value={projectDescription}
                    onChange={(e) => setProjectDescription(e.target.value)}
                    placeholder="项目职责说明"
                    className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                  />
                </div>
                <div>
                  <Label className="text-[#d5d5d5]">Harbor 项目标识（可选）</Label>
                  <Input
                    value={projectHarborId}
                    onChange={(e) => setProjectHarborId(e.target.value)}
                    placeholder="如：smart-service（留空则按项目名生成）"
                    className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                  />
                </div>
                <div>
                  <Label className="text-[#d5d5d5]">允许的命名空间（逗号或空格分隔）</Label>
                  <Input
                    value={projectNamespaces}
                    onChange={(e) => setProjectNamespaces(e.target.value)}
                    placeholder="如：production, staging, ai-platform"
                    className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                  />
                  <p className="mt-1 text-xs text-[#9ca3af]">留空表示项目尚未开放部署；管理员可后续配置。</p>
                </div>
              </div>
              <DialogFooter className="mt-6">
                <Button
                  variant="outline"
                  onClick={() => setShowCreateProjectDialog(false)}
                  className="border-[#474951] text-[#d5d5d5]"
                >
                  取消
                </Button>
                <Button
                  onClick={handleCreateProject}
                  disabled={!canManageUsers || !projectName.trim()}
                  className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white"
                >
                  创建项目
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          <Dialog open={showInviteDialog} onOpenChange={setShowInviteDialog}>
            <DialogTrigger asChild>
              <Button disabled={!canManageUsers} className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white">
                <UserPlus className="w-4 h-4 mr-2" />
                邀请成员
              </Button>
            </DialogTrigger>
          <DialogContent className="bg-[#1f2129] border-[#474951] text-white">
            <DialogHeader>
              <DialogTitle>邀请新成员</DialogTitle>
              <DialogDescription className="text-[#d5d5d5]">
                发送邀请邮件，新成员将加入团队项目
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 mt-4">
              <div>
                <Label className="text-[#d5d5d5]">姓名</Label>
                <Input
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  placeholder="同事姓名"
                  className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                />
              </div>
              <div>
                <Label className="text-[#d5d5d5]">邮箱地址</Label>
                <div className="relative mt-1">
                  <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#d5d5d5]" />
                  <Input
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="colleague@company.com"
                    className="pl-10 bg-[#2a2c38] border-[#474951] text-white"
                  />
                </div>
              </div>
              <div>
                <Label className="text-[#d5d5d5]">角色</Label>
                <Select value={inviteRole} onValueChange={setInviteRole}>
                  <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-[#1f2129] border-[#474951]">
                    <SelectItem className="text-[#f1f3f5] data-[highlighted]:bg-[#353746] data-[highlighted]:text-[#f1f3f5]" value="admin">管理员</SelectItem>
                    <SelectItem className="text-[#f1f3f5] data-[highlighted]:bg-[#353746] data-[highlighted]:text-[#f1f3f5]" value="developer">开发者</SelectItem>
                    <SelectItem className="text-[#f1f3f5] data-[highlighted]:bg-[#353746] data-[highlighted]:text-[#f1f3f5]" value="viewer">访客</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-[#d5d5d5]">所属项目</Label>
                <Select value={inviteProject} onValueChange={setInviteProject}>
                  <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white mt-1">
                    <SelectValue placeholder="选择项目" />
                  </SelectTrigger>
                  <SelectContent className="bg-[#1f2129] border-[#474951]">
                    {teamProjects.map((project) => (
                      <SelectItem className="text-[#f1f3f5] data-[highlighted]:bg-[#353746] data-[highlighted]:text-[#f1f3f5]" key={project.id} value={project.id}>
                        {project.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {error && <p className="text-sm text-red-400">{error}</p>}
            </div>
            <DialogFooter className="mt-6">
              <Button
                variant="outline"
                onClick={() => setShowInviteDialog(false)}
                className="border-[#474951] text-[#d5d5d5]"
              >
                取消
              </Button>
              <Button
                onClick={handleInvite}
                disabled={!canManageUsers || !inviteName || !inviteEmail || !inviteProject}
                className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white"
              >
                <Mail className="w-4 h-4 mr-2" />
                发送邀请
              </Button>
            </DialogFooter>
          </DialogContent>
          </Dialog>
        </div>
      </div>

      {error && <div className="animate-section text-sm text-red-400">{error}</div>}
      {inviteFeedback ? (
        <Card className="animate-section border-[#2f4f3f] bg-[#163127]">
          <CardContent className="space-y-3 p-4">
            <p className="text-sm text-[#daf6e7]">
              已邀请 {inviteFeedback.name}（{inviteFeedback.email}）加入项目。
              {inviteFeedback.invitedExistingUser ? '该成员为已存在账号，可直接登录。' : '请发送激活链接完成首次加入。'}
            </p>
            <p className="text-xs text-[#b6dcca]">
              邮件通道：{inviteFeedback.mailMode === 'smtp' ? 'SMTP 已投递' : '本地模拟邮件'}。
              {inviteFeedback.mailPreviewPath ? ` 预览文件：${inviteFeedback.mailPreviewPath}` : ''}
            </p>
            {inviteFeedback.inviteAcceptUrl ? (
              <div className="space-y-2">
                <p className="break-all rounded-md bg-black/20 p-2 font-mono text-xs text-[#daf6e7]">
                  {inviteFeedback.inviteAcceptUrl}
                </p>
                <div className="flex gap-2">
                  <Button onClick={() => void handleCopyInviteLink()} className="bg-[#1f6f4f] text-white hover:bg-[#1f6f4f]/90">
                    <Copy className="mr-2 h-4 w-4" />
                    复制邀请链接
                  </Button>
                  <Button
                    variant="outline"
                    className="border-[#5f7a6e] text-[#daf6e7]"
                    onClick={() => setInviteFeedback(null)}
                  >
                    关闭提示
                  </Button>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {/* Team Projects */}
      <div className="animate-section">
        <h2 className="text-lg font-semibold text-white mb-4">团队项目</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {teamProjects.map((project, index) => (
            <Card
              key={project.id}
              className="bg-[#474951]/50 border-[#474951] hover:border-[#ff6a3d]/50 transition-all duration-300"
              style={{ animationDelay: `${index * 0.1}s` }}
            >
              <CardContent className="p-5">
                <div className="flex items-start justify-between mb-3">
                  <h3 className="text-white font-semibold">{project.name}</h3>
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="border-[#ff6a3d] text-[#ff6a3d]">
                      {project.harborProjectId}
                    </Badge>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!canManageUsers}
                      className="h-7 w-7 p-0 text-red-300 hover:text-red-200"
                      onClick={() => {
                        const confirmed = window.confirm(`确认删除项目“${project.name}”？`);
                        if (confirmed) {
                          void handleDeleteProject(project.id);
                        }
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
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
                <div className="mt-4">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!canManageUsers}
                    onClick={() => openProjectMembersDialog(project.id)}
                    className="border-[#474951] text-[#d5d5d5] hover:text-white"
                  >
                    管理成员
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>

      <div className="animate-section">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-white">Harbor 权限对齐状态</h2>
          <Button
            variant="outline"
            onClick={async () => {
              try {
                setError(null);
                setHarborAccessBusy(true);
                const report = await api.getHarborAccessReport();
                setHarborAccessReport(report);
              } catch (err) {
                setError(err instanceof Error ? err.message : '刷新 Harbor 权限报告失败');
              } finally {
                setHarborAccessBusy(false);
              }
            }}
            className="border-[#474951] text-[#d5d5d5] hover:text-white"
          >
            {harborAccessBusy ? '刷新中...' : '刷新报告'}
          </Button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {(harborAccessReport?.projects || []).map((project) => (
            <Card key={project.projectId} className="bg-[#474951]/50 border-[#474951]">
              <CardContent className="p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-white font-semibold">{project.projectName}</h3>
                    <p className="text-[#d5d5d5] text-xs">Harbor 项目: {project.harborProjectId}</p>
                  </div>
                  <Badge variant="outline" className="border-[#ff6a3d] text-[#ff6a3d]">
                    {project.memberCount} 成员
                  </Badge>
                </div>
                <div className="flex flex-wrap gap-2 text-xs">
                  <Badge className="bg-purple-500/20 text-purple-300 border-0">管理员 {project.roleCounts.admin}</Badge>
                  <Badge className="bg-blue-500/20 text-blue-300 border-0">开发者 {project.roleCounts.developer}</Badge>
                  <Badge className="bg-gray-500/20 text-gray-300 border-0">访客 {project.roleCounts.viewer}</Badge>
                </div>
                <div className="space-y-2">
                  {project.members.slice(0, 4).map((member) => (
                    <div key={member.userId} className="rounded-md bg-[#1f2129] p-2 text-xs flex items-center justify-between">
                      <span className="text-white">{member.name}</span>
                      <span className="text-[#d5d5d5]">
                        平台:{member.platformRole} → Harbor:{member.harborRole}
                      </span>
                    </div>
                  ))}
                  {project.members.length > 4 && (
                    <p className="text-xs text-[#d5d5d5]">还有 {project.members.length - 4} 名成员</p>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
          {!harborAccessReport?.projects?.length && (
            <Card className="bg-[#474951]/50 border-[#474951]">
              <CardContent className="p-5 text-sm text-[#d5d5d5]">
                暂无 Harbor 权限对齐数据
              </CardContent>
            </Card>
          )}
        </div>

        <Card className="mt-4 bg-[#474951]/50 border-[#474951]">
          <CardContent className="p-5 space-y-3">
            <h3 className="text-white font-semibold">权限校验器</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <Select value={accessCheckUserId} onValueChange={setAccessCheckUserId}>
                <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white">
                  <SelectValue placeholder="选择用户" />
                </SelectTrigger>
                <SelectContent className="bg-[#1f2129] border-[#474951]">
                  {users.map((user) => (
                    <SelectItem className="text-[#f1f3f5] data-[highlighted]:bg-[#353746] data-[highlighted]:text-[#f1f3f5]" key={user.id} value={user.id}>
                      {user.name} ({user.role})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select value={accessCheckProjectId} onValueChange={setAccessCheckProjectId}>
                <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white">
                  <SelectValue placeholder="选择项目" />
                </SelectTrigger>
                <SelectContent className="bg-[#1f2129] border-[#474951]">
                  {teamProjects.map((project) => (
                    <SelectItem className="text-[#f1f3f5] data-[highlighted]:bg-[#353746] data-[highlighted]:text-[#f1f3f5]" key={project.id} value={project.id}>
                      {project.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select value={accessCheckAction} onValueChange={setAccessCheckAction}>
                <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="bg-[#1f2129] border-[#474951]">
                  {[
                    'image:create',
                    'image:read',
                    'image:update',
                    'image:delete',
                    'deployment:create',
                    'deployment:read',
                    'deployment:update',
                    'deployment:delete',
                    'monitor:read',
                    'user:manage',
                  ].map((action) => (
                    <SelectItem className="text-[#f1f3f5] data-[highlighted]:bg-[#353746] data-[highlighted]:text-[#f1f3f5]" key={action} value={action}>
                      {action}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-3">
              <Button
                onClick={handleCheckHarborAccess}
                className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white"
              >
                校验准入
              </Button>
              {accessCheckResult && (
                <div className="text-sm">
                  <span className={accessCheckResult.allowed ? 'text-green-400' : 'text-red-400'}>
                    {accessCheckResult.allowed ? '允许' : '拒绝'}
                  </span>
                  <span className="text-[#d5d5d5] ml-2">{accessCheckResult.reason}</span>
                  {accessCheckResult.expectedHarborRole && (
                    <span className="text-[#d5d5d5] ml-2">
                      Harbor 期望角色: {accessCheckResult.expectedHarborRole}
                    </span>
                  )}
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Members List */}
      <div className="animate-section">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-white">成员列表</h2>
          <div className="relative w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#d5d5d5]" />
            <Input
              placeholder="搜索成员..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-10 bg-[#1f2129] border-[#474951] text-white"
            />
          </div>
        </div>

        <div className="space-y-3">
          {filteredUsers.map((user, index) => (
            <Card
              key={user.id}
              className="bg-[#474951]/50 border-[#474951] hover:border-[#ff6a3d]/50 transition-all duration-300"
              style={{ animationDelay: `${index * 0.05}s` }}
            >
              <CardContent className="p-4">
                <div className="flex items-center gap-4">
                  <img
                    src={user.avatar}
                    alt={user.name}
                    className="w-12 h-12 rounded-full bg-[#1f2129]"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-white font-semibold">{user.name}</h3>
                      {user.id === currentUser?.id && (
                        <Badge className="bg-[#ff6a3d]/20 text-[#ff6a3d] border-0 text-xs">
                          我
                        </Badge>
                      )}
                    </div>
                    <p className="text-[#d5d5d5] text-sm">{user.email}</p>
                  </div>
                  <div className="flex items-center gap-4">
                    {getRoleBadge(user.role)}
                    <span className="text-[#d5d5d5] text-sm">
                      加入于 {new Date(user.createdAt).toLocaleDateString('zh-CN')}
                    </span>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-[#d5d5d5] hover:text-white"
                        >
                          <MoreHorizontal className="w-4 h-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent className="bg-[#1f2129] border-[#474951]">
                        <DropdownMenuItem
                          className="text-white hover:bg-[#474951] cursor-pointer"
                          disabled={!canManageUsers}
                          onClick={() => {
                            setSelectedUser(user);
                            setEditingRole(user.role);
                            setShowEditDialog(true);
                          }}
                        >
                          <Edit2 className="w-4 h-4 mr-2" />
                          编辑权限
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="text-red-400 hover:bg-red-500/10 cursor-pointer"
                          disabled={!canManageUsers}
                          onClick={() => {
                            setSelectedUser(user);
                            setShowDeleteDialog(true);
                          }}
                        >
                          <Trash2 className="w-4 h-4 mr-2" />
                          移除成员
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>

      {/* Role Permissions */}
      <div className="animate-section">
        <h2 className="text-lg font-semibold text-white mb-4">角色权限说明</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[
            {
              role: 'admin',
              name: '管理员',
              description: '拥有所有资源的完全控制权限',
              icon: ShieldCheck,
              color: 'purple',
            },
            {
              role: 'developer',
              name: '开发者',
              description: '可以管理镜像和部署，但不能删除',
              icon: Shield,
              color: 'blue',
            },
            {
              role: 'viewer',
              name: '访客',
              description: '只能查看资源，无法进行修改操作',
              icon: ShieldAlert,
              color: 'gray',
            },
          ].map((item) => {
            const Icon = item.icon;
            const perms = rolePermissions[item.role];
            return (
              <Card
                key={item.role}
                className="bg-[#474951]/50 border-[#474951]"
              >
                <CardContent className="p-5">
                  <div className="flex items-center gap-3 mb-4">
                    <div className={cn('w-10 h-10 rounded-lg flex items-center justify-center', `bg-${item.color}-500/20`)}>
                      <Icon className={cn('w-5 h-5', `text-${item.color}-400`)} />
                    </div>
                    <div>
                      <h3 className="text-white font-semibold">{item.name}</h3>
                      <p className="text-[#d5d5d5] text-sm">{item.description}</p>
                    </div>
                  </div>
                  <div className="space-y-2">
                    {perms.map((perm) => (
                      <div
                        key={perm.resource}
                        className="flex items-center justify-between text-sm"
                      >
                        <span className="text-[#d5d5d5]">{perm.resource}</span>
                        <div className="flex gap-1">
                          {perm.actions.create && (
                            <Badge className="bg-green-500/20 text-green-400 border-0 text-xs">
                              创建
                            </Badge>
                          )}
                          {perm.actions.read && (
                            <Badge className="bg-blue-500/20 text-blue-400 border-0 text-xs">
                              查看
                            </Badge>
                          )}
                          {perm.actions.update && (
                            <Badge className="bg-yellow-500/20 text-yellow-400 border-0 text-xs">
                              更新
                            </Badge>
                          )}
                          {perm.actions.delete && (
                            <Badge className="bg-red-500/20 text-red-400 border-0 text-xs">
                              删除
                            </Badge>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </div>

      {/* Edit Dialog */}
      <Dialog open={showEditDialog} onOpenChange={setShowEditDialog}>
        <DialogContent className="bg-[#1f2129] border-[#474951] text-white max-w-2xl">
          <DialogHeader>
            <DialogTitle>编辑成员权限</DialogTitle>
            <DialogDescription className="text-[#d5d5d5]">
              {selectedUser && `修改 ${selectedUser.name} 的权限设置`}
            </DialogDescription>
          </DialogHeader>
          {selectedUser && (
            <div className="space-y-4 mt-4">
              <div className="flex items-center gap-4 p-4 rounded-lg bg-[#2a2c38]">
                <img
                  src={selectedUser.avatar}
                  alt={selectedUser.name}
                  className="w-12 h-12 rounded-full"
                />
                <div>
                  <p className="text-white font-medium">{selectedUser.name}</p>
                  <p className="text-[#d5d5d5] text-sm">{selectedUser.email}</p>
                </div>
              </div>

              <div>
                <Label className="text-[#d5d5d5]">角色</Label>
                <Select value={editingRole} onValueChange={(value) => setEditingRole(value as 'admin' | 'developer' | 'viewer')}>
                  <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-[#1f2129] border-[#474951]">
                    <SelectItem className="text-[#f1f3f5] data-[highlighted]:bg-[#353746] data-[highlighted]:text-[#f1f3f5]" value="admin">管理员</SelectItem>
                    <SelectItem className="text-[#f1f3f5] data-[highlighted]:bg-[#353746] data-[highlighted]:text-[#f1f3f5]" value="developer">开发者</SelectItem>
                    <SelectItem className="text-[#f1f3f5] data-[highlighted]:bg-[#353746] data-[highlighted]:text-[#f1f3f5]" value="viewer">访客</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label className="text-[#d5d5d5] mb-2 block">权限矩阵</Label>
                <div className="space-y-2">
                  {permissions.map((perm) => (
                    <div
                      key={perm.resource}
                      className="flex items-center justify-between p-3 rounded-lg bg-[#2a2c38]"
                    >
                      <span className="text-white">{perm.resource}</span>
                      <div className="flex gap-4">
                        {(['create', 'read', 'update', 'delete'] as const).map((action) => (
                          <label
                            key={action}
                            className="flex items-center gap-2 cursor-pointer"
                          >
                            <Switch
                              checked={perm.actions[action]}
                              className="data-[state=checked]:bg-[#ff6a3d]"
                            />
                            <span className="text-[#d5d5d5] text-sm">
                              {action === 'create' && '创建'}
                              {action === 'read' && '查看'}
                              {action === 'update' && '更新'}
                              {action === 'delete' && '删除'}
                            </span>
                          </label>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
          <DialogFooter className="mt-6">
            <Button
              variant="outline"
              onClick={() => setShowEditDialog(false)}
              className="border-[#474951] text-[#d5d5d5]"
            >
              取消
            </Button>
            <Button
              onClick={handleEdit}
              disabled={!canManageUsers}
              className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white"
            >
              <Check className="w-4 h-4 mr-2" />
              保存修改
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Dialog */}
      <Dialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <DialogContent className="bg-[#1f2129] border-[#474951] text-white">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertCircle className="w-5 h-5 text-red-500" />
              确认移除成员
            </DialogTitle>
            <DialogDescription className="text-[#d5d5d5]">
              此操作将从团队中移除该成员，其所有权限将被撤销。
            </DialogDescription>
          </DialogHeader>
          {selectedUser && (
            <div className="mt-4 p-4 rounded-lg bg-[#2a2c38] flex items-center gap-4">
              <img
                src={selectedUser.avatar}
                alt={selectedUser.name}
                className="w-12 h-12 rounded-full"
              />
              <div>
                <p className="text-white font-medium">{selectedUser.name}</p>
                <p className="text-[#d5d5d5] text-sm">{selectedUser.email}</p>
              </div>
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
              disabled={!canManageUsers}
              className="bg-red-500 hover:bg-red-600 text-white"
            >
              <Trash2 className="w-4 h-4 mr-2" />
              确认移除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={showProjectMembersDialog}
        onOpenChange={(open) => {
          setShowProjectMembersDialog(open);
          if (!open) {
            setSelectedProjectId('');
            setPendingMemberId('');
          }
        }}
      >
        <DialogContent className="bg-[#1f2129] border-[#474951] text-white max-w-2xl">
          <DialogHeader>
            <DialogTitle>管理项目成员</DialogTitle>
            <DialogDescription className="text-[#d5d5d5]">
              {selectedProject ? `项目：${selectedProject.name}` : '请选择项目'}
            </DialogDescription>
          </DialogHeader>
          {selectedProject ? (
            <div className="space-y-4 mt-2">
              <div className="rounded-md border border-[#474951] bg-[#2a2c38]/50 px-3 py-2 text-xs text-[#cfd4dc]">
                这里的“现有成员”来自平台用户库（已注册账号 + 已被邀请过的账号）。若没有目标用户，请先发起邀请。
              </div>
              <div className="flex items-end gap-3">
                <div className="flex-1">
                  <Label className="text-[#d5d5d5]">添加现有成员</Label>
                  <Select value={pendingMemberId} onValueChange={setPendingMemberId}>
                    <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white mt-1">
                      <SelectValue placeholder="选择用户" />
                    </SelectTrigger>
                    <SelectContent className="bg-[#1f2129] border-[#474951]">
                      {availableProjectMembers.map((user) => (
                        <SelectItem className="text-[#f1f3f5] data-[highlighted]:bg-[#353746] data-[highlighted]:text-[#f1f3f5]" key={user.id} value={user.id}>
                          {user.name} ({user.role})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <Button
                  onClick={handleAddMemberToProject}
                  disabled={!canManageUsers || !pendingMemberId}
                  className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white"
                >
                  <UserPlus className="mr-2 h-4 w-4" />
                  添加
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!canManageUsers}
                  onClick={() => handleInviteFromProject(selectedProject.id)}
                  className="border-[#474951] text-[#d5d5d5] hover:text-white"
                >
                  邀请新成员
                </Button>
              </div>

              <div className="space-y-2">
                {selectedProject.members.map((member) => (
                  <div key={member.id} className="rounded-md bg-[#2a2c38] p-3 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <img src={member.avatar} alt={member.name} className="w-8 h-8 rounded-full" />
                      <div>
                        <p className="text-white text-sm">{member.name}</p>
                        <p className="text-[#d5d5d5] text-xs">{member.email}</p>
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!canManageUsers}
                      onClick={() => void handleRemoveMemberFromProject(selectedProject.id, member.id)}
                      className="border-[#7a3e3e] text-red-300 hover:text-red-200"
                    >
                      <UserMinus className="mr-2 h-4 w-4" />
                      移除
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowProjectMembersDialog(false)}
              className="border-[#474951] text-[#d5d5d5]"
            >
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
