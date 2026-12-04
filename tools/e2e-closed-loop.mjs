#!/usr/bin/env node

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const apiBase = process.env.E2E_API_BASE || 'http://127.0.0.1:3001/api';
const adminEmail = process.env.E2E_ADMIN_EMAIL || 'zhangsan@company.com';
const adminPassword = process.env.E2E_ADMIN_PASSWORD || 'demo123';
const developerEmail = process.env.E2E_DEVELOPER_EMAIL || 'lisi@company.com';
const developerPassword = process.env.E2E_DEVELOPER_PASSWORD || 'demo123';
const sourceImage = process.env.E2E_SOURCE_IMAGE || 'nginx:latest';
const invitePassword = process.env.E2E_INVITE_PASSWORD || 'Inv1te@12345678';
const reportPathRaw =
  process.env.E2E_CLOSED_LOOP_REPORT_PATH || '.runtime/reports/closed-loop-latest.json';
const markdownReportPathRaw =
  process.env.E2E_CLOSED_LOOP_REPORT_MD || '.runtime/reports/closed-loop-latest.md';
const skipImagePushApproval = String(process.env.E2E_SKIP_IMAGE_PUSH_APPROVAL || '').toLowerCase() === 'true';
const skipHarborDependentSteps = String(process.env.E2E_SKIP_HARBOR_DEPENDENT_STEPS || '').toLowerCase() === 'true';
const keepResources = String(process.env.E2E_KEEP_RESOURCES || '').toLowerCase() === 'true';
const strictReleaseFlow = String(process.env.E2E_STRICT_RELEASE_FLOW || '').toLowerCase() === 'true';
const cleanupEnvironmentBindings = String(process.env.E2E_CLEANUP_ENV_BINDINGS || '').toLowerCase() === 'true';

const runId = Date.now().toString().slice(-6);
const summary = [];
const createdEnvironmentIds = [];
let createdDeploymentId = '';
let pushedImageV1 = '';
let pushedImageV2 = '';

const machineBindings = parseMachineBindings(
  process.env.E2E_MACHINE_BINDINGS,
  runId
);

