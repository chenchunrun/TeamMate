import { create } from 'zustand';
import type {
  User,
  TeamProject,
  DevEnvironment,
  Image,
  Deployment,
  AppMetrics,
  ActivityLog,
  DashboardStats,
  Notification,
  K8sCluster,
  HarborProject,
} from '@/types';
import {
  mockUsers,
  mockTeamProjects,
  mockDevEnvironments,
  mockImages,
  mockDeployments,
  mockAppMetrics,
  mockActivityLogs,
  mockDashboardStats,
  mockNotifications,
  mockK8sCluster,
  mockHarborProjects,
} from '@/data/mockData';

interface AppState {
  // User State
  currentUser: User | null;
  users: User[];
  setCurrentUser: (user: User | null) => void;
  
  // Team Projects
  teamProjects: TeamProject[];
  
  // Dev Environments
  devEnvironments: DevEnvironment[];
  updateDevEnvironment: (env: DevEnvironment) => void;
  
  // Images
  images: Image[];
  deleteImage: (id: string) => void;
  pushImage: (image: Image) => void;
  
  // Deployments
  deployments: Deployment[];
  createDeployment: (deployment: Deployment) => void;
  updateDeployment: (deployment: Deployment) => void;
  deleteDeployment: (id: string) => void;
  restartDeployment: (id: string) => void;
  stopDeployment: (id: string) => void;
  
  // Metrics
  appMetrics: AppMetrics[];
  
  // Activity Logs
  activityLogs: ActivityLog[];
  addActivityLog: (log: ActivityLog) => void;
  
  // Dashboard
  dashboardStats: DashboardStats;
  
  // Notifications
  notifications: Notification[];
  markNotificationAsRead: (id: string) => void;
  clearNotifications: () => void;
  
  // Cluster
  k8sCluster: K8sCluster;
  
  // Harbor
  harborProjects: HarborProject[];
  
  // UI State
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  activeModule: string;
  setActiveModule: (module: string) => void;
}

export const useStore = create<AppState>((set) => ({
  // User State
  currentUser: mockUsers[0],
  users: mockUsers,
  setCurrentUser: (user) => set({ currentUser: user }),
  
  // Team Projects
  teamProjects: mockTeamProjects,
  
  // Dev Environments
  devEnvironments: mockDevEnvironments,
  updateDevEnvironment: (env) =>
    set((state) => ({
      devEnvironments: state.devEnvironments.map((e) =>
        e.id === env.id ? env : e
      ),
    })),
  
  // Images
  images: mockImages,
  deleteImage: (id) =>
    set((state) => ({
      images: state.images.filter((img) => img.id !== id),
      dashboardStats: {
        ...state.dashboardStats,
        totalImages: state.dashboardStats.totalImages - 1,
      },
    })),
  pushImage: (image) =>
    set((state) => ({
      images: [image, ...state.images],
      dashboardStats: {
        ...state.dashboardStats,
        totalImages: state.dashboardStats.totalImages + 1,
      },
    })),
  
  // Deployments
  deployments: mockDeployments,
  createDeployment: (deployment) =>
    set((state) => ({
      deployments: [deployment, ...state.deployments],
      dashboardStats: {
        ...state.dashboardStats,
        totalDeployments: state.dashboardStats.totalDeployments + 1,
      },
    })),
  updateDeployment: (deployment) =>
    set((state) => ({
      deployments: state.deployments.map((d) =>
        d.id === deployment.id ? deployment : d
      ),
    })),
  deleteDeployment: (id) =>
    set((state) => ({
      deployments: state.deployments.filter((d) => d.id !== id),
      dashboardStats: {
        ...state.dashboardStats,
        totalDeployments: state.dashboardStats.totalDeployments - 1,
      },
    })),
  restartDeployment: (id) =>
    set((state) => ({
      deployments: state.deployments.map((d) =>
        d.id === id
          ? { ...d, status: 'running' as const, updatedAt: new Date().toISOString() }
          : d
      ),
    })),
  stopDeployment: (id) =>
    set((state) => ({
      deployments: state.deployments.map((d) =>
        d.id === id
          ? { ...d, status: 'stopped' as const, availableReplicas: 0, updatedAt: new Date().toISOString() }
          : d
      ),
    })),
  
  // Metrics
  appMetrics: mockAppMetrics,
  
  // Activity Logs
  activityLogs: mockActivityLogs,
  addActivityLog: (log) =>
    set((state) => ({
      activityLogs: [log, ...state.activityLogs],
      dashboardStats: {
        ...state.dashboardStats,
        recentActivities: [log, ...state.dashboardStats.recentActivities].slice(0, 5),
      },
    })),
  
  // Dashboard
  dashboardStats: mockDashboardStats,
  
  // Notifications
  notifications: mockNotifications,
  markNotificationAsRead: (id) =>
    set((state) => ({
      notifications: state.notifications.map((n) =>
        n.id === id ? { ...n, read: true } : n
      ),
    })),
  clearNotifications: () => set({ notifications: [] }),
  
  // Cluster
  k8sCluster: mockK8sCluster,
  
  // Harbor
  harborProjects: mockHarborProjects,
  
  // UI State
  sidebarCollapsed: false,
  toggleSidebar: () =>
    set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
  activeModule: 'dashboard',
  setActiveModule: (module) => set({ activeModule: module }),
}));
