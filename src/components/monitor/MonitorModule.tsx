import { useStore } from '@/hooks/useStore';
import { cn } from '@/lib/utils';
import {
  Activity,
  Cpu,
  MemoryStick,
  Box,
  RefreshCw,
  AlertTriangle,
  Check,
  TrendingUp,
  TrendingDown,
  Minus,
  Terminal,
  RotateCcw,
  Square,
  Play,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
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
import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';

interface MetricCardProps {
  title: string;
  value: string;
  unit: string;
  icon: React.ElementType;
  trend: number;
  color: string;
}

function MetricCard({ title, value, unit, icon: Icon, trend, color }: MetricCardProps) {
  return (
    <Card className="bg-[#474951]/50 border-[#474951]">
      <CardContent className="p-5">
        <div className="flex items-start justify-between">
          <div>
            <p className="text-[#d5d5d5] text-sm">{title}</p>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-2xl font-bold text-white">{value}</span>
              <span className="text-[#d5d5d5] text-sm">{unit}</span>
            </div>
          </div>
          <div className={cn('w-10 h-10 rounded-lg flex items-center justify-center', color)}>
            <Icon className="w-5 h-5 text-white" />
          </div>
        </div>
        <div className="flex items-center gap-1 mt-3">
          {trend > 0 ? (
            <TrendingUp className="w-4 h-4 text-green-500" />
          ) : trend < 0 ? (
            <TrendingDown className="w-4 h-4 text-red-500" />
          ) : (
            <Minus className="w-4 h-4 text-[#d5d5d5]" />
          )}
          <span
            className={cn(
              'text-sm',
              trend > 0 ? 'text-green-500' : trend < 0 ? 'text-red-500' : 'text-[#d5d5d5]'
            )}
          >
            {trend > 0 ? '+' : ''}
            {trend}%
          </span>
          <span className="text-[#d5d5d5] text-sm">较上小时</span>
        </div>
      </CardContent>
    </Card>
  );
}

interface PodStatus {
  name: string;
  status: 'Running' | 'Pending' | 'Failed' | 'Succeeded' | 'Unknown';
  restarts: number;
  age: string;
  node: string;
  cpu: { current: number; total: number; unit: string };
  memory: { current: number; total: number; unit: string };
}

function PodStatusRow({ pod }: { pod: PodStatus }) {
  const [showLogs, setShowLogs] = useState(false);

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'Running':
        return 'text-green-500';
      case 'Pending':
        return 'text-yellow-500';
      case 'Failed':
        return 'text-red-500';
      default:
        return 'text-[#d5d5d5]';
    }
  };

  return (
    <>
      <div className="flex items-center gap-4 p-4 rounded-lg bg-[#1f2129]/50 hover:bg-[#1f2129] transition-colors">
        <div className={cn('w-2 h-2 rounded-full', getStatusColor(pod.status))} />
        <div className="flex-1 min-w-0">
          <p className="text-white font-medium truncate">{pod.name}</p>
          <p className="text-[#d5d5d5] text-sm">{pod.node}</p>
        </div>
        <div className="flex items-center gap-6">
          <div className="text-right">
            <p className="text-white text-sm">
              {pod.cpu.current}
              {pod.cpu.unit} / {pod.cpu.total}
              {pod.cpu.unit}
            </p>
            <p className="text-[#d5d5d5] text-xs">CPU</p>
          </div>
          <div className="text-right">
            <p className="text-white text-sm">
              {pod.memory.current}
              {pod.memory.unit} / {pod.memory.total}
              {pod.memory.unit}
            </p>
            <p className="text-[#d5d5d5] text-xs">内存</p>
          </div>
          <div className="text-right">
            <p className={cn('text-sm', pod.restarts > 0 ? 'text-yellow-500' : 'text-green-500')}>
              {pod.restarts}
            </p>
            <p className="text-[#d5d5d5] text-xs">重启</p>
          </div>
          <div className="text-right">
            <p className="text-[#d5d5d5] text-sm">{pod.age}</p>
            <p className="text-[#d5d5d5] text-xs">运行时长</p>
          </div>
          <Button
            size="sm"
            variant="ghost"
            className="text-[#ff6a3d] hover:text-[#ff6a3d] hover:bg-[#ff6a3d]/10"
            onClick={() => setShowLogs(!showLogs)}
          >
            <Terminal className="w-4 h-4 mr-1" />
            日志
          </Button>
        </div>
      </div>
      {showLogs && (
        <div className="mt-2 p-4 rounded-lg bg-[#0d0e12] font-mono text-sm text-[#d5d5d5] overflow-x-auto">
          <p>[2024-12-18 10:30:15] INFO: Server started on port 8080</p>
          <p>[2024-12-18 10:30:16] INFO: Connected to database</p>
          <p>[2024-12-18 10:30:17] INFO: Loading model weights...</p>
          <p>[2024-12-18 10:30:20] INFO: Model loaded successfully</p>
          <p>[2024-12-18 10:30:21] INFO: Ready to serve requests</p>
          <p className="text-yellow-500">[2024-12-18 10:35:42] WARN: High memory usage detected: 78%</p>
          <p>[2024-12-18 10:36:00] INFO: Garbage collection completed</p>
        </div>
      )}
    </>
  );
}

