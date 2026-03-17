import { useStore } from '@/hooks/useStore';
import { cn } from '@/lib/utils';
import {
  UserPlus,
  Search,
  Shield,
  ShieldCheck,
  ShieldAlert,
  MoreHorizontal,
  Mail,
  Check,
  Edit2,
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
  const { users, teamProjects, currentUser } = useStore();
  const sectionRef = useRef<HTMLDivElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [showInviteDialog, setShowInviteDialog] = useState(false);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [selectedUser, setSelectedUser] = useState<typeof users[0] | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('developer');
  const [inviteProject, setInviteProject] = useState('');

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

  const handleInvite = () => {
    // Mock invite functionality
    setShowInviteDialog(false);
    setInviteEmail('');
    setInviteRole('developer');
  };

  const handleEdit = () => {
    setShowEditDialog(false);
    setSelectedUser(null);
  };

  const handleDelete = () => {
    setShowDeleteDialog(false);
    setSelectedUser(null);
  };

  const permissions = selectedUser
    ? rolePermissions[selectedUser.role] || defaultPermissions
    : defaultPermissions;

  return (
    <div ref={sectionRef} className="p-6 space-y-6">
      {/* Page Title */}
      <div className="animate-section flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">权限管理</h1>
          <p className="text-[#d5d5d5] mt-1">
            基于 Harbor 团队项目权限，管理用户操作范围
          </p>
        </div>
        <Dialog open={showInviteDialog} onOpenChange={setShowInviteDialog}>
          <DialogTrigger asChild>
            <Button className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white">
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
                    <SelectItem value="admin">管理员</SelectItem>
                    <SelectItem value="developer">开发者</SelectItem>
                    <SelectItem value="viewer">访客</SelectItem>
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
                      <SelectItem key={project.id} value={project.id}>
                        {project.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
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
                disabled={!inviteEmail || !inviteProject}
                className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white"
              >
                <Mail className="w-4 h-4 mr-2" />
                发送邀请
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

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
                          onClick={() => {
                            setSelectedUser(user);
                            setShowEditDialog(true);
                          }}
                        >
                          <Edit2 className="w-4 h-4 mr-2" />
                          编辑权限
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="text-red-400 hover:bg-red-500/10 cursor-pointer"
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
                <Select defaultValue={selectedUser.role}>
                  <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-[#1f2129] border-[#474951]">
                    <SelectItem value="admin">管理员</SelectItem>
                    <SelectItem value="developer">开发者</SelectItem>
                    <SelectItem value="viewer">访客</SelectItem>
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
              className="bg-red-500 hover:bg-red-600 text-white"
            >
              <Trash2 className="w-4 h-4 mr-2" />
              确认移除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
