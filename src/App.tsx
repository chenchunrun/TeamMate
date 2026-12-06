import { Suspense, lazy, useEffect, useRef } from 'react';
import { useStore } from '@/hooks/useStore';
import { Sidebar } from '@/components/layout/Sidebar';
import { Header } from '@/components/layout/Header';
import { LoginScreen } from '@/components/auth/LoginScreen';
import { usePlatformBootstrap } from '@/hooks/usePlatformBootstrap';
import { useServiceHealth } from '@/hooks/useServiceHealth';
import { cn } from '@/lib/utils';

const Dashboard = lazy(() =>
  import('@/components/dashboard/Dashboard').then((module) => ({ default: module.Dashboard }))
);
const DevEnvironmentModule = lazy(() =>
  import('@/components/environment/DevEnvironment').then((module) => ({
    default: module.DevEnvironmentModule,
  }))
);
const ImageManager = lazy(() =>
  import('@/components/image/ImageManager').then((module) => ({ default: module.ImageManager }))
);
const DeploymentManager = lazy(() =>
  import('@/components/deployment/DeploymentManager').then((module) => ({
    default: module.DeploymentManager,
  }))
);
const MonitorModule = lazy(() =>
  import('@/components/monitor/MonitorModule').then((module) => ({ default: module.MonitorModule }))
);
const PermissionManager = lazy(() =>
  import('@/components/permission/PermissionManager').then((module) => ({
    default: module.PermissionManager,
  }))
);
const PlatformSettings = lazy(() =>
  import('@/components/platform/PlatformSettings').then((module) => ({
    default: module.PlatformSettings,
  }))
);
const DeliveryCenter = lazy(() =>
  import('@/components/delivery/DeliveryCenter').then((module) => ({ default: module.DeliveryCenter }))
);