export function MonitorModule() {
  const { deployments, appMetrics, restartDeployment, stopDeployment } = useStore();
  const sectionRef = useRef<HTMLDivElement>(null);
  const [selectedDeployment, setSelectedDeployment] = useState(deployments[0]?.id || '');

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

  const currentMetrics = appMetrics.find((m) => m.deploymentId === selectedDeployment);
  const currentDeployment = deployments.find((d) => d.id === selectedDeployment);

  // Generate mock chart data
  const generateChartData = (points: number, baseValue: number, variance: number) => {
    const data = [];
    const now = new Date();
    for (let i = points; i >= 0; i--) {
      const time = new Date(now.getTime() - i * 5 * 60 * 1000);
      data.push({
        time: time.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
        value: baseValue + Math.random() * variance - variance / 2,
      });
    }
    return data;
  };

  const cpuData = generateChartData(24, 45, 20);
  const memoryData = generateChartData(24, 60, 15);
  const networkData = generateChartData(24, 30, 25);

  return (
    <div ref={sectionRef} className="p-6 space-y-6">
      {/* Page Title */}
      <div className="animate-section flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">运维监控</h1>
          <p className="text-[#d5d5d5] mt-1">
            实时监控应用运行状态，包括 CPU、内存使用率和 Pod 状态
          </p>
        </div>
        <Button
          variant="outline"
          className="border-[#474951] text-[#d5d5d5] hover:text-white"
        >
          <RefreshCw className="w-4 h-4 mr-2" />
          刷新数据
        </Button>
      </div>

      {/* Deployment Selector */}
      <div className="animate-section">
        <label className="text-[#d5d5d5] text-sm mb-2 block">选择部署</label>
        <div className="flex flex-wrap gap-2">
          {deployments.map((deployment) => (
            <button
              key={deployment.id}
              onClick={() => setSelectedDeployment(deployment.id)}
              className={cn(
                'px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200',
                selectedDeployment === deployment.id
                  ? 'bg-[#ff6a3d] text-white'
                  : 'bg-[#1f2129] text-[#d5d5d5] hover:bg-[#474951] hover:text-white'
              )}
            >
              {deployment.name}
              <span
                className={cn(
                  'ml-2 text-xs',
                  deployment.status === 'running' ? 'text-green-400' : 'text-yellow-400'
                )}
              >
                ●
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Metrics Cards */}
      <div className="animate-section grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          title="CPU 使用率"
          value={currentMetrics ? Math.round((currentMetrics.cpu.usage / currentMetrics.cpu.limit) * 100).toString() : '0'}
          unit="%"
          icon={Cpu}
          trend={5.2}
          color="bg-blue-500"
        />
        <MetricCard
          title="内存使用"
          value={currentMetrics ? Math.round((currentMetrics.memory.usage / currentMetrics.memory.limit) * 100).toString() : '0'}
          unit="%"
          icon={MemoryStick}
          trend={-2.1}
          color="bg-purple-500"
        />
        <MetricCard
          title="网络入口"
          value={currentMetrics ? currentMetrics.network.ingress.toFixed(1) : '0'}
          unit="MB/s"
          icon={Activity}
          trend={12.5}
          color="bg-green-500"
        />
        <MetricCard
          title="运行 Pod"
          value={currentDeployment ? `${currentDeployment.availableReplicas}/${currentDeployment.replicas}` : '0/0'}
          unit="个"
          icon={Box}
          trend={0}
          color="bg-[#ff6a3d]"
        />
      </div>

      {/* Charts */}
      <Tabs defaultValue="cpu" className="animate-section">
        <TabsList className="bg-[#1f2129] border border-[#474951]">
          <TabsTrigger value="cpu" className="data-[state=active]:bg-[#ff6a3d]">
            <Cpu className="w-4 h-4 mr-2" />
            CPU
          </TabsTrigger>
          <TabsTrigger value="memory" className="data-[state=active]:bg-[#ff6a3d]">
            <MemoryStick className="w-4 h-4 mr-2" />
            内存
          </TabsTrigger>
          <TabsTrigger value="network" className="data-[state=active]:bg-[#ff6a3d]">
            <Activity className="w-4 h-4 mr-2" />
            网络
          </TabsTrigger>
        </TabsList>

        <TabsContent value="cpu">
          <Card className="bg-[#474951]/50 border-[#474951]">
            <CardHeader>
              <CardTitle className="text-white text-lg">CPU 使用趋势</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={cpuData}>
                    <defs>
                      <linearGradient id="cpuGradient2" x1="0" y1="0" x2="0" y2="1">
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
                      dataKey="value"
                      stroke="#3b82f6"
                      fillOpacity={1}
                      fill="url(#cpuGradient2)"
                      name="CPU (%)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="memory">
          <Card className="bg-[#474951]/50 border-[#474951]">
            <CardHeader>
              <CardTitle className="text-white text-lg">内存使用趋势</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={memoryData}>
                    <defs>
                      <linearGradient id="memoryGradient2" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.3} />
                        <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0} />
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
                      dataKey="value"
                      stroke="#8b5cf6"
                      fillOpacity={1}
                      fill="url(#memoryGradient2)"
                      name="内存 (%)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="network">
          <Card className="bg-[#474951]/50 border-[#474951]">
            <CardHeader>
              <CardTitle className="text-white text-lg">网络流量趋势</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={networkData}>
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
                      dataKey="value"
                      stroke="#10b981"
                      strokeWidth={2}
                      dot={{ fill: '#10b981', strokeWidth: 2 }}
                      name="网络 (MB/s)"
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Pod Status */}
      <div className="animate-section">
        <Card className="bg-[#474951]/50 border-[#474951]">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-white text-lg">Pod 状态</CardTitle>
            <div className="flex gap-2">
              {currentDeployment?.status === 'running' && (
                <Button
                  size="sm"
                  variant="outline"
                  className="border-yellow-500 text-yellow-500 hover:bg-yellow-500/10"
                  onClick={() => stopDeployment(currentDeployment.id)}
                >
                  <Square className="w-4 h-4 mr-1" />
                  停止
                </Button>
              )}
              {(currentDeployment?.status === 'stopped' || currentDeployment?.status === 'failed') && (
                <Button
                  size="sm"
                  variant="outline"
                  className="border-green-500 text-green-500 hover:bg-green-500/10"
                  onClick={() => restartDeployment(currentDeployment.id)}
                >
                  <Play className="w-4 h-4 mr-1" />
                  启动
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="border-[#ff6a3d] text-[#ff6a3d] hover:bg-[#ff6a3d]/10"
                onClick={() => currentDeployment && restartDeployment(currentDeployment.id)}
              >
                <RotateCcw className="w-4 h-4 mr-1" />
                重启
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {currentMetrics?.pods.map((pod) => (
                <PodStatusRow key={pod.name} pod={pod} />
              ))}
              {!currentMetrics?.pods.length && (
                <div className="text-center py-8 text-[#d5d5d5]">
                  <Box className="w-12 h-12 mx-auto mb-3 opacity-50" />
                  <p>暂无运行中的 Pod</p>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Alerts */}
      <div className="animate-section">
        <Card className="bg-[#474951]/50 border-[#474951]">
          <CardHeader>
            <CardTitle className="text-white text-lg flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-yellow-500" />
              告警信息
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              <div className="flex items-center gap-3 p-3 rounded-lg bg-yellow-500/10 border border-yellow-500/30">
                <AlertTriangle className="w-5 h-5 text-yellow-500 flex-shrink-0" />
                <div className="flex-1">
                  <p className="text-white font-medium">Pod 重启警告</p>
                  <p className="text-[#d5d5d5] text-sm">
                    ai-model-prod-7d9f4b8c5-m8w2q 在过去 1 小时内重启了 1 次
                  </p>
                </div>
                <span className="text-[#d5d5d5] text-xs">2 小时前</span>
              </div>
              <div className="flex items-center gap-3 p-3 rounded-lg bg-green-500/10 border border-green-500/30">
                <Check className="w-5 h-5 text-green-500 flex-shrink-0" />
                <div className="flex-1">
                  <p className="text-white font-medium">部署成功</p>
                  <p className="text-[#d5d5d5] text-sm">
                    ai-model-prod 已成功更新到 v2.1.0
                  </p>
                </div>
                <span className="text-[#d5d5d5] text-xs">5 小时前</span>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