function parseMachineBindings(raw, id) {
  if (!raw) {
    return [
      {
        owner: 'admin',
        deviceName: `agent-admin-${id}`,
        ipAddress: '192.168.8.201',
      },
      {
        owner: 'developer',
        deviceName: `agent-dev-${id}`,
        ipAddress: '192.168.8.202',
      },
    ];
  }

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error('E2E_MACHINE_BINDINGS must be a non-empty JSON array');
    }
    return parsed.map((item, idx) => ({
      owner: item.owner === 'admin' ? 'admin' : 'developer',
      deviceName: String(item.deviceName || `agent-${idx + 1}-${id}`),
      ipAddress: String(item.ipAddress || `192.168.8.${210 + idx}`),
    }));
  } catch (error) {
    throw new Error(`Failed to parse E2E_MACHINE_BINDINGS: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function endpoint(path) {
  return `${apiBase}${path}`;
}

async function apiRequest(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(endpoint(path), {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = { success: false, error: `Invalid JSON response from ${path}` };
  }

  if (!response.ok || !payload?.success) {
    const verificationDetail = payload?.data?.verification?.detail;
    const precheckDetails = Array.isArray(payload?.data?.precheck?.checks)
      ? payload.data.precheck.checks
          .map((item) => `${item.name || item.id}:${item.status}:${item.detail}`)
          .join(' | ')
      : '';
    const detail = verificationDetail || precheckDetails || '';
    const message = payload?.error || `${method} ${path} failed with status ${response.status}`;
    throw new Error(detail ? `${message} | ${detail}` : message);
  }

  return payload.data;
}

function logStep(name, status, detail) {
  summary.push({ name, status, detail });
  const mark = status === 'passed' ? 'PASS' : status === 'warning' ? 'WARN' : 'FAIL';
  console.log(`[${mark}] ${name} - ${detail}`);
}

async function writeReport(result, errorMessage) {
  if (!reportPathRaw && !markdownReportPathRaw) {
    return;
  }

  const report = {
    generatedAt: new Date().toISOString(),
    apiBase,
    result,
    error: errorMessage || null,
    total: summary.length,
    failed: summary.filter((item) => item.status === 'failed').length,
    warning: summary.filter((item) => item.status === 'warning').length,
    machineBindings,
    steps: summary,
  };

  if (reportPathRaw) {
    const reportPath = resolve(process.cwd(), reportPathRaw);
    await mkdir(dirname(reportPath), { recursive: true });
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf-8');
    console.log(`[report] ${reportPath}`);
  }

  if (markdownReportPathRaw) {
    const markdownPath = resolve(process.cwd(), markdownReportPathRaw);
    await mkdir(dirname(markdownPath), { recursive: true });
    const markdown = [
      '# TeamWork Closed Loop Report',
      '',
      `- Generated At: ${report.generatedAt}`,
      `- API Base: ${report.apiBase}`,
      `- Result: ${report.result}`,
      `- Total: ${report.total}`,
      `- Failed: ${report.failed}`,
      `- Warning: ${report.warning}`,
      '',
      '## Steps',
      ...report.steps.map((item) => `- ${item.status.toUpperCase()}: ${item.name} => ${item.detail}`),
    ].join('\n');
    await writeFile(markdownPath, `${markdown}\n`, 'utf-8');
    console.log(`[report-md] ${markdownPath}`);
  }
}

async function login(email, password, roleName) {
  const data = await apiRequest('/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  logStep(`登录(${roleName})`, 'passed', email);
  return data.token;
}

async function run() {
  console.log(`TeamWork closed-loop start: ${new Date().toISOString()}`);
  console.log(`API Base: ${apiBase}`);

  const adminToken = await login(adminEmail, adminPassword, 'admin');
  const developerToken = await login(developerEmail, developerPassword, 'developer');
  const runtime = await apiRequest('/platform/runtime', { token: adminToken });
  logStep(
    '读取平台运行态',
    'passed',
    `harbor=${runtime?.providers?.harbor?.provider || '-'}, k8s=${runtime?.providers?.k8s?.provider || '-'}`
  );

  const projects = await apiRequest('/permissions/projects', { token: adminToken });
  if (!Array.isArray(projects) || projects.length === 0) {
    throw new Error('No team projects found');
  }
  const project = projects[0];
  const targetNamespace = project.namespaces.includes(process.env.E2E_NAMESPACE || 'default')
    ? (process.env.E2E_NAMESPACE || 'default')
    : project.namespaces[0];
  if (!targetNamespace) throw new Error('No allowed namespace for closed-loop deployment');
  logStep('读取团队项目', 'passed', `${project.name}(${project.id}), namespace=${targetNamespace}`);
  const harborEndpoint = runtime?.providers?.harbor?.endpoint || '';

  const inviteEmail = `closed-loop-${runId}@company.com`;
  const inviteResult = await apiRequest('/permissions/users', {
    method: 'POST',
    token: adminToken,
    body: {
      name: `闭环成员-${runId}`,
      email: inviteEmail,
      role: 'developer',
      projectId: project.id,
    },
  });
  logStep('管理员邀请成员', 'passed', inviteResult.email);

  if (inviteResult.inviteToken) {
    await apiRequest(`/auth/invitations/${encodeURIComponent(inviteResult.inviteToken)}`);
    await apiRequest(`/auth/invitations/${encodeURIComponent(inviteResult.inviteToken)}/accept`, {
      method: 'POST',
      body: {
        name: inviteResult.name,
        password: invitePassword,
      },
    });
    logStep('受邀成员激活账号', 'passed', inviteResult.email);
  } else {
    logStep('受邀成员激活账号', 'warning', '邀请对象为已有账号，跳过激活');
  }

  for (const binding of machineBindings) {
    const ownerToken = binding.owner === 'admin' ? adminToken : developerToken;
    const bindPkg = await apiRequest('/environments/binding-package', {
      method: 'POST',
      token: ownerToken,
      body: {
        deviceName: binding.deviceName,
      },
    });
    const bindResult = await apiRequest('/environments/bind-with-token', {
      method: 'POST',
      body: {
        token: bindPkg.token,
        deviceName: binding.deviceName,
        ipAddress: binding.ipAddress,
        associatedTools: [
          { id: 'cursor', name: 'Cursor', icon: 'Code2', version: 'latest', configured: true },
          { id: 'docker-desktop', name: 'Docker Desktop', icon: 'Container', version: 'latest', configured: true },
        ],
      },
    });
    createdEnvironmentIds.push(bindResult.environment.id);
    logStep(
      `开发机注册(${binding.owner})`,
      'passed',
      `${binding.deviceName} -> ${bindResult.environment.id}`
    );

    await apiRequest('/environments/heartbeat', {
      method: 'POST',
      body: {
        environmentId: bindResult.heartbeat.environmentId,
        token: bindResult.heartbeat.token,
        ipAddress: binding.ipAddress,
      },
    });
    logStep(
      `开发机心跳(${binding.owner})`,
      'passed',
      `${binding.deviceName} heartbeat ok`
    );
  }

  if (skipImagePushApproval) {
    logStep('镜像推送审批', 'warning', '根据 E2E_SKIP_IMAGE_PUSH_APPROVAL=true 跳过');
  } else {
    const targetName = `closed-loop-${runId}`;
    const pushWithTag = async (tag) => {
      const imageRequest = await apiRequest('/images/push-requests', {
        method: 'POST',
        token: developerToken,
        body: {
          sourceImage,
          targetProject: project.id,
          targetName,
          targetTag: tag,
          reason: `closed loop test ${tag}`,
        },
      });
      const approved = await apiRequest(`/images/push-requests/${imageRequest.id}/approve`, {
        method: 'POST',
        token: adminToken,
        body: { comment: `closed loop approve ${tag}` },
      });
      const taskId = approved?.task?.id;
      if (!taskId) {
        return {
          ok: false,
          detail: `${imageRequest.id} 审批完成但未返回任务 ID`,
          fullName: harborEndpoint ? `${harborEndpoint}/${project.name}/${targetName}:${tag}` : '',
        };
      }
      let finalTask = approved.task;
      for (let i = 0; i < 20; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        const polled = await apiRequest(`/images/push-tasks/${taskId}`, { token: adminToken });
        finalTask = polled;
        if (finalTask.status === 'succeeded' || finalTask.status === 'failed') {
          break;
        }
      }
      const fullName = finalTask?.targetImage || '';
      if (finalTask.status === 'failed') {
        return {
          ok: false,
          detail: `${imageRequest.id} -> task=${taskId}, error=${finalTask.error || '-'}`,
          fullName,
        };
      }
      return {
        ok: true,
        detail: `${imageRequest.id} -> task=${taskId}`,
        fullName,
      };
    };

    const pushV1 = await pushWithTag('v1');
    if (!pushV1.ok) {
      if (strictReleaseFlow) {
        throw new Error(`Image push task failed: ${pushV1.detail}`);
      }
      logStep('镜像推送审批(v1)', 'warning', pushV1.detail);
    } else {
      pushedImageV1 = pushV1.fullName;
      logStep('镜像推送审批(v1)', 'passed', pushV1.detail);
    }

    const pushV2 = await pushWithTag('v2');
    if (!pushV2.ok) {
      if (strictReleaseFlow) {
        throw new Error(`Image push task failed: ${pushV2.detail}`);
      }
      logStep('镜像推送审批(v2)', 'warning', pushV2.detail);
    } else {
      pushedImageV2 = pushV2.fullName;
      logStep('镜像推送审批(v2)', 'passed', pushV2.detail);
    }
  }

  const images = await apiRequest('/images', { token: adminToken });
  const preferredImage = Array.isArray(images) && pushedImageV1
    ? images.find((item) => item.fullName === pushedImageV1)
    : null;
  const image = preferredImage || (Array.isArray(images) && images[0] ? images[0] : null);
  if (!image?.fullName) {
    throw new Error('No image available for deployment test');
  }

  const deployment = await apiRequest('/deployments', {
    method: 'POST',
    token: developerToken,
    body: {
      name: `closed-loop-deploy-${runId}`,
      namespace: targetNamespace,
      projectId: project.id,
      image: image.fullName,
      replicas: 1,
      ports: [{ containerPort: 80, servicePort: 80, protocol: 'TCP' }],
      ingressEnabled: false,
      env: {},
    },
  });
  createdDeploymentId = deployment.id;
  logStep('创建部署', 'passed', `${deployment.name}(${deployment.id})`);

  await apiRequest(`/deployments/${deployment.id}/restart`, {
    method: 'POST',
    token: developerToken,
  });
  logStep('重启部署', 'passed', deployment.id);

  if (skipHarborDependentSteps) {
    logStep('发布审批流', 'warning', '根据 E2E_SKIP_HARBOR_DEPENDENT_STEPS=true 跳过');
  } else {
    const deployments = await apiRequest('/deployments', { token: adminToken });
    const current = Array.isArray(deployments)
      ? deployments.find((item) => item.id === createdDeploymentId) || deployments[0]
      : null;
    const candidate = Array.isArray(images)
      ? images.find(
          (item) =>
            item.fullName
            && item.fullName !== current?.image
            && (!harborEndpoint || item.fullName.startsWith(`${harborEndpoint}/`))
            && (!pushedImageV2 || item.fullName === pushedImageV2)
        )
      : null;
    if (current?.id && candidate?.fullName) {
      try {
        const req = await apiRequest(`/deployments/${current.id}/release-requests`, {
          method: 'POST',
          token: developerToken,
          body: {
            targetImage: candidate.fullName,
            reason: 'closed loop release',
          },
        });
        if (req?.status === 'pending') {
          await apiRequest(`/deployments/release-requests/${req.id}/approve`, {
            method: 'POST',
            token: adminToken,
            body: { comment: 'closed loop release approve' },
          });
          logStep('发布审批流', 'passed', `${req.id} approved`);
        } else {
          logStep('发布审批流', 'passed', `${req.id} auto-${req?.status || 'processed'}`);
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        if (strictReleaseFlow) {
          throw error instanceof Error ? error : new Error(detail);
        }
        logStep('发布审批流', 'warning', detail);
      }
    } else {
      logStep('发布审批流', 'warning', '无可用候选镜像，跳过审批发布');
    }
  }

  await apiRequest(`/deployments/${deployment.id}/stop`, {
    method: 'POST',
    token: developerToken,
  });
  logStep('停止部署', 'passed', deployment.id);

  if (!keepResources) {
    if (createdDeploymentId) {
      await apiRequest(`/deployments/${createdDeploymentId}`, {
        method: 'DELETE',
        token: adminToken,
      });
      logStep('清理部署', 'passed', createdDeploymentId);
    }

    if (cleanupEnvironmentBindings) {
      for (const envId of createdEnvironmentIds) {
        await apiRequest(`/environments/${envId}`, {
          method: 'DELETE',
          token: adminToken,
        });
        logStep('清理开发机绑定', 'passed', envId);
      }
    } else if (createdEnvironmentIds.length > 0) {
      logStep('保留开发机绑定', 'warning', '默认保留；如需清理请设置 E2E_CLEANUP_ENV_BINDINGS=true');
    }
  } else {
    logStep('清理资源', 'warning', '根据 E2E_KEEP_RESOURCES=true 保留本次资源');
  }
}

run()
  .then(async () => {
    const failed = summary.filter((item) => item.status === 'failed').length;
    const warned = summary.filter((item) => item.status === 'warning').length;
    console.log(`\nResult: failed=${failed}, warning=${warned}, total=${summary.length}`);
    await writeReport('passed', null);
    process.exit(failed > 0 ? 1 : 0);
  })
  .catch(async (error) => {
    const message = error instanceof Error ? error.message : String(error);
    logStep('closed-loop', 'failed', message);
    console.error(`\nClosed-loop aborted: ${message}`);
    await writeReport('failed', message);
    process.exit(1);
  });
