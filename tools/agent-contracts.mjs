import { randomUUID } from 'node:crypto';

export const AGENT_CLIENTS = ['codex', 'zcode', 'kimi-code', 'generic'];

export const toolDefinitions = [
  { name: 'migration_inventory', description: '只读盘点 Docker 应用并创建迁移运行单', inputSchema: { type: 'object', required: ['projectId', 'environmentId', 'namespace', 'sourceReference'] } },
  { name: 'migration_plan', description: '读取迁移计划和风险', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'migration_validate', description: '校验并确认迁移计划', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'image_push_request', description: '提交受控镜像推送审批', inputSchema: { type: 'object', required: ['sourceImage', 'targetProject', 'targetName', 'targetTag', 'environmentId'] } },
  { name: 'deployment_apply', description: '执行已确认的迁移部署并等待验证', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'migration_status', description: '查询迁移或 Operation 当前状态', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'migration_retry', description: '在策略允许时恢复失败的迁移', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'migration_rollback', description: '提交管理员迁移回滚操作', inputSchema: { type: 'object', required: ['id'] } },
];

const SECRET_FIELDS = new Set(['token', 'password', 'credential', 'authorization', 'kubeconfig', 'secretvalue', 'secret_value']);

export function sanitizeForTransport(value) {
  if (Array.isArray(value)) return value.map(sanitizeForTransport);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      SECRET_FIELDS.has(key.toLowerCase()) ? '[REDACTED]' : sanitizeForTransport(item),
    ]));
  }
  return value;
}

export class AgentToolError extends Error {
  constructor(message, { code = 'invalid_input', status = 400, details } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export async function callApi({ baseUrl, token, path, method = 'GET', body, idempotencyKey }) {
  let response;
  const normalizedBase = baseUrl.replace(/\/$/, '');
  const normalizedPath = normalizedBase.endsWith('/api') && path.startsWith('/api/') ? path.slice(4) : path;
  try {
    response = await fetch(`${normalizedBase}${normalizedPath}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': idempotencyKey || randomUUID(),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    throw new AgentToolError(error instanceof Error ? error.message : 'API request failed', {
      code: 'upstream_unavailable', status: 503,
    });
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.success === false) {
    throw new AgentToolError(payload.error || `API ${response.status}`, {
      code: 'upstream_error', status: response.status, details: payload.data,
    });
  }
  return sanitizeForTransport(payload.data);
}