// Particle Background Component
function ParticleBackground() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mouseRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    if (!canvasRef.current) return;

    const canvas = canvasRef.current;
    const context = canvas.getContext('2d');
    if (!context) return;

    const particles = Array.from({ length: 72 }, () => ({
      x: Math.random(),
      y: Math.random(),
      z: Math.random(),
      vx: (Math.random() - 0.5) * 0.0008,
      vy: (Math.random() - 0.5) * 0.0008,
      radius: Math.random() * 2 + 0.8,
    }));

    const resize = () => {
      const { innerWidth, innerHeight, devicePixelRatio } = window;
      const dpr = Math.min(devicePixelRatio || 1, 2);
      canvas.width = innerWidth * dpr;
      canvas.height = innerHeight * dpr;
      canvas.style.width = `${innerWidth}px`;
      canvas.style.height = `${innerHeight}px`;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const handleMouseMove = (event: MouseEvent) => {
      mouseRef.current.x = event.clientX / window.innerWidth;
      mouseRef.current.y = event.clientY / window.innerHeight;
    };

    resize();
    window.addEventListener('resize', resize);
    window.addEventListener('mousemove', handleMouseMove);

    let animationId = 0;
    const draw = () => {
      animationId = requestAnimationFrame(draw);

      const width = window.innerWidth;
      const height = window.innerHeight;
      context.clearRect(0, 0, width, height);

      particles.forEach((particle) => {
        particle.x += particle.vx + (mouseRef.current.x - 0.5) * 0.00008 * particle.z;
        particle.y += particle.vy + (mouseRef.current.y - 0.5) * 0.00008 * particle.z;

        if (particle.x < 0 || particle.x > 1) particle.vx *= -1;
        if (particle.y < 0 || particle.y > 1) particle.vy *= -1;

        particle.x = Math.max(0, Math.min(1, particle.x));
        particle.y = Math.max(0, Math.min(1, particle.y));
      });

      for (let i = 0; i < particles.length; i++) {
        for (let j = i + 1; j < particles.length; j++) {
          const a = particles[i];
          const b = particles[j];
          const dx = (a.x - b.x) * width;
          const dy = (a.y - b.y) * height;
          const distance = Math.sqrt(dx * dx + dy * dy);

          if (distance < 130) {
            context.strokeStyle = `rgba(255, 106, 61, ${0.11 - distance / 1600})`;
            context.lineWidth = 1;
            context.beginPath();
            context.moveTo(a.x * width, a.y * height);
            context.lineTo(b.x * width, b.y * height);
            context.stroke();
          }
        }
      }

      particles.forEach((particle) => {
        const x = particle.x * width;
        const y = particle.y * height;
        const radius = particle.radius + particle.z * 1.4;

        context.fillStyle = `rgba(255, 106, 61, ${0.32 + particle.z * 0.25})`;
        context.beginPath();
        context.arc(x, y, radius, 0, Math.PI * 2);
        context.fill();
      });
    };

    draw();

    return () => {
      cancelAnimationFrame(animationId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('mousemove', handleMouseMove);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="fixed inset-0 pointer-events-auto"
      style={{ zIndex: 0 }}
    />
  );
}

// Main Content Component
function MainContent() {
  const { activeModule, sidebarCollapsed } = useStore();

  const renderModule = () => {
    switch (activeModule) {
      case 'dashboard':
        return <Dashboard />;
      case 'environment':
        return <DevEnvironmentModule />;
      case 'images':
        return <ImageManager />;
      case 'deployments':
        return <DeploymentManager />;
      case 'delivery':
        return <DeliveryCenter />;
      case 'monitor':
        return <MonitorModule />;
      case 'permissions':
        return <PermissionManager />;
      case 'platform':
        return <PlatformSettings />;
      default:
        return <Dashboard />;
    }
  };

  return (
    <main
      className={cn(
        'relative ml-20 min-h-screen w-[calc(100%-5rem)] overflow-x-hidden transition-all duration-500',
        sidebarCollapsed ? 'md:ml-20 md:w-[calc(100%-5rem)]' : 'md:ml-64 md:w-[calc(100%-16rem)]'
      )}
      style={{
        transitionTimingFunction: 'cubic-bezier(0.16, 1, 0.3, 1)',
      }}
    >
      <div className="pt-16 relative z-10">
        <Suspense
          fallback={
            <div className="p-6">
              <div className="rounded-2xl border border-[#474951] bg-[#1f2129]/80 p-6 text-sm text-[#d5d5d5]">
                正在加载模块...
              </div>
            </div>
          }
        >
          {renderModule()}
        </Suspense>
      </div>
    </main>
  );
}

// App Component
function App() {
  const { isBootstrapping, bootstrapError } = usePlatformBootstrap();
  const { currentUser } = useStore();
  const serviceHealth = useServiceHealth();

  useEffect(() => {
    if (!isBootstrapping && !currentUser) {
      localStorage.removeItem('teamwork:deployment-create-draft');
      localStorage.removeItem('teamwork:deployment-release-draft');
    }
  }, [currentUser, isBootstrapping]);

  return (
    <div className="min-h-screen bg-[#2a2c38] grid-pattern relative overflow-x-hidden">
      {/* Nothing of the signed-in app shows until the session question is
          answered: rendering the shell first is what made it flash before the
          login screen covered it on a signed-out visit. */}
      {isBootstrapping ? (
        <div className="flex min-h-screen items-center justify-center">
          <div className="rounded-2xl border border-[#474951] bg-[#1f2129]/80 px-6 py-4 text-sm text-[#d5d5d5]">
            正在启动平台...
          </div>
        </div>
      ) : currentUser ? (
        <>
          {/* Particle Background */}
          <ParticleBackground />

          {/* Noise Overlay */}
          <div className="noise-overlay" />

          {/* Sidebar */}
          <Sidebar />

          {/* Header */}
          <Header />

          {/* Main Content */}
          <MainContent />
        </>
      ) : (
        <LoginScreen onLoginSuccess={() => window.location.reload()} />
      )}

      {bootstrapError && (
        <div className="fixed bottom-6 left-1/2 z-[60] -translate-x-1/2 rounded-xl border border-red-500/40 bg-[#1f2129]/95 px-4 py-3 text-sm text-red-300 shadow-2xl">
          平台初始化失败：{bootstrapError}
        </div>
      )}

      {serviceHealth.status === 'offline' ? (
        <div className="fixed top-20 left-1/2 z-[65] flex max-w-[min(92vw,760px)] -translate-x-1/2 items-center gap-3 rounded-xl border border-yellow-500/40 bg-[#1f2129]/95 px-4 py-3 text-sm text-yellow-200 shadow-2xl">
          <span>
            平台服务连接中断，正在自动重试。
            {serviceHealth.lastOkAt ? ` 最近一次可用时间：${new Date(serviceHealth.lastOkAt).toLocaleString('zh-CN')}` : ''}
          </span>
          <button
            type="button"
            className="rounded-md border border-[#474951] px-3 py-1 text-xs text-white hover:border-[#ff6a3d] hover:text-[#ffb49e]"
            onClick={() => window.location.reload()}
          >
            立即重试
          </button>
        </div>
      ) : null}
    </div>
  );
}

export default App;
