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
  PlatformProfile,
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
  mockPlatformProfile,
} from '@/data/mockData';

interface AppState {
  // User State
  currentUser: User | null;
  users: User[];
  setCurrentUser: (user: User | null) => void;
  setUsers: (users: User[]) => void;
  
  // Team Projects
  teamProjects: TeamProject[];
  setTeamProjects: (projects: TeamProject[]) => void;
  
  // Dev Environments
  devEnvironments: DevEnvironment[];
  setDevEnvironments: (environments: DevEnvironment[]) => void;
  updateDevEnvironment: (env: DevEnvironment) => void;
  
  // Images
  images: Image[];
  setImages: (images: Image[]) => void;
  deleteImage: (id: string) => void;
  pushImage: (image: Image) => void;
  
  // Deployments
  deployments: Deployment[];
  setDeployments: (deployments: Deployment[]) => void;
  createDeployment: (deployment: Deployment) => void;
  updateDeployment: (deployment: Deployment) => void;
  deleteDeployment: (id: string) => void;
  restartDeployment: (id: string) => void;
  stopDeployment: (id: string) => void;
  
  // Metrics
  appMetrics: AppMetrics[];
  setAppMetrics: (metrics: AppMetrics[]) => void;
  
  // Activity Logs
  activityLogs: ActivityLog[];
  setActivityLogs: (logs: ActivityLog[]) => void;
  addActivityLog: (log: ActivityLog) => void;
  
  // Dashboard
  dashboardStats: DashboardStats;
  setDashboardStats: (stats: DashboardStats) => void;
  
  // Notifications
  notifications: Notification[];
  setNotifications: (notifications: Notification[]) => void;
  markNotificationAsRead: (id: string) => void;
  clearNotifications: () => void;
  
  // Cluster
  k8sCluster: K8sCluster;
  setK8sCluster: (cluster: K8sCluster) => void;
  
  // Harbor
  harborProjects: HarborProject[];
  setHarborProjects: (projects: HarborProject[]) => void;

  // Platform
  platformProfile: PlatformProfile;
  setPlatformProfile: (profile: PlatformProfile) => void;
  
  // UI State
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  activeModule: string;
  setActiveModule: (module: string) => void;
  focusedDeploymentId: string | null;
  setFocusedDeploymentId: (deploymentId: string | null) => void;
  focusedPlatformRollbackApprovalId: string | null;
  setFocusedPlatformRollbackApprovalId: (approvalId: string | null) => void;
  focusedMonitorSection: 'tickets' | null;
  setFocusedMonitorSection: (section: 'tickets' | null) => void;
  deploymentStatusFilter: 'all' | 'running' | 'pending' | 'stopped' | 'failed' | 'warning';
  setDeploymentStatusFilter: (filter: 'all' | 'running' | 'pending' | 'stopped' | 'failed' | 'warning') => void;
  monitorContext: {
    source: 'platform-ingress-timeout' | 'manual';
    namespace: string;
    appName: string;
    ingressHost?: string;
    createdAt: string;
  } | null;
  setMonitorContext: (context: {
    source: 'platform-ingress-timeout' | 'manual';
    namespace: string;
    appName: string;
    ingressHost?: string;
    createdAt: string;
  } | null) => void;
}

export const useStore = create<AppState>((set) => ({
  // User State — null until the session is proven: a signed-out visit must not
  // begin looking logged-in (it once did, from the mock user below).
  currentUser: null,
  users: mockUsers,
  setCurrentUser: (user) => set({ currentUser: user }),
  setUsers: (users) => set({ users }),
  
  // Team Projects
  teamProjects: mockTeamProjects,
  setTeamProjects: (teamProjects) => set({ teamProjects }),
  
  // Dev Environments
  devEnvironments: mockDevEnvironments,
  setDevEnvironments: (devEnvironments) => set({ devEnvironments }),
  updateDevEnvironment: (env) =>
    set((state) => ({
      devEnvironments: state.devEnvironments.map((e) =>
        e.id === env.id ? env : e
      ),
    })),
  
  // Images
  images: mockImages,
  setImages: (images) => set({ images }),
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
  setDeployments: (deployments) => set({ deployments }),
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
  setAppMetrics: (appMetrics) => set({ appMetrics }),
  
  // Activity Logs
  activityLogs: mockActivityLogs,
  setActivityLogs: (activityLogs) => set({ activityLogs }),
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
  setDashboardStats: (dashboardStats) => set({ dashboardStats }),
  
  // Notifications
  notifications: mockNotifications,
  setNotifications: (notifications) => set({ notifications }),
  markNotificationAsRead: (id) =>
    set((state) => ({
      notifications: state.notifications.map((n) =>
        n.id === id ? { ...n, read: true } : n
      ),
    })),
  clearNotifications: () => set({ notifications: [] }),
  
  // Cluster
  k8sCluster: mockK8sCluster,
  setK8sCluster: (k8sCluster) => set({ k8sCluster }),
  
  // Harbor
  harborProjects: mockHarborProjects,
  setHarborProjects: (harborProjects) => set({ harborProjects }),

  // Platform
  platformProfile: mockPlatformProfile,
  setPlatformProfile: (platformProfile) => set({ platformProfile }),
  
  // UI State
  sidebarCollapsed: false,
  toggleSidebar: () =>
    set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
  activeModule: 'dashboard',
  setActiveModule: (module) => {
    const {
      focusedDeploymentId,
      focusedPlatformRollbackApprovalId,
      focusedMonitorSection,
    } = useStore.getState();
    if (!focusedDeploymentId && !focusedPlatformRollbackApprovalId && !focusedMonitorSection) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
    set({ activeModule: module });
  },
  focusedDeploymentId: null,
  setFocusedDeploymentId: (focusedDeploymentId) => set({ focusedDeploymentId }),
  focusedPlatformRollbackApprovalId: null,
  setFocusedPlatformRollbackApprovalId: (focusedPlatformRollbackApprovalId) => set({ focusedPlatformRollbackApprovalId }),
  focusedMonitorSection: null,
  setFocusedMonitorSection: (focusedMonitorSection) => set({ focusedMonitorSection }),
  deploymentStatusFilter: 'all',
  setDeploymentStatusFilter: (deploymentStatusFilter) => set({ deploymentStatusFilter }),
  monitorContext: null,
  setMonitorContext: (monitorContext) => set({ monitorContext }),
}));
