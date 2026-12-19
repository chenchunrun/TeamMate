import type {
  ApiResponse,
  ActivityLog,
  AppMetrics,
  AuditDigestGovernanceAlert,
  AuditDigestVerificationPage,
  DashboardStats,
  DeploymentAnomalyReport,
  DevEnvironmentBindingResult,
  DevEnvironmentHeartbeatDiagnosticReport,
  DevEnvironmentHeartbeatGuide,
  DevEnvironmentBindingPackage,
  DevEnvironment,
  DeploymentAuditExportTask,
  DeploymentAuditExportTaskPage,
  DeploymentChangeLogPage,
  DeploymentReleaseObservationReport,
  DeploymentReleasePrecheckReport,
  DeploymentReleaseRequest,
  DeploymentReleaseRequestPage,
  DeploymentRollbackCandidate,
  DeploymentManifestImportResult,
  DeploymentManifestValidationResult,
  DeploymentHealthCheckReport,
  Deployment,
  AccessEnvironment,
  AccessRole,
  ApplicationEnvironmentDetail,
  CreateDeliveryPayload,
  DeliveryDetail,
  DeliveryRun,
  DeliveryWorkspace,
  EnvironmentAccess,
  EnvironmentVersionView,
  PublicExposureView,
  ShareLink,
  DeploymentEnvSecretRef,
  HarborAccessCheckResult,
  HarborAccessReport,
  HarborProject,
  HarborDiagnostics,
  HarborRepository,
  ImagePushPrecheckReport,
  Image,
  ImagePushApprovalRequest,
  ImagePushTask,
  InviteUserResult,
  K8sCluster,
  K8sDiagnostics,
  K8sEventSummary,
  K8sIngressSummary,
  K8sNamespace,
  K8sPodLog,
  K8sPodSummary,
  K8sServiceSummary,
  Notification,
  OpsAuditPage,
  PlatformProfile,
  PlatformNetworkAuditReport,
  PlatformNetworkClosureReport,
  PlatformConfigUpdateResult,
  PlatformConfigHistoryItem,
  PlatformConfigRollbackPrecheckReport,
  PlatformConfigRollbackResult,
  PlatformRollbackApprovalRequest,
  PlatformPreflightComparisonReport,
  PlatformPreflightHistoryItem,
  PlatformPreflightReport,
  PlatformPreflightRemediationTicket,
  PlatformPreflightTicketSlaReport,
  PlatformRollbackApprovalSlaReport,
  PlatformRuntime,
  RequestMetricsSnapshot,
  ReleaseRollbackAlert,
  ProviderSelfCheckReport,
  TeamProject,
  MigrationRun,
  User,
} from '@/types';

const API_BASE = import.meta.env.VITE_API_BASE_URL || '/api';
const AUTH_RETRY_EXCLUDED_PATHS = new Set(['/auth/login', '/auth/register', '/auth/refresh']);

interface AuthPayload {
  user: User;
  token: string;
}

type RequestOptions = Omit<RequestInit, 'headers'> & {
  headers?: Record<string, string>;
};
const PERMISSION_DENIED_MESSAGE = '当前账号无该操作权限，请联系管理员或切换到具备发布权限的账号';

function clearStoredAuth() {
  // Server-managed auth uses HttpOnly cookies; clearing is best-effort for any stale non-HttpOnly leftovers.
  document.cookie = 'auth_token=; Max-Age=0; path=/; SameSite=Strict';
  document.cookie = 'auth_refresh_token=; Max-Age=0; path=/; SameSite=Strict';
}

function toNetworkError(error: unknown) {
  const reason = error instanceof Error ? error.message : '未知网络错误';
  return new Error(`无法连接平台服务（${reason}），请确认服务已启动且访问地址正确`);
}

async function safeFetch(input: RequestInfo | URL, init?: RequestInit) {
  try {
    return await fetch(input, {
      ...init,
      credentials: 'include',
    });
  } catch (error) {
    throw toNetworkError(error);
  }
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const response = await safeFetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });

  if (response.status === 401 && !AUTH_RETRY_EXCLUDED_PATHS.has(path)) {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      return request<T>(path, options);
    }
  }

  const payload = (await response.json()) as ApiResponse<T>;
  if (!response.ok || !payload.success) {
    if (response.status === 403) {
      throw new Error(PERMISSION_DENIED_MESSAGE);
    }
    throw new Error(payload.error || 'Request failed');
  }

  return payload.data as T;
}

async function requestWithPayload<T>(path: string, options: RequestOptions = {}) {
  const response = await safeFetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });

  if (response.status === 401 && !AUTH_RETRY_EXCLUDED_PATHS.has(path)) {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      return requestWithPayload<T>(path, options);
    }
  }

  const payload = (await response.json()) as ApiResponse<T>;
  if (response.status === 403) {
    payload.error = PERMISSION_DENIED_MESSAGE;
  }
  return { response, payload };
}

async function tryRefreshToken() {
  let response: Response;
  try {
    response = await safeFetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
  } catch {
    clearStoredAuth();
    return false;
  }

  if (!response.ok) {
    clearStoredAuth();
    return false;
  }

  const payload = (await response.json()) as ApiResponse<{ token: string }>;
  if (!payload.success || !payload.data?.token) {
    clearStoredAuth();
    return false;
  }

  // Tokens are refreshed via httpOnly cookies set by the server
  return true;
}

