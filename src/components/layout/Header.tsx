import { useStore } from '@/hooks/useStore';
import { cn } from '@/lib/utils';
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
import { useState, useEffect } from 'react';

export function Header() {
  const { currentUser, notifications, sidebarCollapsed, markNotificationAsRead, clearNotifications } = useStore();
  const [searchFocused, setSearchFocused] = useState(false);
  const [currentTime, setCurrentTime] = useState(new Date());

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const unreadCount = notifications.filter((n) => !n.read).length;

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

  return (
    <header
      className={cn(
        'fixed top-0 right-0 h-16 bg-[#2a2c38]/80 backdrop-blur-xl border-b border-[#474951] z-40 transition-all duration-500',
        sidebarCollapsed ? 'left-20' : 'left-64'
      )}
      style={{
        transitionTimingFunction: 'cubic-bezier(0.16, 1, 0.3, 1)',
      }}
    >
      <div className="h-full flex items-center justify-between px-6">
        {/* Search Bar */}
        <div className="relative w-96">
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
        <div className="flex items-center gap-4">
          {/* Time Display */}
          <div className="text-[#d5d5d5] text-sm font-mono">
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
              <div className="max-h-64 overflow-y-auto">
                {notifications.length === 0 ? (
                  <div className="px-3 py-4 text-center text-[#d5d5d5] text-sm">
                    暂无通知
                  </div>
                ) : (
                  notifications.map((notification) => (
                    <DropdownMenuItem
                      key={notification.id}
                      className={cn(
                        'flex items-start gap-3 px-3 py-3 cursor-pointer hover:bg-[#474951]',
                        !notification.read && 'bg-[#474951]/30'
                      )}
                      onClick={() => markNotificationAsRead(notification.id)}
                    >
                      {getNotificationIcon(notification.type)}
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">
                          {notification.title}
                        </p>
                        <p className="text-xs text-[#d5d5d5] line-clamp-2">
                          {notification.message}
                        </p>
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
              <button className="flex items-center gap-3 px-3 py-2 rounded-xl bg-[#1f2129] hover:bg-[#474951] transition-colors duration-200">
                <img
                  src={currentUser?.avatar || 'https://api.dicebear.com/7.x/avataaars/svg?seed=default'}
                  alt={currentUser?.name}
                  className="w-8 h-8 rounded-full bg-[#474951]"
                />
                <div className="text-left">
                  <p className="text-sm font-medium text-white">{currentUser?.name}</p>
                  <p className="text-xs text-[#d5d5d5]">
                    {currentUser?.role === 'admin'
                      ? '管理员'
                      : currentUser?.role === 'developer'
                      ? '开发者'
                      : '访客'}
                  </p>
                </div>
                <ChevronDown className="w-4 h-4 text-[#d5d5d5]" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-48 bg-[#1f2129] border-[#474951] text-white"
            >
              <DropdownMenuItem className="cursor-pointer hover:bg-[#474951]">
                <User className="w-4 h-4 mr-2" />
                个人资料
              </DropdownMenuItem>
              <DropdownMenuItem className="cursor-pointer hover:bg-[#474951]">
                <Settings className="w-4 h-4 mr-2" />
                账号设置
              </DropdownMenuItem>
              <DropdownMenuSeparator className="bg-[#474951]" />
              <DropdownMenuItem className="cursor-pointer hover:bg-[#474951] text-red-400">
                <LogOut className="w-4 h-4 mr-2" />
                退出登录
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  );
}
