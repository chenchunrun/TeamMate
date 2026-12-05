import { useStore } from '@/hooks/useStore';
import { cn } from '@/lib/utils';
import {
  LayoutDashboard,
  Laptop,
  Container,
  Rocket,
  Activity,
  Users,
  Settings,
  ServerCog,
  ChevronLeft,
  ChevronRight,
  Brain,
  PackageCheck,
} from 'lucide-react';

interface NavItem {
  id: string;
  label: string;
  icon: React.ElementType;
  badge?: number;
}

const navItems: NavItem[] = [
  { id: 'dashboard', label: '仪表盘', icon: LayoutDashboard },
  { id: 'environment', label: '开发环境', icon: Laptop },
  { id: 'images', label: '镜像管理', icon: Container },
  { id: 'deployments', label: '应用部署', icon: Rocket },
  { id: 'delivery', label: '交付中心', icon: PackageCheck },
  { id: 'monitor', label: '运维监控', icon: Activity },
  { id: 'permissions', label: '权限管理', icon: Users },
  { id: 'platform', label: '平台配置', icon: ServerCog },
];

export function Sidebar() {
  const { sidebarCollapsed, toggleSidebar, activeModule, setActiveModule } = useStore();

  return (
    <aside
      className={cn(
        'fixed left-0 top-0 h-screen w-20 bg-[#1f2129] border-r border-[#474951] transition-all duration-500 z-50',
        sidebarCollapsed ? 'md:w-20' : 'md:w-64'
      )}
      style={{
        transitionTimingFunction: 'cubic-bezier(0.16, 1, 0.3, 1)',
      }}
    >
      {/* Logo Area */}
      <div className="h-16 flex items-center justify-between px-4 border-b border-[#474951]">
        <div className="flex items-center gap-3 overflow-hidden">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#ff6a3d] to-[#ff8f6b] flex items-center justify-center flex-shrink-0">
            <Brain className="w-6 h-6 text-white" />
          </div>
          {!sidebarCollapsed && (
            <span className="hidden md:inline font-semibold text-white whitespace-nowrap transition-opacity duration-300">
              AI TeamWork
            </span>
          )}
        </div>
        <button
          onClick={toggleSidebar}
          aria-label={sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}
          className="hidden md:flex w-6 h-6 rounded-full bg-[#474951] items-center justify-center hover:bg-[#ff6a3d] transition-colors duration-200"
        >
          {sidebarCollapsed ? (
            <ChevronRight className="w-4 h-4 text-white" />
          ) : (
            <ChevronLeft className="w-4 h-4 text-white" />
          )}
        </button>
      </div>

      {/* Navigation */}
      <nav className="p-3 space-y-1">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeModule === item.id;
          
          return (
            <button
              key={item.id}
              onClick={() => setActiveModule(item.id)}
              aria-label={item.label}
              className={cn(
                'w-full flex items-center gap-3 px-3 py-3 rounded-xl transition-all duration-300 group relative overflow-hidden',
                isActive
                  ? 'bg-[#ff6a3d] text-white'
                  : 'text-[#d5d5d5] hover:bg-[#474951] hover:text-white'
              )}
              style={{
                transitionTimingFunction: 'cubic-bezier(0.16, 1, 0.3, 1)',
              }}
            >
              {/* Hover glow effect */}
              {!isActive && (
                <div className="absolute inset-0 bg-gradient-to-r from-[#ff6a3d]/0 via-[#ff6a3d]/10 to-[#ff6a3d]/0 opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
              )}
              
              <Icon className={cn(
                'w-5 h-5 flex-shrink-0 transition-transform duration-300',
                !sidebarCollapsed && 'group-hover:scale-110'
              )} />
              
              {!sidebarCollapsed && (
                <span className="hidden md:inline font-medium whitespace-nowrap transition-all duration-300">
                  {item.label}
                </span>
              )}
              
              {/* Active indicator */}
              {isActive && !sidebarCollapsed && (
                <div className="absolute right-2 hidden md:block w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
              )}
              
              {/* Tooltip for collapsed state */}
              {sidebarCollapsed && (
                <div className="absolute left-full ml-2 px-3 py-1.5 bg-[#474951] text-white text-sm rounded-lg opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200 whitespace-nowrap z-50">
                  {item.label}
                  <div className="absolute left-0 top-1/2 -translate-x-1 -translate-y-1/2 w-2 h-2 bg-[#474951] rotate-45" />
                </div>
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom Section */}
      <div className="absolute bottom-0 left-0 right-0 p-3 border-t border-[#474951]">
        <button
          onClick={() => setActiveModule('platform')}
          aria-label="系统设置"
          className={cn(
            'w-full flex items-center gap-3 px-3 py-3 rounded-xl transition-all duration-300 group',
            activeModule === 'platform'
              ? 'bg-[#ff6a3d] text-white'
              : 'text-[#d5d5d5] hover:bg-[#474951] hover:text-white'
          )}
        >
          <Settings className="w-5 h-5 flex-shrink-0 group-hover:rotate-90 transition-transform duration-500" />
          {!sidebarCollapsed && (
            <span className="hidden md:inline font-medium whitespace-nowrap">系统设置</span>
          )}
        </button>
      </div>
    </aside>
  );
}
