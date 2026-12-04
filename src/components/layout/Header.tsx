import { useStore } from '@/hooks/useStore';
import { useRealtimeChannel } from '@/hooks/useRealtimeChannel';
import { cn } from '@/lib/utils';
import { api } from '@/lib/api';
import {
  Bell,
  Search,
  User,
  LogOut,
  ChevronDown,
  Settings,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useState, useEffect, useRef } from 'react';

export function Header() {
  const {
    currentUser,
    notifications,
    sidebarCollapsed,
    markNotificationAsRead,
    clearNotifications,
    setNotifications,
    setActiveModule,
    setFocusedDeploymentId,
    setFocusedPlatformRollbackApprovalId,
    setCurrentUser,
    users,
    setUsers,
  } = useStore();
  const [searchFocused, setSearchFocused] = useState(false);
  const [currentTime, setCurrentTime] = useState(new Date());
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileSubmitting, setProfileSubmitting] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileName, setProfileName] = useState('');
  const [profileEmail, setProfileEmail] = useState('');
  const [profileAvatar, setProfileAvatar] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [notificationFilter, setNotificationFilter] = useState<'all' | 'rollback-remind'>('all');
  const refreshNotificationsTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const refreshNotifications = async () => {
    try {
      const latest = await api.getNotifications();
      setNotifications(latest);
    } catch {
      // Keep current notifications on transient realtime refresh failures.
    }
  };

  const scheduleNotificationRefresh = () => {
    if (refreshNotificationsTimerRef.current !== null) {
      window.clearTimeout(refreshNotificationsTimerRef.current);
    }
    refreshNotificationsTimerRef.current = window.setTimeout(() => {
      void refreshNotifications();
    }, 250);
  };

  useRealtimeChannel('notification', () => {
    scheduleNotificationRefresh();
  }, Boolean(currentUser));

  useRealtimeChannel('deployment', () => {
    scheduleNotificationRefresh();
  }, Boolean(currentUser));

  useRealtimeChannel('image', () => {
    scheduleNotificationRefresh();
  }, Boolean(currentUser));

  useEffect(() => {
    return () => {
      if (refreshNotificationsTimerRef.current !== null) {
        window.clearTimeout(refreshNotificationsTimerRef.current);
      }
    };
  }, [refreshNotificationsTimerRef]);

  const unreadCount = notifications.filter((n) => !n.read).length;
  const filteredNotifications = notifications.filter((notification) =>
    notificationFilter === 'all'
      ? true
      : notification.id.startsWith('platform-rollback-remind-') || notification.id.startsWith('platform-rollback-approval-sla-')
  );

  const getNotificationIcon = (type: string) => {
    switch (type) {
      case 'success':
        return <div className="w-2 h-2 rounded-full bg-green-500" />;
      case 'warning':
        return <div className="w-2 h-2 rounded-full bg-yellow-500" />;
      case 'error':
        return <div className="w-2 h-2 rounded-full bg-red-500" />;
      default:
        return <div className="w-2 h-2 rounded-full bg-blue-500" />;
    }
  };

  const handleNotificationClick = (notification: typeof notifications[number]) => {
    markNotificationAsRead(notification.id);

    if (notification.targetModule) {
      setActiveModule(notification.targetModule);
    }

    if (notification.targetModule === 'deployments' && notification.targetResourceId) {
      setFocusedDeploymentId(notification.targetResourceId);
    }
    if (notification.targetModule === 'platform' && notification.targetResourceId) {
      setFocusedPlatformRollbackApprovalId(notification.targetResourceId);
    }
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } finally {
      setCurrentUser(null);
      setActiveModule('dashboard');
      setFocusedDeploymentId(null);
      setFocusedPlatformRollbackApprovalId(null);
      window.location.reload();
    }
  };

  const handleOpenProfile = () => {
    setProfileName(currentUser?.name || '');
    setProfileEmail(currentUser?.email || '');
    setProfileAvatar(currentUser?.avatar || '');
    setCurrentPassword('');
    setNewPassword('');
    setProfileError(null);
    setProfileOpen(true);
  };

  const handleSaveProfile = async () => {
    if (!currentUser) {
      return;
    }
    try {
      setProfileSubmitting(true);
      const updated = await api.updateCurrentUserProfile({
        name: profileName.trim() || undefined,
        email: profileEmail.trim() || undefined,
        avatar: profileAvatar.trim() || undefined,
        currentPassword: currentPassword || undefined,
        newPassword: newPassword || undefined,
      });
      setCurrentUser(updated);
      setUsers(users.map((user) => (user.id === updated.id ? updated : user)));
      setProfileOpen(false);
      setProfileError(null);
    } catch (error) {
      setProfileError(error instanceof Error ? error.message : '更新个人信息失败');
    } finally {
      setProfileSubmitting(false);
    }
  };

  return (
    <>
      <header
        className={cn(
          'fixed top-0 right-0 left-20 h-16 bg-[#2a2c38]/80 backdrop-blur-xl border-b border-[#474951] z-40 transition-all duration-500',
          sidebarCollapsed ? 'md:left-20' : 'md:left-64'
        )}
        style={{
          transitionTimingFunction: 'cubic-bezier(0.16, 1, 0.3, 1)',
        }}
      >
        <div className="h-full flex items-center justify-end sm:justify-between px-3 sm:px-6">
        {/* Search Bar */}
        <div className="relative hidden sm:block sm:w-72 lg:w-96">
          <Search
            className={cn(
              'absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 transition-colors duration-300',
              searchFocused ? 'text-[#ff6a3d]' : 'text-[#d5d5d5]'
            )}
          />
          <Input
            placeholder="搜索镜像、部署、用户..."
            className={cn(
              'pl-10 bg-[#1f2129] border-[#474951] text-white placeholder:text-[#d5d5d5]/50 transition-all duration-300',
              searchFocused && 'border-[#ff6a3d] ring-1 ring-[#ff6a3d]/30'
            )}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
          />
        </div>

        {/* Right Section */}
        <div className="flex items-center gap-2 sm:gap-4">
          {/* Time Display */}
          <div className="hidden lg:block text-[#d5d5d5] text-sm font-mono">
            {currentTime.toLocaleString('zh-CN', {
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            })}
          </div>

          {/* Notifications */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="relative w-10 h-10 rounded-xl bg-[#1f2129] flex items-center justify-center hover:bg-[#474951] transition-colors duration-200 group">
                <Bell className="w-5 h-5 text-[#d5d5d5] group-hover:text-white transition-colors" />
                {unreadCount > 0 && (
                  <Badge className="absolute -top-1 -right-1 w-5 h-5 p-0 flex items-center justify-center bg-[#ff6a3d] text-white text-xs animate-pulse">
                    {unreadCount}
                  </Badge>
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-80 bg-[#1f2129] border-[#474951] text-white"
            >
              <div className="flex items-center justify-between px-3 py-2 border-b border-[#474951]">
                <span className="font-semibold">通知</span>
                {unreadCount > 0 && (
                  <button
                    onClick={clearNotifications}
                    className="text-xs text-[#ff6a3d] hover:underline"
                  >
                    全部已读
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2 px-3 py-2 border-b border-[#474951]">
                <button
                  onClick={() => setNotificationFilter('all')}
                  className={cn(
                    'rounded border px-2 py-0.5 text-xs',
                    notificationFilter === 'all'
                      ? 'border-[#ff6a3d]/40 bg-[#ff6a3d]/10 text-[#ffb49e]'
                      : 'border-[#474951] text-[#d5d5d5]'
                  )}
                >
                  全部
                </button>
                <button
                  onClick={() => setNotificationFilter('rollback-remind')}
                  className={cn(
                    'rounded border px-2 py-0.5 text-xs',
                    notificationFilter === 'rollback-remind'
                      ? 'border-[#ff6a3d]/40 bg-[#ff6a3d]/10 text-[#ffb49e]'
                      : 'border-[#474951] text-[#d5d5d5]'
                  )}
                >
                  回滚审批催办
                </button>
              </div>
              <div className="max-h-64 overflow-y-auto">
                {filteredNotifications.length === 0 ? (
                  <div className="px-3 py-4 text-center text-[#d5d5d5] text-sm">
                    {notificationFilter === 'all' ? '暂无通知' : '暂无回滚审批催办通知'}
                  </div>
                ) : (
                  filteredNotifications.map((notification) => (
                    <DropdownMenuItem
                      key={notification.id}
                      className={cn(
                        'flex items-start gap-3 px-3 py-3 cursor-pointer hover:bg-[#474951]',
                        !notification.read && 'bg-[#474951]/30'
                      )}
                      onClick={() => handleNotificationClick(notification)}
                    >
                      {getNotificationIcon(notification.type)}
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">
                          {notification.title}
                        </p>
                        <p className="text-xs text-[#d5d5d5] line-clamp-2">
                          {notification.message}
                        </p>
                        {notification.hint ? (
                          <p className="mt-1 text-xs text-[#ffb093] line-clamp-2">
                            处置提示: {notification.hint}
                          </p>
                        ) : null}
                        <p className="text-xs text-[#d5d5d5]/60 mt-1">
                          {new Date(notification.timestamp).toLocaleString('zh-CN')}
                        </p>
                      </div>
                      {!notification.read && (
                        <div className="w-2 h-2 rounded-full bg-[#ff6a3d] flex-shrink-0" />
                      )}
                    </DropdownMenuItem>
                  ))
                )}
              </div>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* User Menu */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="flex items-center gap-2 px-2 py-2 sm:gap-3 sm:px-3 rounded-xl bg-[#1f2129] hover:bg-[#474951] transition-colors duration-200">
                <img
                  src={currentUser?.avatar || 'https://api.dicebear.com/7.x/avataaars/svg?seed=default'}
                  alt={currentUser?.name}
                  className="w-8 h-8 rounded-full bg-[#474951]"
                />
                <div className="hidden text-left sm:block">
                  <p className="text-sm font-medium text-white">{currentUser?.name}</p>
                  <p className="text-xs text-[#d5d5d5]">
                    {currentUser?.role === 'admin'
                      ? '管理员'
                      : currentUser?.role === 'developer'
                      ? '开发者'
                      : '访客'}
                  </p>
                </div>
                <ChevronDown className="hidden h-4 w-4 text-[#d5d5d5] sm:block" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-48 bg-[#1f2129] border-[#474951] text-white"
            >
              <DropdownMenuItem className="cursor-pointer hover:bg-[#474951]" onClick={handleOpenProfile}>
                <User className="w-4 h-4 mr-2" />
                个人资料
              </DropdownMenuItem>
              <DropdownMenuItem className="cursor-pointer hover:bg-[#474951]" onClick={handleOpenProfile}>
                <Settings className="w-4 h-4 mr-2" />
                账号设置
              </DropdownMenuItem>
              <DropdownMenuSeparator className="bg-[#474951]" />
              <DropdownMenuItem
                className="cursor-pointer hover:bg-[#474951] text-red-400"
                onClick={() => void handleLogout()}
              >
                <LogOut className="w-4 h-4 mr-2" />
                退出登录
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        </div>
      </header>
      <Dialog open={profileOpen} onOpenChange={setProfileOpen}>
        <DialogContent className="sm:max-w-lg bg-[#1f2129] border-[#474951] text-white">
          <DialogHeader>
            <DialogTitle>个人资料</DialogTitle>
            <DialogDescription className="text-[#d5d5d5]">
              维护管理员账号信息，必要时可修改登录密码。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-xs text-[#d5d5d5]">姓名</label>
              <Input value={profileName} onChange={(event) => setProfileName(event.target.value)} />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-[#d5d5d5]">邮箱</label>
              <Input type="email" value={profileEmail} onChange={(event) => setProfileEmail(event.target.value)} />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-[#d5d5d5]">头像地址</label>
              <Input value={profileAvatar} onChange={(event) => setProfileAvatar(event.target.value)} />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs text-[#d5d5d5]">当前密码（可选）</label>
                <Input
                  type="password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  placeholder="不改密码可留空"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-[#d5d5d5]">新密码（可选）</label>
                <Input
                  type="password"
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  placeholder="至少 6 位"
                />
              </div>
            </div>
            {profileError ? <p className="text-xs text-red-400">{profileError}</p> : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setProfileOpen(false)} className="border-[#474951] text-[#d5d5d5]">
              取消
            </Button>
            <Button onClick={() => void handleSaveProfile()} disabled={profileSubmitting}>
              {profileSubmitting ? '保存中...' : '保存'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