export const api = {
  async ensureAuth() {
    try {
      await request<User>('/auth/me');
      return 'cookie-auth';
    } catch (error) {
      // A network failure is not "no session": masking it makes a stopped
      // backend look like a login prompt, and swallows the cause.
      if (error instanceof Error && error.message.includes('无法连接平台服务')) {
        throw error;
      }
      throw new Error('AUTH_REQUIRED');
    }
  },

  async login(payload: { email: string; password: string }) {
    const auth = await request<AuthPayload>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    // Token is set via httpOnly cookie by the server; refreshToken handled separately
    return auth;
  },

  async register(payload: { name: string; email: string; password: string }) {
    const auth = await request<AuthPayload>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    // Token is set via httpOnly cookie by the server
    return auth;
  },

  getInvitation(token: string) {
    return request<{
      token: string;
      inviteeName: string;
      email: string;
      role: 'admin' | 'developer' | 'viewer';
      projectId: string;
      projectName: string;
      inviterName: string;
      expiresAt: string;
    }>(`/auth/invitations/${encodeURIComponent(token)}`);
  },

  async acceptInvitation(token: string, payload: { password: string; name?: string }) {
    const auth = await request<AuthPayload>(`/auth/invitations/${encodeURIComponent(token)}/accept`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    // Token is set via httpOnly cookie by the server
    return auth;
  },

  getCurrentUser() {
    return request<User>('/auth/me');
  },

  async refreshAuthToken() {
    const refreshed = await tryRefreshToken();
    if (!refreshed) {
      throw new Error('Refresh token is invalid');
    }
    return {
      token: 'cookie-auth',
    };
  },

  async logout() {
    try {
      await request('/auth/logout', {
        method: 'POST',
        body: JSON.stringify({}),
      });
    } finally {
      clearStoredAuth();
    }
  },

  getDashboard() {
    return request<DashboardStats>('/monitor/dashboard');
  },

  getPlatformConfig() {
    return request<PlatformProfile>('/platform/config');
  },

  updatePlatformConfig(payload: {
    name?: string;
    mode?: 'air-gapped' | 'hybrid';
    region?: string;
    description?: string;
    topology?: {
      controlPlane?: {
        id?: string;
        name?: string;
        role?: 'master' | 'worker';
        ipAddress?: string;
        responsibilities?: string[];
        status?: 'healthy' | 'warning' | 'offline';
      };
      workerNodes?: Array<{
        id?: string;
        name?: string;
        role?: 'master' | 'worker';
        ipAddress?: string;
        responsibilities?: string[];
        status?: 'healthy' | 'warning' | 'offline';
      }>;
      officeIngress?: {
        domain?: string;
        protocol?: 'http' | 'https';
        exposure?: 'office-network' | 'internal-only';
        description?: string;
      };
    };
    registry?: {
      endpoint?: string;
      projectStrategy?: string;
      trustMode?: 'http-insecure' | 'https-ca';
      retentionPolicy?: string;
    };
    networkPolicy?: {
      workspaceClosure?: boolean;
      outboundInternetAccess?: 'disabled' | 'restricted' | 'enabled';
      externalDataExchange?: 'blocked' | 'manual-approval' | 'allowed';
      officeAccess?: string;
      notes?: string[];
    };
    deploymentPolicy?: {
      namespaceStrategy?: string;
      ingressStrategy?: string;
      defaultReplicaRange?: [number, number];
      defaultServiceType?: 'ClusterIP' | 'NodePort' | 'LoadBalancer';
      deliveryFlow?: string[];
    };
    supportedTools?: Array<{
      name: string;
      category: 'editor' | 'notebook' | 'container' | 'cli';
      status: 'ready' | 'guide-only' | 'planned';
      integration: string;
    }>;
  }) {
    return request<PlatformConfigUpdateResult>('/platform/config', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  getPlatformConfigHistory(limit = 20) {
    const query = new URLSearchParams();
    query.set('limit', String(limit));
    return request<PlatformConfigHistoryItem[]>(`/platform/config/history?${query.toString()}`);
  },

  rollbackPlatformConfig(recordId: string) {
    return request<PlatformConfigRollbackResult>(`/platform/config/rollback/${encodeURIComponent(recordId)}`, {
      method: 'POST',
    });
  },

  rollbackPlatformConfigPrecheck(recordId: string) {
    return request<PlatformConfigRollbackPrecheckReport>(
      `/platform/config/rollback/${encodeURIComponent(recordId)}/precheck`,
      { method: 'POST' }
    );
  },

  getPlatformRollbackApprovals(options: {
    limit?: number;
    status?: 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';
  } = {}) {
    const query = new URLSearchParams();
    query.set('limit', String(options.limit || 20));
    if (options.status) query.set('status', options.status);
    return request<PlatformRollbackApprovalRequest[]>(`/platform/config/rollback-approvals?${query.toString()}`);
  },

  createPlatformRollbackApproval(payload: { recordId: string; reason?: string }) {
    return request<PlatformRollbackApprovalRequest>('/platform/config/rollback-approvals', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  approvePlatformRollbackApproval(requestId: string, payload?: { comment?: string }) {
    return request<{
      approval: PlatformRollbackApprovalRequest;
      config: PlatformProfile;
      changedKeys: string[];
      restartRequired: boolean;
      rolledBackToRecordId: string;
    }>(`/platform/config/rollback-approvals/${encodeURIComponent(requestId)}/approve`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  },

  rejectPlatformRollbackApproval(requestId: string, payload?: { comment?: string }) {
    return request<PlatformRollbackApprovalRequest>(
      `/platform/config/rollback-approvals/${encodeURIComponent(requestId)}/reject`,
      {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      }
    );
  },

  getPlatformRuntime() {
    return request<PlatformRuntime>('/platform/runtime');
  },

  getPlatformNetworkClosure() {
    return request<PlatformNetworkClosureReport>('/platform/network-closure');
  },

  getPlatformNetworkAudit() {
    return request<PlatformNetworkAuditReport>('/platform/network-audit');
  },

  async runPlatformSelfCheck() {
    const { response, payload } = await requestWithPayload<ProviderSelfCheckReport>('/platform/self-check', {
      method: 'POST',
    });

    if (!payload.data) {
      throw new Error(payload.error || 'Provider self-check failed');
    }

    return {
      ok: response.ok && payload.success,
      message: payload.message || payload.error || '',
      report: payload.data,
    };
  },

  async runPlatformPreflight(payload: {
    enableWrite?: boolean;
    namespace?: string;
    image?: string;
  } = {}) {
    const { response, payload: apiPayload } = await requestWithPayload<PlatformPreflightReport>('/platform/preflight', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (!apiPayload.data) {
      throw new Error(apiPayload.error || 'Platform preflight failed');
    }

    return {
      ok: response.ok && apiPayload.success,
      message: apiPayload.message || apiPayload.error || '',
      report: apiPayload.data,
    };
  },

  getPlatformPreflightHistory(filters: {
    limit?: number;
    status?: 'all' | 'passed' | 'failed';
    requestedBy?: string;
    from?: string;
    to?: string;
  } = {}) {
    const query = new URLSearchParams();
    query.set('limit', String(filters.limit || 10));
    if (filters.status && filters.status !== 'all') {
      query.set('status', filters.status);
    }
    if (filters.requestedBy) {
      query.set('requestedBy', filters.requestedBy);
    }
    if (filters.from) {
      query.set('from', filters.from);
    }
    if (filters.to) {
      query.set('to', filters.to);
    }
    return request<PlatformPreflightHistoryItem[]>(`/platform/preflight-history?${query.toString()}`);
  },

  getPlatformPreflightCompare(leftId: string, rightId: string) {
    const query = new URLSearchParams();
    query.set('leftId', leftId);
    query.set('rightId', rightId);
    return request<PlatformPreflightComparisonReport>(`/platform/preflight-history/compare?${query.toString()}`);
  },

  async downloadPlatformPreflightHistory(id: string): Promise<Blob> {
    const response = await safeFetch(`${API_BASE}/platform/preflight-history/${id}/download`, {
      headers: {},
    });

    if (!response.ok) {
      let message = response.status === 403 ? PERMISSION_DENIED_MESSAGE : 'Failed to download preflight history';
      try {
        const payload = (await response.json()) as ApiResponse;
        message = payload.error || message;
      } catch {
        // ignore parse errors for non-json responses
      }
      throw new Error(message);
    }

    return response.blob();
  },

  async downloadPlatformOfficeIngressManifest(): Promise<Blob> {
    const response = await safeFetch(`${API_BASE}/platform/office-ingress-manifest/download`, {
      headers: {},
    });
    if (!response.ok) {
      let message = response.status === 403 ? PERMISSION_DENIED_MESSAGE : 'Failed to download platform ingress manifest';
      try {
        const payload = (await response.json()) as ApiResponse;
        message = payload.error || message;
      } catch {
        // ignore parse errors for non-json responses
      }
      throw new Error(message);
    }
    return response.blob();
  },

  deployPlatformOfficeIngress(payload: {
    namespace?: string;
    appName?: string;
    image?: string;
    replicas?: number;
    ingressHost?: string;
  } = {}) {
    return request<{
      mode: 'mock' | 'real';
      namespace: string;
      appName: string;
      ingressHost?: string;
      resources: {
        namespace: 'created' | 'updated' | 'skipped';
        deployment: 'created' | 'updated' | 'skipped';
        service: 'created' | 'updated' | 'skipped';
        ingress: 'created' | 'updated' | 'skipped';
      };
      verification: {
        namespace: { status: 'ready' | 'pending' | 'failed' | 'skipped'; detail: string };
        deployment: { status: 'ready' | 'pending' | 'failed' | 'skipped'; detail: string };
        service: { status: 'ready' | 'pending' | 'failed' | 'skipped'; detail: string };
        ingress: { status: 'ready' | 'pending' | 'failed' | 'skipped'; detail: string };
      };
    }>('/platform/office-ingress/deploy', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getPlatformOfficeIngressVerification(payload: {
    namespace?: string;
    appName?: string;
    ingressHost?: string;
  } = {}) {
    const query = new URLSearchParams();
    if (payload.namespace) query.set('namespace', payload.namespace);
    if (payload.appName) query.set('appName', payload.appName);
    if (payload.ingressHost) query.set('ingressHost', payload.ingressHost);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<{
      mode: 'mock' | 'real';
      namespace: string;
      appName: string;
      ingressHost?: string;
      verification: {
        namespace: { status: 'ready' | 'pending' | 'failed' | 'skipped'; detail: string };
        deployment: { status: 'ready' | 'pending' | 'failed' | 'skipped'; detail: string };
        service: { status: 'ready' | 'pending' | 'failed' | 'skipped'; detail: string };
        ingress: { status: 'ready' | 'pending' | 'failed' | 'skipped'; detail: string };
      };
    }>(`/platform/office-ingress/verify${suffix}`);
  },

  getPlatformPreflightTickets(filters: {
    limit?: number;
    status?: 'all' | 'open' | 'in_progress' | 'done';
    assignee?: string;
  } = {}) {
    const query = new URLSearchParams();
    query.set('limit', String(filters.limit || 20));
    if (filters.status && filters.status !== 'all') {
      query.set('status', filters.status);
    }
    if (filters.assignee) {
      query.set('assignee', filters.assignee);
    }
    return request<PlatformPreflightRemediationTicket[]>(`/platform/preflight-tickets?${query.toString()}`);
  },

  getPlatformPreflightTicketSla() {
    return request<PlatformPreflightTicketSlaReport>('/platform/preflight-tickets/sla');
  },

  getPlatformRollbackApprovalSla() {
    return request<PlatformRollbackApprovalSlaReport>('/platform/config/rollback-approvals/sla');
  },

  remindOverduePlatformRollbackApprovals() {
    return request<{ createdCount: number; overdueCount: number; remindWindowMinutes: number }>('/platform/config/rollback-approvals/remind-overdue', {
      method: 'POST',
    });
  },

  createPlatformPreflightTicket(payload: {
    preflightRecordId: string;
    stepName: string;
    summary: string;
    assignee: string;
    dueDate?: string;
    note?: string;
  }) {
    return request<PlatformPreflightRemediationTicket>('/platform/preflight-tickets', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updatePlatformPreflightTicketStatus(id: string, status: 'open' | 'in_progress' | 'done') {
    return request<PlatformPreflightRemediationTicket>(`/platform/preflight-tickets/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  },

  addPlatformPreflightTicketComment(id: string, comment: string) {
    return request<PlatformPreflightRemediationTicket>(`/platform/preflight-tickets/${id}/comments`, {
      method: 'POST',
      body: JSON.stringify({ comment }),
    });
  },

  getUsers() {
    return request<User[]>('/users');
  },

  updateCurrentUserProfile(payload: {
    name?: string;
    email?: string;
    avatar?: string;
    currentPassword?: string;
    newPassword?: string;
  }) {
    return request<User>('/users/me', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  getProjects() {
    return request<Array<Omit<TeamProject, 'members'> & { members: string[] }>>('/permissions/projects');
  },

  createProject(payload: {
    name: string;
    description?: string;
    harborProjectId?: string;
    namespaces?: string[];
  }) {
    return request<Omit<TeamProject, 'members'> & { members: string[] }>('/permissions/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteProject(id: string) {
    return request<Omit<TeamProject, 'members'> & { members: string[] }>(`/permissions/projects/${id}`, {
      method: 'DELETE',
    });
  },

  addProjectMember(projectId: string, userId: string) {
    return request<Omit<TeamProject, 'members'> & { members: string[] }>(`/permissions/projects/${projectId}/members`, {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
  },

  removeProjectMember(projectId: string, userId: string) {
    return request<Omit<TeamProject, 'members'> & { members: string[] }>(`/permissions/projects/${projectId}/members/${userId}`, {
      method: 'DELETE',
    });
  },

  getHarborAccessReport() {
    return request<HarborAccessReport>('/permissions/harbor-access');
  },

  checkHarborAccess(payload: {
    userId: string;
    projectId: string;
    action: string;
  }) {
    return request<HarborAccessCheckResult>('/permissions/harbor-access/check', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  inviteUser(payload: {
    name: string;
    email: string;
    role: 'admin' | 'developer' | 'viewer';
    projectId: string;
  }) {
    return request<InviteUserResult>('/permissions/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateUserRole(id: string, role: 'admin' | 'developer' | 'viewer') {
    return request<User>(`/permissions/users/${id}/role`, {
      method: 'PUT',
      body: JSON.stringify({ role }),
    });
  },

  deleteUser(id: string) {
    return request<void>(`/permissions/users/${id}`, { method: 'DELETE' });
  },

  getEnvironments() {
    return request<DevEnvironment[]>('/environments');
  },

  createEnvironment(payload: {
    deviceName: string;
    ipAddress: string;
    dockerConfigured?: boolean;
    harborTrusted?: boolean;
    associatedTools?: DevEnvironment['associatedTools'];
  }) {
    return request<DevEnvironment>('/environments', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  unbindEnvironment(id: string) {
    return request<DevEnvironment>(`/environments/${id}`, { method: 'DELETE' });
  },

  configureEnvironmentDocker(id: string) {
    return request<DevEnvironment>(`/environments/${id}/configure-docker`, { method: 'POST' });
  },

  configureEnvironmentHarbor(id: string) {
    return request<DevEnvironment>(`/environments/${id}/configure-harbor`, { method: 'POST' });
  },

  createEnvironmentBindingPackage(payload: { deviceName: string }) {
    return request<DevEnvironmentBindingPackage>('/environments/binding-package', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  bindEnvironmentWithToken(payload: {
    token: string;
    deviceName: string;
    ipAddress: string;
    associatedTools?: DevEnvironment['associatedTools'];
  }) {
    return request<DevEnvironmentBindingResult>('/environments/bind-with-token', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getEnvironmentHeartbeatGuide(id: string) {
    return request<DevEnvironmentHeartbeatGuide>(`/environments/${id}/heartbeat-guide`);
  },

  rotateEnvironmentAgentToken(id: string) {
    return request<DevEnvironmentHeartbeatGuide>(`/environments/${id}/agent-token/rotate`, { method: 'POST', body: JSON.stringify({}) });
  },

  runEnvironmentHeartbeatDiagnostics(id: string) {
    return request<DevEnvironmentHeartbeatDiagnosticReport>(`/environments/${id}/heartbeat-diagnostics`, {
      method: 'POST',
    });
  },

  getNotifications() {
    return request<Notification[]>('/monitor/notifications');
  },

  getReleaseRollbackAlerts(limit = 10) {
    return request<ReleaseRollbackAlert[]>(`/monitor/release-alerts?limit=${limit}`);
  },

  getRequestMetrics(limit = 10) {
    return request<RequestMetricsSnapshot>(`/monitor/request-metrics?limit=${limit}`);
  },

  getOpsAudits(params?: {
    deploymentId?: string;
    actionType?: 'all' | 'restart' | 'stop' | 'rollback';
    operator?: string;
    from?: string;
    to?: string;
    page?: number;
    limit?: number;
  }) {
    const search = new URLSearchParams();
    if (params?.deploymentId) search.set('deploymentId', params.deploymentId);
    if (params?.actionType) search.set('actionType', params.actionType);
    if (params?.operator) search.set('operator', params.operator);
    if (params?.from) search.set('from', params.from);
    if (params?.to) search.set('to', params.to);
    if (params?.page) search.set('page', String(params.page));
    if (params?.limit) search.set('limit', String(params.limit));
    const query = search.toString();
    return request<OpsAuditPage>(`/monitor/ops-audits${query ? `?${query}` : ''}`);
  },

  getAuditDigestVerifications(params?: {
    deploymentId?: string;
    result?: 'all' | 'passed' | 'failed' | 'error' | 'missing_digest';
    taskId?: string;
    operator?: string;
    from?: string;
    to?: string;
    page?: number;
    limit?: number;
  }) {
    const search = new URLSearchParams();
    if (params?.deploymentId) search.set('deploymentId', params.deploymentId);
    if (params?.result) search.set('result', params.result);
    if (params?.taskId) search.set('taskId', params.taskId);
    if (params?.operator) search.set('operator', params.operator);
    if (params?.from) search.set('from', params.from);
    if (params?.to) search.set('to', params.to);
    if (params?.page) search.set('page', String(params.page));
    if (params?.limit) search.set('limit', String(params.limit));
    const query = search.toString();
    return request<AuditDigestVerificationPage>(`/monitor/audit-digest-verifications${query ? `?${query}` : ''}`);
  },

  getAuditDigestGovernanceAlerts(params?: {
    status?: 'all' | 'open' | 'handled';
    deploymentId?: string;
    limit?: number;
  }) {
    const search = new URLSearchParams();
    if (params?.status) search.set('status', params.status);
    if (params?.deploymentId) search.set('deploymentId', params.deploymentId);
    if (params?.limit) search.set('limit', String(params.limit));
    const query = search.toString();
    return request<AuditDigestGovernanceAlert[]>(`/monitor/audit-digest-alerts${query ? `?${query}` : ''}`);
  },

  async downloadOpsAudits(params?: {
    deploymentId?: string;
    actionType?: 'all' | 'restart' | 'stop' | 'rollback';
    operator?: string;
    from?: string;
    to?: string;
  }) {
    const search = new URLSearchParams();
    if (params?.deploymentId) search.set('deploymentId', params.deploymentId);
    if (params?.actionType) search.set('actionType', params.actionType);
    if (params?.operator) search.set('operator', params.operator);
    if (params?.from) search.set('from', params.from);
    if (params?.to) search.set('to', params.to);
    const query = search.toString();
    const response = await safeFetch(`${API_BASE}/monitor/ops-audits/export${query ? `?${query}` : ''}`, {
      headers: {},
    });
    if (!response.ok) {
      let message = response.status === 403 ? PERMISSION_DENIED_MESSAGE : 'Failed to export ops audits';
      try {
        const payload = (await response.json()) as ApiResponse;
        message = payload.error || message;
      } catch {
        // Ignore parsing errors and use fallback message.
      }
      throw new Error(message);
    }
    return response.text();
  },

  async downloadAuditDigestVerifications(params?: {
    deploymentId?: string;
    result?: 'all' | 'passed' | 'failed' | 'error' | 'missing_digest';
    taskId?: string;
    operator?: string;
    from?: string;
    to?: string;
  }) {
    const search = new URLSearchParams();
    if (params?.deploymentId) search.set('deploymentId', params.deploymentId);
    if (params?.result) search.set('result', params.result);
    if (params?.taskId) search.set('taskId', params.taskId);
    if (params?.operator) search.set('operator', params.operator);
    if (params?.from) search.set('from', params.from);
    if (params?.to) search.set('to', params.to);
    const query = search.toString();
    const response = await safeFetch(`${API_BASE}/monitor/audit-digest-verifications/export${query ? `?${query}` : ''}`, {
      headers: {},
    });
    if (!response.ok) {
      let message = response.status === 403 ? PERMISSION_DENIED_MESSAGE : 'Failed to export audit digest verifications';
      try {
        const payload = (await response.json()) as ApiResponse;
        message = payload.error || message;
      } catch {
        // Ignore parsing errors and use fallback message.
      }
      throw new Error(message);
    }
    return response.text();
  },

  handleAuditDigestGovernanceAlert(alertId: string) {
    return request<AuditDigestGovernanceAlert>(`/monitor/audit-digest-alerts/${alertId}/handle`, {
      method: 'POST',
    });
  },

  reopenAuditDigestGovernanceAlert(alertId: string) {
    return request<AuditDigestGovernanceAlert>(`/monitor/audit-digest-alerts/${alertId}/reopen`, {
      method: 'POST',
    });
  },

  getActivities(options: number | {
    limit?: number;
    resource?: string;
    resourceId?: string;
    type?: 'info' | 'success' | 'warning' | 'error';
    from?: string;
    to?: string;
    userId?: string;
  } = 20) {
    const normalized = typeof options === 'number' ? { limit: options } : options;
    const query = new URLSearchParams();
    query.set('limit', String(normalized.limit || 20));
    if (normalized.resource) query.set('resource', normalized.resource);
    if (normalized.resourceId) query.set('resourceId', normalized.resourceId);
    if (normalized.type) query.set('type', normalized.type);
    if (normalized.from) query.set('from', normalized.from);
    if (normalized.to) query.set('to', normalized.to);
    if (normalized.userId) query.set('userId', normalized.userId);
    return request<ActivityLog[]>(`/monitor/activities?${query.toString()}`);
  },

  getImages() {
    return request<Image[]>('/images');
  },

  createImagePushTask(payload: {
    sourceImage: string;
    targetProject: string;
    targetName: string;
    targetTag: string;
  }) {
    return request<ImagePushTask>('/images/push', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  runImagePushPrecheck(payload: {
    sourceImage: string;
    targetProject: string;
    targetName: string;
    targetTag: string;
  }) {
    return request<ImagePushPrecheckReport>('/images/push/precheck', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getImagePushTasks() {
    return request<ImagePushTask[]>('/images/push-tasks');
  },

  getImagePushTask(id: string) {
    return request<ImagePushTask>(`/images/push-tasks/${id}`);
  },

  createImagePushRequest(payload: {
    sourceImage: string;
    targetProject: string;
    targetName: string;
    targetTag: string;
    reason?: string;
  }) {
    return request<ImagePushApprovalRequest>('/images/push-requests', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getImagePushRequests() {
    return request<ImagePushApprovalRequest[]>('/images/push-requests');
  },

  approveImagePushRequest(id: string, payload: { comment?: string } = {}) {
    return request<{ request: ImagePushApprovalRequest; task: ImagePushTask }>(`/images/push-requests/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  rejectImagePushRequest(id: string, payload: { comment?: string } = {}) {
    return request<ImagePushApprovalRequest>(`/images/push-requests/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteImage(id: string) {
    return request<void>(`/images/${id}`, { method: 'DELETE' });
  },

  getDeployments() {
    return request<Deployment[]>('/deployments');
  },

  createDeployment(payload: {
    projectId: string;
    name: string;
    namespace: string;
    image: string;
    tag: string;
    replicas: number;
    ports: { containerPort: number; servicePort: number; protocol: 'TCP' | 'UDP' }[];
    ingressEnabled: boolean;
    ingressHost?: string;
    env: Record<string, string>;
    envSecrets?: DeploymentEnvSecretRef[];
    persistence?: {
      enabled: boolean;
      pvcName: string;
      mountPath: string;
      size: string;
      storageClassName?: string;
      accessMode?: 'ReadWriteOnce' | 'ReadWriteMany' | 'ReadOnlyMany';
    };
  }) {
    return request<Deployment>('/deployments', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  importDeploymentManifest(payload: { manifest: string; projectId: string }) {
    return request<DeploymentManifestImportResult>('/deployments/import-manifest', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  validateDeploymentManifest(payload: { manifest: string; projectId: string }) {
    return request<DeploymentManifestValidationResult>('/deployments/import-manifest/validate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  runDeploymentHealthCheck(payload: {
    deploymentIds: string[];
    waitForReady?: boolean;
    timeoutMs?: number;
    intervalMs?: number;
  }) {
    return request<DeploymentHealthCheckReport[]>('/deployments/health-check', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  restartDeployment(id: string) {
    return request<Deployment>(`/deployments/${id}/restart`, { method: 'POST' });
  },

  stopDeployment(id: string) {
    return request<Deployment>(`/deployments/${id}/stop`, { method: 'POST' });
  },

  deleteDeployment(id: string) {
    return request<void>(`/deployments/${id}`, { method: 'DELETE' });
  },

  getDeploymentEvents(id: string) {
    return request<K8sEventSummary[]>(`/deployments/${id}/events`);
  },

  getDeploymentReleaseRequests(params?: {
    deploymentId?: string;
    status?: 'pending' | 'approved' | 'rejected' | 'reviewed' | 'all';
    applicant?: string;
    reviewer?: string;
    range?: 'all' | '24h' | '7d' | '30d';
    page?: number;
    limit?: number;
  }) {
    const search = new URLSearchParams();
    if (params?.deploymentId) search.set('deploymentId', params.deploymentId);
    if (params?.status) search.set('status', params.status);
    if (params?.applicant) search.set('applicant', params.applicant);
    if (params?.reviewer) search.set('reviewer', params.reviewer);
    if (params?.range) search.set('range', params.range);
    if (params?.page) search.set('page', String(params.page));
    if (params?.limit) search.set('limit', String(params.limit));
    const query = search.toString();
    return request<DeploymentReleaseRequestPage>(`/deployments/release-requests${query ? `?${query}` : ''}`);
  },

  createDeploymentReleaseRequest(
    deploymentId: string,
    payload: {
      targetImage: string;
      reason: string;
    }
  ) {
    return request<DeploymentReleaseRequest>(`/deployments/${deploymentId}/release-requests`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  runDeploymentReleasePrecheck(
    deploymentId: string,
    payload: {
      targetImage: string;
    }
  ) {
    return request<DeploymentReleasePrecheckReport>(`/deployments/${deploymentId}/release-precheck`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getDeploymentReleaseObservation(deploymentId: string) {
    return request<DeploymentReleaseObservationReport>(`/deployments/${deploymentId}/release-observation`);
  },

  approveDeploymentReleaseRequest(requestId: string, comment?: string) {
    return request<{ request: DeploymentReleaseRequest; deployment: Deployment }>(
      `/deployments/release-requests/${requestId}/approve`,
      {
        method: 'POST',
        body: JSON.stringify({ comment }),
      }
    );
  },

  rejectDeploymentReleaseRequest(requestId: string, comment?: string) {
    return request<DeploymentReleaseRequest>(`/deployments/release-requests/${requestId}/reject`, {
      method: 'POST',
      body: JSON.stringify({ comment }),
    });
  },

  getDeploymentChangeLog(
    id: string,
    params?: {
      operator?: string;
      range?: 'all' | '24h' | '7d' | '30d';
      page?: number;
      limit?: number;
    }
  ) {
    const search = new URLSearchParams();
    if (params?.operator) search.set('operator', params.operator);
    if (params?.range) search.set('range', params.range);
    if (params?.page) search.set('page', String(params.page));
    if (params?.limit) search.set('limit', String(params.limit));
    const query = search.toString();
    return request<DeploymentChangeLogPage>(`/deployments/${id}/change-log${query ? `?${query}` : ''}`);
  },

  getDeploymentRollbackCandidates(id: string) {
    return request<DeploymentRollbackCandidate[]>(`/deployments/${id}/rollback-candidates`);
  },

  rollbackDeployment(id: string, payload: { changeId?: string; reason?: string } = {}) {
    return request<Deployment>(`/deployments/${id}/rollback`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  createDeploymentAuditExportTask(
    deploymentId: string,
    payload: {
      range: 'all' | '24h' | '7d' | '30d';
      changeOperator?: string;
      applicant?: string;
      reviewer?: string;
      template?: 'summary' | 'detailed';
    }
  ) {
    return request<DeploymentAuditExportTask>(`/deployments/${deploymentId}/audit-export-tasks`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getDeploymentAuditExportTask(taskId: string) {
    return request<DeploymentAuditExportTask>(`/deployments/audit-export-tasks/${taskId}`);
  },

  getDeploymentAuditExportTasks(params?: {
    deploymentId?: string;
    status?: 'all' | 'queued' | 'running' | 'succeeded' | 'failed';
    page?: number;
    limit?: number;
  }) {
    const search = new URLSearchParams();
    if (params?.deploymentId) search.set('deploymentId', params.deploymentId);
    if (params?.status) search.set('status', params.status);
    if (params?.page) search.set('page', String(params.page));
    if (params?.limit) search.set('limit', String(params.limit));
    const query = search.toString();
    return request<DeploymentAuditExportTaskPage>(`/deployments/audit-export-tasks${query ? `?${query}` : ''}`);
  },

  async downloadDeploymentAuditExportTask(taskId: string) {
    const response = await safeFetch(`${API_BASE}/deployments/audit-export-tasks/${taskId}/download`, {
      headers: {},
    });
    if (!response.ok) {
      let message = response.status === 403 ? PERMISSION_DENIED_MESSAGE : 'Failed to download audit export';
      try {
        const payload = (await response.json()) as ApiResponse;
        message = payload.error || message;
      } catch {
        // Ignore parsing errors and use fallback message.
      }
      throw new Error(message);
    }
    return response.text();
  },

  getMigrations() {
    return request<MigrationRun[]>('/migrations');
  },

  createMigration(payload: {
    name: string;
    projectId: string;
    environmentId: string;
    namespace: string;
    sourceReference: string;
  }) {
    return request<MigrationRun>('/migrations', {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify(payload),
    });
  },

  getMigration(id: string) {
    return request<MigrationRun>(`/migrations/${id}`);
  },

  confirmMigrationPlan(id: string) {
    return request<MigrationRun>(`/migrations/${id}/plan/confirm`, { method: 'POST', body: JSON.stringify({}) });
  },

  startMigration(id: string) {
    return request<MigrationRun>(`/migrations/${id}/start`, { method: 'POST', body: JSON.stringify({}) });
  },

  retryMigration(id: string) {
    return request<MigrationRun>(`/migrations/${id}/retry`, { method: 'POST', body: JSON.stringify({}) });
  },

  cancelMigration(id: string) {
    return request<MigrationRun>(`/migrations/${id}/cancel`, { method: 'POST', body: JSON.stringify({}) });
  },

  rollbackMigration(id: string) {
    return request<MigrationRun>(`/migrations/${id}/rollback`, { method: 'POST', body: JSON.stringify({}) });
  },

  getMetrics(deploymentId: string) {
    return request<AppMetrics>(`/monitor/metrics/${deploymentId}`);
  },

  getDeploymentAnomalyReport(deploymentId: string) {
    return request<DeploymentAnomalyReport>(`/monitor/anomalies/${deploymentId}`);
  },

  getCluster() {
    return request<K8sCluster>('/k8s/cluster');
  },

  getK8sDiagnostics() {
    return request<K8sDiagnostics>('/k8s/diagnostics');
  },

  getK8sNamespaces() {
    return request<K8sNamespace[]>('/k8s/namespaces');
  },

  getK8sPods(namespace: string) {
    return request<K8sPodSummary[]>(`/k8s/namespaces/${namespace}/pods`);
  },

  getK8sPodLogs(namespace: string, podName: string, options?: { container?: string; tailLines?: number }) {
    const search = new URLSearchParams();
    if (options?.container) search.set('container', options.container);
    if (options?.tailLines) search.set('tailLines', String(options.tailLines));
    const query = search.toString();
    return request<K8sPodLog>(`/k8s/namespaces/${namespace}/pods/${podName}/logs${query ? `?${query}` : ''}`);
  },

  getK8sServices(namespace: string) {
    return request<K8sServiceSummary[]>(`/k8s/namespaces/${namespace}/services`);
  },

  getK8sIngresses(namespace: string) {
    return request<K8sIngressSummary[]>(`/k8s/namespaces/${namespace}/ingresses`);
  },

  getHarborProjects() {
    return request<HarborProject[]>('/harbor/projects');
  },

  getHarborRepositories(projectId: string) {
    return request<HarborRepository[]>(`/harbor/projects/${projectId}/repositories`);
  },

  getHarborDiagnostics() {
    return request<HarborDiagnostics>('/harbor/diagnostics');
  },

  getWorkspaces(projectId?: string) {
    const query = projectId ? new URLSearchParams({ projectId }).toString() : '';
    return request<DeliveryWorkspace[]>(`/workspaces${query ? `?${query}` : ''}`);
  },

  getDeliveries(workspaceId?: string) {
    const query = workspaceId ? new URLSearchParams({ workspaceId }).toString() : '';
    return request<DeliveryRun[]>(`/deliveries${query ? `?${query}` : ''}`);
  },

  // The key makes a repeated submission replay the same run instead of creating another.
  createDelivery(payload: CreateDeliveryPayload, idempotencyKey: string) {
    return request<DeliveryRun>('/deliveries', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    });
  },

  getDelivery(id: string) {
    return request<DeliveryDetail>(`/deliveries/${id}`);
  },

  cancelDelivery(id: string) {
    return request<DeliveryRun>(`/deliveries/${id}/cancel`, { method: 'POST', body: JSON.stringify({}) });
  },

  retryDelivery(id: string) {
    return request<DeliveryRun>(`/deliveries/${id}/retry`, { method: 'POST', body: JSON.stringify({}) });
  },

  rollbackDelivery(id: string) {
    return request<DeliveryRun>(`/deliveries/${id}/rollback`, { method: 'POST', body: JSON.stringify({}) });
  },

  // Application environments: the project's fixed UAT environment and who may reach it.
  getAccessEnvironments() {
    // The route answers the list under an `environments` key.
    return request<{ environments: AccessEnvironment[] }>('/access/environments').then((result) => result.environments);
  },

  getApplicationEnvironment(id: string) {
    return request<ApplicationEnvironmentDetail>(`/application-environments/${id}`);
  },

  getEnvironmentVersions(id: string) {
    return request<{ versions: EnvironmentVersionView[] }>(`/application-environments/${id}/versions`);
  },

  getEnvironmentLogs(id: string) {
    return request<{ projectId: string; lines: string[] }>(`/application-environments/${id}/logs`);
  },

  restartEnvironment(id: string) {
    return request<ApplicationEnvironmentDetail>(`/application-environments/${id}/restart`, { method: 'POST', body: JSON.stringify({}) });
  },

  stopEnvironment(id: string) {
    return request<ApplicationEnvironmentDetail>(`/application-environments/${id}/stop`, { method: 'POST', body: JSON.stringify({}) });
  },

  startEnvironment(id: string) {
    return request<ApplicationEnvironmentDetail>(`/application-environments/${id}/start`, { method: 'POST', body: JSON.stringify({}) });
  },

  getEnvironmentAccess(id: string) {
    return request<EnvironmentAccess>(`/application-environments/${id}/access`);
  },

  createAccessGrant(payload: { environmentId: string; userId: string; role: AccessRole; expiresAt?: string }) {
    return request<{ id: string; role: AccessRole; status: string; expiresAt?: string }>(`/access/grants`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  revokeAccessGrant(id: string) {
    return request<{ id: string; status: string; revokedAt?: string }>(`/access/grants/${id}/revoke`, { method: 'POST', body: JSON.stringify({}) });
  },

  requestPublicExposure(environmentId: string, publicHost: string) {
    return request<PublicExposureView>(`/application-environments/${environmentId}/public-exposure/request`, {
      method: 'POST',
      body: JSON.stringify({ publicHost }),
    });
  },

  // Public exposure is approved with TLS or not at all.
  approvePublicExposure(environmentId: string) {
    return request<PublicExposureView>(`/application-environments/${environmentId}/public-exposure/approve`, {
      method: 'POST',
      body: JSON.stringify({ tls: true }),
    });
  },

  revokePublicExposure(environmentId: string) {
    return request<PublicExposureView>(`/application-environments/${environmentId}/public-exposure/revoke`, { method: 'POST', body: JSON.stringify({}) });
  },

  createShareLink(environmentId: string, host: string) {
    return request<ShareLink>('/access/public-share/links', { method: 'POST', body: JSON.stringify({ environmentId, host }) });
  },

  listAgentKeys() {
    return request<AgentKeyView[]>('/auth/agent-keys');
  },

  createAgentKey(payload: { name: string; expiresInDays?: number; scopes?: string[]; projectIds?: string[]; clientType?: string }) {
    return request<AgentKeyView & { secretKey: string }>('/auth/agent-keys', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  rotateAgentKeySecret(id: string) {
    return request<AgentKeyView & { secretKey: string }>(`/auth/agent-keys/${id}/rotate-secret`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  revokeAgentKey(id: string) {
    return request<{ message: string }>(`/auth/agent-keys/${id}`, { method: 'DELETE' });
  },
};

export interface AgentKeyView {
  id: string;
  name: string;
  accessKeyId: string;
  secretRotatedAt: string;
  expiresAt: string;
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
  scopes?: string[];
  projectIds?: string[];
  clientType?: string;
}

export { clearStoredAuth };
