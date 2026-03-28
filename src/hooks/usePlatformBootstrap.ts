import { useEffect, useState } from 'react';
import { api, clearStoredAuth } from '@/lib/api';
import { useStore } from '@/hooks/useStore';
import type { User } from '@/types';

function isUser(user: User | undefined): user is User {
  return Boolean(user);
}

function isAuthSessionError(error: unknown) {
  if (!(error instanceof Error)) {
    return false;
  }
  return (
    error.message === 'AUTH_REQUIRED' ||
    error.message.includes('Authentication required') ||
    error.message.includes('Invalid token') ||
    error.message.includes('Refresh token is invalid')
  );
}

function isNetworkBootstrapError(error: unknown) {
  if (!(error instanceof Error)) {
    return false;
  }
  return (
    error.message.includes('无法连接平台服务') ||
    error.message.includes('Failed to fetch') ||
    error.message.includes('NetworkError') ||
    error.message.includes('Load failed')
  );
}

export function usePlatformBootstrap() {
  const {
    setCurrentUser,
    setUsers,
    setTeamProjects,
    setDevEnvironments,
    setPlatformProfile,
    setDashboardStats,
    setNotifications,
    setActivityLogs,
    setImages,
    setDeployments,
    setK8sCluster,
    setHarborProjects,
  } = useStore();
  const [isBootstrapping, setIsBootstrapping] = useState(true);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;

    const bootstrap = async () => {
      try {
        let currentUser: User | null = null;
        let authed = false;
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          try {
            await api.ensureAuth();
            currentUser = await api.getCurrentUser();
            authed = true;
            break;
          } catch (error) {
            if (isAuthSessionError(error)) {
              throw error;
            }
            if (!isNetworkBootstrapError(error) || attempt === 3) {
              throw error;
            }
            await new Promise((resolve) => window.setTimeout(resolve, attempt * 800));
          }
        }
        if (!authed || !currentUser) {
          throw new Error('平台初始化失败');
        }
        if (!mounted) {
          return;
        }
        setCurrentUser(currentUser);

        const [
          usersResult,
          projectsResult,
          environmentsResult,
          platformProfileResult,
          dashboardResult,
          notificationsResult,
          activitiesResult,
          imagesResult,
          deploymentsResult,
          clusterResult,
          harborProjectsResult,
        ] = await Promise.allSettled([
          api.getUsers(),
          api.getProjects(),
          api.getEnvironments(),
          api.getPlatformConfig(),
          api.getDashboard(),
          api.getNotifications(),
          api.getActivities(20),
          api.getImages(),
          api.getDeployments(),
          api.getCluster(),
          api.getHarborProjects(),
        ]);

        if (!mounted) {
          return;
        }

        const errors: string[] = [];
        const collectError = (name: string, result: PromiseSettledResult<unknown>) => {
          if (result.status === 'rejected') {
            const detail = result.reason instanceof Error ? result.reason.message : String(result.reason);
            errors.push(`${name}: ${detail}`);
          }
        };

        collectError('用户数据', usersResult);
        collectError('团队项目', projectsResult);
        collectError('开发环境', environmentsResult);
        collectError('平台配置', platformProfileResult);
        collectError('仪表盘', dashboardResult);
        collectError('通知', notificationsResult);
        collectError('活动日志', activitiesResult);
        collectError('镜像列表', imagesResult);
        collectError('部署列表', deploymentsResult);
        collectError('集群信息', clusterResult);
        collectError('Harbor 项目', harborProjectsResult);

        const users = usersResult.status === 'fulfilled' ? usersResult.value : [];
        if (usersResult.status === 'fulfilled') {
          setUsers(usersResult.value);
        }

        if (projectsResult.status === 'fulfilled') {
          const normalizedProjects = projectsResult.value.map((project) => ({
            ...project,
            members: project.members
              .map((memberId) => users.find((user) => user.id === memberId))
              .filter(isUser),
          }));
          setTeamProjects(normalizedProjects);
        }

        if (environmentsResult.status === 'fulfilled') {
          setDevEnvironments(environmentsResult.value);
        }
        if (platformProfileResult.status === 'fulfilled') {
          setPlatformProfile(platformProfileResult.value);
        }
        if (dashboardResult.status === 'fulfilled') {
          setDashboardStats(dashboardResult.value);
        }
        if (notificationsResult.status === 'fulfilled') {
          setNotifications(notificationsResult.value);
        }
        if (activitiesResult.status === 'fulfilled') {
          setActivityLogs(activitiesResult.value);
        }
        if (imagesResult.status === 'fulfilled') {
          setImages(imagesResult.value);
        }
        if (deploymentsResult.status === 'fulfilled') {
          setDeployments(deploymentsResult.value);
        }
        if (clusterResult.status === 'fulfilled') {
          setK8sCluster(clusterResult.value);
        }
        if (harborProjectsResult.status === 'fulfilled') {
          setHarborProjects(harborProjectsResult.value);
        }

        setBootstrapError(errors.length > 0 ? `部分初始化失败：${errors.join(' | ')}` : null);
      } catch (error) {
        if (!mounted) {
          return;
        }
        if (isAuthSessionError(error)) {
          clearStoredAuth();
          setCurrentUser(null);
          setBootstrapError(null);
          return;
        }
        setBootstrapError(error instanceof Error ? error.message : '数据初始化失败');
      } finally {
        if (mounted) {
          setIsBootstrapping(false);
        }
      }
    };

    bootstrap();

    return () => {
      mounted = false;
    };
  }, [
    setCurrentUser,
    setUsers,
    setTeamProjects,
    setDevEnvironments,
    setPlatformProfile,
    setDashboardStats,
    setNotifications,
    setActivityLogs,
    setImages,
    setDeployments,
    setK8sCluster,
    setHarborProjects,
  ]);

  return { isBootstrapping, bootstrapError };
}
