import { createHash, createHmac, randomUUID } from 'node:crypto';

export const AGENT_CLIENTS = ['codex', 'zcode', 'claude-code', 'kimi-code', 'generic'];

export const toolDefinitions = [
  { name: 'migration_inventory', description: '只读盘点 Docker 应用并创建迁移运行单', inputSchema: { type: 'object', required: ['projectId', 'environmentId', 'namespace', 'sourceReference'] } },
  { name: 'migration_plan', description: '读取迁移计划和风险', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'migration_validate', description: '校验并确认迁移计划', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'image_push_request', description: '提交受控镜像推送审批', inputSchema: { type: 'object', required: ['sourceImage', 'targetProject', 'targetName', 'targetTag', 'environmentId'] } },
  { name: 'deployment_apply', description: '执行已确认的迁移部署并等待验证', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'migration_status', description: '查询迁移或 Operation 当前状态', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'migration_retry', description: '在策略允许时恢复失败的迁移', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'migration_rollback', description: '提交管理员迁移回滚操作', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'workspace_register', description: '注册工作区以用于交付流水线', inputSchema: { type: 'object', required: ['projectId', 'environmentId', 'name', 'rootReference'] } },
  { name: 'delivery_create', description: '为工作区创建新的交付运行；可选 source.kind=git 从白名单仓库的完整提交 SHA 构建', inputSchema: { type: 'object', required: ['workspaceId', 'config'] } },
  { name: 'delivery_status', description: '查询交付运行当前状态', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'delivery_cancel', description: '取消进行中的交付运行', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'delivery_retry', description: '在策略允许时重试失败的交付运行', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'delivery_rollback', description: '将交付回滚到上一个已验证版本', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'environment_status', description: '查询应用环境当前状态', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'environment_restart', description: '重启应用环境到已验证版本', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'environment_stop', description: '停止应用环境', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'environment_start', description: '启动应用环境', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'environment_logs', description: '获取应用环境日志', inputSchema: { type: 'object', required: ['id'] } },
  { name: 'environment_access_get', description: '获取当前用户可见的应用环境及授权状态', inputSchema: { type: 'object', required: [] } },
  { name: 'environment_access_request', description: '为指定应用环境提交公网 Exposure 访问申请', inputSchema: { type: 'object', required: ['id', 'publicHost'] } },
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

/**
 * Agent access key (AK/SK) signing, matching services/agentKeys.ts:
 *   stringToSign = [METHOD, path-with-query, sha256hex(bodyBytes or ''), timestamp, nonce].join('\n')
 *   signature    = hex(HMAC-SHA256(secretKey, stringToSign))
 * The secret key never travels; only this signature does.
 */
export function agentKeySignatureHeaders({ accessKeyId, secretKey, method, url, body }) {
  const target = new URL(url);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomUUID();
  const bodyBytes = body === undefined ? '' : JSON.stringify(body);
  const bodySha256Hex = createHash('sha256').update(bodyBytes).digest('hex');
  const stringToSign = [method.toUpperCase(), `${target.pathname}${target.search}`, bodySha256Hex, timestamp, nonce].join('\n');
  const signature = createHmac('sha256', secretKey).update(stringToSign).digest('hex');
  return {
    'X-TAK-Key': accessKeyId,
    'X-TAK-Timestamp': timestamp,
    'X-TAK-Nonce': nonce,
    'X-TAK-Signature': signature,
  };
}

export async function callApi({ baseUrl, token, accessKeyId, secretKey, path, method = 'GET', body, idempotencyKey }) {
  let response;
  const normalizedBase = baseUrl.replace(/\/$/, '');
  const normalizedPath = normalizedBase.endsWith('/api') && path.startsWith('/api/') ? path.slice(4) : path;
  const url = `${normalizedBase}${normalizedPath}`;
  const signed = Boolean(accessKeyId && secretKey);
  const headers = {
    'Content-Type': 'application/json',
    'Idempotency-Key': idempotencyKey || randomUUID(),
    ...(signed
      ? agentKeySignatureHeaders({ accessKeyId, secretKey, method, url, body })
      : { Authorization: `Bearer ${token}` }),
  };
  try {
    response = await fetch(url, {
      method,
      headers,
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
      // A stable code from the server says why the request was refused.
      code: typeof payload.code === 'string' ? payload.code : 'upstream_error',
      status: response.status,
      details: payload.data,
    });
  }
  return sanitizeForTransport(payload.data);
}
