import { useStore } from '@/hooks/useStore';
import { Sidebar } from '@/components/layout/Sidebar';
import { Header } from '@/components/layout/Header';
import { Dashboard } from '@/components/dashboard/Dashboard';
import { DevEnvironmentModule } from '@/components/environment/DevEnvironment';
import { ImageManager } from '@/components/image/ImageManager';
import { DeploymentManager } from '@/components/deployment/DeploymentManager';
import { MonitorModule } from '@/components/monitor/MonitorModule';
import { PermissionManager } from '@/components/permission/PermissionManager';
import { cn } from '@/lib/utils';
import { useEffect, useRef } from 'react';
import * as THREE from 'three';

// Particle Background Component
function ParticleBackground() {
  const containerRef = useRef<HTMLDivElement>(null);
  const mouseRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    if (!containerRef.current) return;

    const container = containerRef.current;
    const width = container.clientWidth;
    const height = container.clientHeight;

    // Scene setup
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(75, width / height, 0.1, 1000);
    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.appendChild(renderer.domElement);

    // Particles
    const particleCount = 80;
    const positions = new Float32Array(particleCount * 3);
    const velocities: { x: number; y: number; z: number }[] = [];

    for (let i = 0; i < particleCount; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 20;
      positions[i * 3 + 1] = (Math.random() - 0.5) * 20;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 10;
      
      velocities.push({
        x: (Math.random() - 0.5) * 0.01,
        y: (Math.random() - 0.5) * 0.01,
        z: (Math.random() - 0.5) * 0.005,
      });
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const material = new THREE.PointsMaterial({
      color: 0xff6a3d,
      size: 0.05,
      transparent: true,
      opacity: 0.6,
    });

    const particles = new THREE.Points(geometry, material);
    scene.add(particles);

    // Lines between particles
    const lineMaterial = new THREE.LineBasicMaterial({
      color: 0xff6a3d,
      transparent: true,
      opacity: 0.1,
    });

    camera.position.z = 10;

    // Mouse tracking
    const handleMouseMove = (event: MouseEvent) => {
      const rect = container.getBoundingClientRect();
      mouseRef.current.x = ((event.clientX - rect.left) / width) * 2 - 1;
      mouseRef.current.y = -((event.clientY - rect.top) / height) * 2 + 1;
    };

    container.addEventListener('mousemove', handleMouseMove);

    // Animation
    let animationId: number;
    const animate = () => {
      animationId = requestAnimationFrame(animate);

      const positionArray = geometry.attributes.position.array as Float32Array;

      for (let i = 0; i < particleCount; i++) {
        // Update positions
        positionArray[i * 3] += velocities[i].x;
        positionArray[i * 3 + 1] += velocities[i].y;
        positionArray[i * 3 + 2] += velocities[i].z;

        // Boundary check
        if (Math.abs(positionArray[i * 3]) > 10) velocities[i].x *= -1;
        if (Math.abs(positionArray[i * 3 + 1]) > 10) velocities[i].y *= -1;
        if (Math.abs(positionArray[i * 3 + 2]) > 5) velocities[i].z *= -1;

        // Mouse interaction
        const dx = positionArray[i * 3] - mouseRef.current.x * 5;
        const dy = positionArray[i * 3 + 1] - mouseRef.current.y * 5;
        const dist = Math.sqrt(dx * dx + dy * dy);
        
        if (dist < 2) {
          positionArray[i * 3] += dx * 0.01;
          positionArray[i * 3 + 1] += dy * 0.01;
        }
      }

      geometry.attributes.position.needsUpdate = true;

      // Rotate particles slowly
      particles.rotation.y += 0.0005;
      particles.rotation.x += 0.0002;

      renderer.render(scene, camera);
    };

    animate();

    // Resize handler
    const handleResize = () => {
      const newWidth = container.clientWidth;
      const newHeight = container.clientHeight;
      
      camera.aspect = newWidth / newHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(newWidth, newHeight);
    };

    window.addEventListener('resize', handleResize);

    return () => {
      cancelAnimationFrame(animationId);
      container.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('resize', handleResize);
      renderer.dispose();
      geometry.dispose();
      material.dispose();
      lineMaterial.dispose();
      if (container.contains(renderer.domElement)) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div
      ref={containerRef}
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
      case 'monitor':
        return <MonitorModule />;
      case 'permissions':
        return <PermissionManager />;
      default:
        return <Dashboard />;
    }
  };

  return (
    <main
      className={cn(
        'min-h-screen transition-all duration-500 relative',
        sidebarCollapsed ? 'ml-20' : 'ml-64'
      )}
      style={{
        transitionTimingFunction: 'cubic-bezier(0.16, 1, 0.3, 1)',
      }}
    >
      <div className="pt-16 relative z-10">
        {renderModule()}
      </div>
    </main>
  );
}

// App Component
function App() {
  return (
    <div className="min-h-screen bg-[#2a2c38] grid-pattern relative overflow-hidden">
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
    </div>
  );
}

export default App;
