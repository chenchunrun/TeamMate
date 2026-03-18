export function formatActionError(
  error: unknown,
  fallback: string,
  context: 'image-push' | 'deployment-release' | 'deployment-create' | 'general' = 'general'
) {
  const raw = error instanceof Error ? error.message : fallback;
  const message = raw || fallback;
  const lower = message.toLowerCase();

  if (message === 'AUTH_REQUIRED' || lower.includes('refresh token') || lower.includes('unauthorized')) {
    return '登录态已失效，请重新登录后重试。';
  }

  if (lower.includes('permission') || lower.includes('forbidden') || message.includes('无该操作权限')) {
    return '当前账号权限不足，请使用管理员账号或联系管理员授权。';
  }

  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('econnrefused')) {
    return '网络请求失败，请先检查平台服务连通性与端口放通（平台 API/Harbor/K8s）。';
  }

  if (lower.includes('timeout') || lower.includes('timed out')) {
    return '请求超时，请检查 Harbor 或 K8s 服务状态后重试。';
  }

  if (lower.includes('harbor') || lower.includes('registry') || lower.includes('docker login') || lower.includes('insufficient_scope')) {
    return 'Harbor 访问或鉴权失败，请检查 Harbor 地址、账号权限与 docker login 状态。';
  }

  if (lower.includes('kubernetes') || lower.includes('k8s') || lower.includes('kubeconfig') || lower.includes('namespace')) {
    return 'Kubernetes 连接或命名空间权限异常，请检查 kubeconfig、目标命名空间与 RBAC 权限。';
  }

  if (lower.includes('ingress') && lower.includes('domain')) {
    return 'Ingress 域名不符合办公网策略，请使用办公网域名并避免公网域名。';
  }

  if (context === 'image-push') {
    return `${message}。建议：先执行推送前校验，确认 Harbor 项目权限与镜像命名格式。`;
  }

  if (context === 'deployment-create') {
    return `${message}。建议：确认镜像存在、命名空间可写且前置检查通过。`;
  }

  if (context === 'deployment-release') {
    return `${message}。建议：先执行发布预检，确认目标镜像与当前镜像不同。`;
  }

  return message || fallback;
}

