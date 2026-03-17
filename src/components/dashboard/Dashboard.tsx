import { useStore } from '@/hooks/useStore';
import { cn } from '@/lib/utils';
import {
  Container,
  Rocket,
  Box,
  Users,
  Activity,
  TrendingUp,
  TrendingDown,
  Clock,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  AreaChart,
  Area,
} from 'recharts';
import { useEffect, useRef } from 'react';
import gsap from 'gsap';

interface StatCardProps {
  title: string;
  value: number | string;
  icon: React.ElementType;
  trend?: { value: number; positive: boolean };
  color: string;
  delay: number;
}

function StatCard({ title, value, icon: Icon, trend, color, delay }: StatCardProps) {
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
        <div className="flex items-start justify-between">
          <div>
            <p className="text-[#d5d5d5] text-sm">{title}</p>
            <h3 className="text-3xl font-bold text-white mt-2">{value}</h3>
            {trend && (
              <div className="flex items-center gap-1 mt-2">
                {trend.positive ? (
                  <TrendingUp className="w-4 h-4 text-green-500" />
                ) : (
                  <TrendingDown className="w-4 h-4 text-red-500" />
                )}
                <span
                  className={cn(
                    'text-sm',
                    trend.positive ? 'text-green-500' : 'text-red-500'
                  )}
                >
                  {trend.positive ? '+' : ''}{trend.value}%
                </span>
                <span className="text-[#d5d5d5] text-sm">较上周</span>
              </div>
            )}
          </div>
          <div
            className={cn(
              'w-12 h-12 rounded-xl flex items-center justify-center',
              color
            )}
          >
            <Icon className="w-6 h-6 text-white" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// Mock chart data
const resourceData = [
  { time: '00:00', cpu: 45, memory: 62 },
  { time: '04:00', cpu: 38, memory: 58 },
  { time: '08:00', cpu: 52, memory: 65 },
  { time: '12:00', cpu: 68, memory: 72 },
  { time: '16:00', cpu: 75, memory: 78 },
  { time: '20:00', cpu: 58, memory: 68 },
  { time: '24:00', cpu: 48, memory: 63 },
];

const deploymentData = [
  { time: '周一', deployments: 12 },
  { time: '周二', deployments: 18 },
  { time: '周三', deployments: 15 },
  { time: '周四', deployments: 22 },
  { time: '周五', deployments: 28 },
  { time: '周六', deployments: 8 },
  { time: '周日', deployments: 5 },
];

export function Dashboard() {
  const { dashboardStats, activityLogs, k8sCluster } = useStore();
  const sectionRef = useRef<HTMLDivElement>(null);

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

  const getActivityIcon = (type: string) => {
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

  const getActivityColor = (action: string) => {
    if (action.includes('推送')) return 'text-blue-400';
    if (action.includes('部署')) return 'text-green-400';
    if (action.includes('删除')) return 'text-red-400';
    if (action.includes('停止')) return 'text-yellow-400';
    return 'text-[#d5d5d5]';
  };

  return (
    <div ref={sectionRef} className="p-6 space-y-6">
      {/* Page Title */}
      <div className="animate-section">
        <h1 className="text-2xl font-bold text-white">仪表盘</h1>
        <p className="text-[#d5d5d5] mt-1">概览平台运行状态与关键指标</p>
      </div>

      {/* System Health */}
      <div className="animate-section">
        <div
          className={cn(
            'flex items-center gap-3 px-4 py-3 rounded-xl border',
            dashboardStats.systemHealth.status === 'healthy'
              ? 'bg-green-500/10 border-green-500/30'
              : dashboardStats.systemHealth.status === 'warning'
              ? 'bg-yellow-500/10 border-yellow-500/30'
              : 'bg-red-500/10 border-red-500/30'
          )}
        >
          <Activity
            className={cn(
              'w-5 h-5',
              dashboardStats.systemHealth.status === 'healthy'
                ? 'text-green-500'
                : dashboardStats.systemHealth.status === 'warning'
                ? 'text-yellow-500'
                : 'text-red-500'
            )}
          />
          <span className="text-white font-medium">
            {dashboardStats.systemHealth.message}
          </span>
          <Badge
            variant="outline"
            className={cn(
              'ml-auto',
              dashboardStats.systemHealth.status === 'healthy'
                ? 'border-green-500 text-green-500'
                : dashboardStats.systemHealth.status === 'warning'
                ? 'border-yellow-500 text-yellow-500'
                : 'border-red-500 text-red-500'
            )}
          >
            {dashboardStats.systemHealth.status === 'healthy'
              ? '健康'
              : dashboardStats.systemHealth.status === 'warning'
              ? '警告'
              : '严重'}
          </Badge>
        </div>
      </div>

      {/* Stats Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title="镜像总数"
          value={dashboardStats.totalImages}
          icon={Container}
          trend={{ value: 12, positive: true }}
          color="bg-blue-500"
          delay={0.1}
        />
        <StatCard
          title="部署应用"
          value={dashboardStats.totalDeployments}
          icon={Rocket}
          trend={{ value: 8, positive: true }}
          color="bg-green-500"
          delay={0.2}
        />
        <StatCard
          title="运行 Pod"
          value={dashboardStats.runningPods}
          icon={Box}
          trend={{ value: 5, positive: true }}
          color="bg-purple-500"
          delay={0.3}
        />
        <StatCard
          title="团队成员"
          value={dashboardStats.totalUsers}
          icon={Users}
          color="bg-[#ff6a3d]"
          delay={0.4}
        />
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Resource Usage Chart */}
        <Card className="animate-section bg-[#474951]/50 border-[#474951]">
          <CardHeader>
            <CardTitle className="text-white text-lg">集群资源使用趋势</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={resourceData}>
                  <defs>
                    <linearGradient id="cpuGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#ff6a3d" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="#ff6a3d" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="memoryGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#474951" />
                  <XAxis dataKey="time" stroke="#d5d5d5" fontSize={12} />
                  <YAxis stroke="#d5d5d5" fontSize={12} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#1f2129',
                      border: '1px solid #474951',
                      borderRadius: '8px',
                    }}
                    labelStyle={{ color: '#fff' }}
                  />
                  <Area
                    type="monotone"
                    dataKey="cpu"
                    stroke="#ff6a3d"
                    fillOpacity={1}
                    fill="url(#cpuGradient)"
                    name="CPU (%)"
                  />
                  <Area
                    type="monotone"
                    dataKey="memory"
                    stroke="#3b82f6"
                    fillOpacity={1}
                    fill="url(#memoryGradient)"
                    name="内存 (%)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        {/* Deployment Activity Chart */}
        <Card className="animate-section bg-[#474951]/50 border-[#474951]">
          <CardHeader>
            <CardTitle className="text-white text-lg">部署活动统计</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={deploymentData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#474951" />
                  <XAxis dataKey="time" stroke="#d5d5d5" fontSize={12} />
                  <YAxis stroke="#d5d5d5" fontSize={12} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#1f2129',
                      border: '1px solid #474951',
                      borderRadius: '8px',
                    }}
                    labelStyle={{ color: '#fff' }}
                  />
                  <Line
                    type="monotone"
                    dataKey="deployments"
                    stroke="#10b981"
                    strokeWidth={2}
                    dot={{ fill: '#10b981', strokeWidth: 2 }}
                    name="部署次数"
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Bottom Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Recent Activities */}
        <Card className="animate-section lg:col-span-2 bg-[#474951]/50 border-[#474951]">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-white text-lg">最近活动</CardTitle>
            <button className="text-[#ff6a3d] text-sm hover:underline">
              查看全部
            </button>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {activityLogs.slice(0, 5).map((log, index) => (
                <div
                  key={log.id}
                  className="flex items-center gap-4 p-3 rounded-xl bg-[#1f2129]/50 hover:bg-[#1f2129] transition-colors duration-200"
                  style={{ animationDelay: `${index * 0.1}s` }}
                >
                  {getActivityIcon(log.type)}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-white font-medium">{log.userName}</span>
                      <span className={cn('text-sm', getActivityColor(log.action))}>
                        {log.action}
                      </span>
                    </div>
                    <p className="text-[#d5d5d5] text-sm truncate">{log.details}</p>
                  </div>
                  <div className="flex items-center gap-1 text-[#d5d5d5] text-xs">
                    <Clock className="w-3 h-3" />
                    {new Date(log.timestamp).toLocaleString('zh-CN', {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* Cluster Info */}
        <Card className="animate-section bg-[#474951]/50 border-[#474951]">
          <CardHeader>
            <CardTitle className="text-white text-lg">集群信息</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-[#d5d5d5]">集群名称</span>
                <span className="text-white font-medium">{k8sCluster.name}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#d5d5d5]">Kubernetes 版本</span>
                <span className="text-white font-medium">{k8sCluster.version}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#d5d5d5]">节点数量</span>
                <span className="text-white font-medium">{k8sCluster.nodes.length}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#d5d5d5]">总 Pod 数</span>
                <span className="text-white font-medium">{k8sCluster.totalPods}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#d5d5d5]">Services</span>
                <span className="text-white font-medium">{k8sCluster.totalServices}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#d5d5d5]">Ingresses</span>
                <span className="text-white font-medium">{k8sCluster.totalIngresses}</span>
              </div>
              
              <div className="pt-4 border-t border-[#474951]">
                <p className="text-[#d5d5d5] text-sm mb-3">节点状态</p>
                <div className="space-y-2">
                  {k8sCluster.nodes.map((node) => (
                    <div
                      key={node.name}
                      className="flex items-center justify-between text-sm"
                    >
                      <span className="text-white">{node.name}</span>
                      <Badge
                        variant="outline"
                        className={cn(
                          'text-xs',
                          node.status === 'Ready'
                            ? 'border-green-500 text-green-500'
                            : 'border-red-500 text-red-500'
                        )}
                      >
                        {node.status}
                      </Badge>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
