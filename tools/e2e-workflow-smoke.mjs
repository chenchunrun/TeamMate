#!/usr/bin/env node

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';

const serverRequire = createRequire(resolve(process.cwd(), 'server', 'package.json'));
serverRequire('dotenv').config({ path: resolve(process.cwd(), 'server', '.env') });

const apiBase = process.env.E2E_API_BASE || 'http://127.0.0.1:3001/api';
const adminEmail = process.env.E2E_ADMIN_EMAIL || 'zhangsan@company.com';
const adminPassword = process.env.E2E_ADMIN_PASSWORD || 'demo123';
const developerEmail = process.env.E2E_DEVELOPER_EMAIL || 'lisi@company.com';
const developerPassword = process.env.E2E_DEVELOPER_PASSWORD || 'demo123';
const invitePassword = process.env.E2E_INVITE_PASSWORD || 'Inv1te@12345678';
const strictIngress = String(process.env.E2E_STRICT_INGRESS || '').toLowerCase() === 'true';
const skipImagePushApproval = String(process.env.E2E_SKIP_IMAGE_PUSH_APPROVAL || '').toLowerCase() === 'true';
const skipHarborDependentSteps = String(process.env.E2E_SKIP_HARBOR_DEPENDENT_STEPS || '').toLowerCase() === 'true';
const reportPathRaw = process.env.E2E_REPORT_PATH || '';
const latestReportPathRaw = process.env.E2E_REPORT_LATEST_PATH || '';
const markdownReportPathRaw = process.env.E2E_REPORT_MARKDOWN_PATH || '';
const fixtureNamespace = process.env.E2E_FIXTURE_NAMESPACE || 'default';
const fixtureName = process.env.E2E_FIXTURE_NAME || 'e2e-fixture';
let runnerImageBase = process.env.E2E_RUNNER_IMAGE || 'host.docker.internal:5000/library/e2e-runner';
const cleanupE2eResources = String(process.env.E2E_CLEANUP || 'true').toLowerCase() !== 'false';

const runId = Date.now().toString().slice(-6);
const inviteEmail = `invite-e2e-${runId}@company.com`;
const summary = [];
const createdResources = {
  userId: null,
  pushRequestId: null,
  releaseRequestId: null,
  inviteAttempted: false,
  harborUserId: null,
  harborUsername: null,
  harborApiBase: null,
};
let adminTokenForCleanup = null;

async function cleanupResources() {
  if (!cleanupE2eResources || !adminTokenForCleanup) {
    return;
  }
  if (createdResources.inviteAttempted && !createdResources.userId) {
    try {
      const users = await apiRequest('/users', { token: adminTokenForCleanup });
      createdResources.userId = users.find((user) => user.email === inviteEmail)?.id || null;
    } catch (error) {
      console.log(`[WARN] 补查 e2e 用户失败: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const attempts = [];
  if (createdResources.userId) attempts.push(['e2e 用户', `/permissions/users/${createdResources.userId}`]);
  if (createdResources.pushRequestId) attempts.push(['推送审批单', `/images/push-requests/${createdResources.pushRequestId}`]);
  if (createdResources.releaseRequestId) attempts.push(['发布审批单', `/deployments/release-requests/${createdResources.releaseRequestId}`]);
  const total = attempts.length + (createdResources.harborUsername ? 1 : 0);
  if (!total) {
    return;
  }

  let removed = 0;
  for (const [label, path] of attempts) {
    try {
      await apiRequest(path, { method: 'DELETE', token: adminTokenForCleanup });
      removed += 1;
    } catch (error) {
      console.log(`[WARN] 清理${label}失败: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (createdResources.harborUsername) {
    try {
      if (!createdResources.harborUserId) {
        const result = await harborRequest('/users/search?username=' + encodeURIComponent(createdResources.harborUsername));
        createdResources.harborUserId = result.payload?.find((user) => user.username === createdResources.harborUsername)?.user_id || null;
      }
      if (!createdResources.harborUserId) throw new Error('Harbor e2e user id not found');
      await harborRequest(`/users/${createdResources.harborUserId}`, { method: 'DELETE' });
      removed += 1;
    } catch (error) {
      console.log(`[WARN] 清理 Harbor e2e 用户失败: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  logStep('清理本轮 e2e 资源', removed === total ? 'passed' : 'warning', `${removed}/${total} 已清理`);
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
    throw new Error(payload?.error || `${method} ${path} failed with status ${response.status}`);
  }

  return payload.data;
}

async function harborRequest(path, { method = 'GET', body } = {}) {
  const apiBase = createdResources.harborApiBase;
  if (!apiBase || !process.env.HARBOR_USERNAME || !process.env.HARBOR_PASSWORD) {
    throw new Error('Harbor acceptance credentials are not configured');
  }
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Basic ${Buffer.from(`${process.env.HARBOR_USERNAME}:${process.env.HARBOR_PASSWORD}`).toString('base64')}`,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!response.ok) {
    throw new Error(`Harbor ${method} ${path} failed with status ${response.status}: ${payload?.message || payload?.errors?.[0]?.message || '-'}`);
  }
  return { payload, headers: response.headers };
}

async function expectApiFailure(path, { method = 'GET', token, body } = {}) {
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

  if (response.ok && payload?.success) {
    throw new Error(`${method} ${path} expected failure but succeeded`);
  }
  return { status: response.status, payload };
}

function logStep(name, status, detail) {
  summary.push({ name, status, detail });
  const mark = status === 'passed' ? 'PASS' : status === 'warning' ? 'WARN' : 'FAIL';
  console.log(`[${mark}] ${name} - ${detail}`);
}

async function writeReport(result, errorMessage) {
  if (!reportPathRaw && !latestReportPathRaw && !markdownReportPathRaw) {
    return;
  }
  const report = {
    generatedAt: new Date().toISOString(),
    apiBase,
    strictIngress,
    result,
    error: errorMessage || null,
    total: summary.length,
    failed: summary.filter((item) => item.status === 'failed').length,
    warning: summary.filter((item) => item.status === 'warning').length,
    steps: summary,
  };
  const reportText = JSON.stringify(report, null, 2);

  if (reportPathRaw) {
    const reportPath = resolve(process.cwd(), reportPathRaw);
    await mkdir(dirname(reportPath), { recursive: true });
    await writeFile(reportPath, reportText, 'utf-8');
    console.log(`[report] ${reportPath}`);
  }

  if (latestReportPathRaw) {
    const latestReportPath = resolve(process.cwd(), latestReportPathRaw);
    await mkdir(dirname(latestReportPath), { recursive: true });
    await writeFile(latestReportPath, reportText, 'utf-8');
    console.log(`[report-latest] ${latestReportPath}`);
  }

  if (markdownReportPathRaw) {
    const markdownPath = resolve(process.cwd(), markdownReportPathRaw);
    await mkdir(dirname(markdownPath), { recursive: true });
    const markdown = [
      '# TeamWork Workflow Smoke Report',
      '',
      `- Generated At: ${report.generatedAt}`,
      `- API Base: ${report.apiBase}`,
      `- Result: ${report.result}`,
      `- Strict Ingress: ${report.strictIngress}`,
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
  logStep(`登录(${roleName})`, 'passed', `${email}`);
  return data.token;
}

async function run() {
  console.log(`TeamWork E2E workflow smoke start: ${new Date().toISOString()}`);
  console.log(`API Base: ${apiBase}`);

  const adminToken = await login(adminEmail, adminPassword, 'admin');
  const developerToken = await login(developerEmail, developerPassword, 'developer');
  adminTokenForCleanup = adminToken;
  const runtime = await apiRequest('/platform/runtime', { token: adminToken });
  const k8sProvider = runtime?.providers?.k8s?.provider || 'unknown';
  logStep('读取平台运行态', 'passed', `k8s=${k8sProvider}, ingressDomain=${runtime?.platform?.ingressDomain || '-'}`);

  const networkClosure = await apiRequest('/platform/network-closure', { token: adminToken });
  const workspaceClosure = networkClosure?.policy?.workspaceClosure === true;
  const outboundPolicy = String(networkClosure?.policy?.outboundInternetAccess || 'unknown');
  const externalExchange = String(networkClosure?.policy?.externalDataExchange || 'unknown');
  if (!workspaceClosure || outboundPolicy === 'enabled' || externalExchange === 'allowed') {
    throw new Error(
      `网络闭环策略不满足要求: workspaceClosure=${workspaceClosure}, outboundInternetAccess=${outboundPolicy}, externalDataExchange=${externalExchange}`
    );
  }
  logStep(
    '校验网络闭环策略',
    'passed',
    `workspaceClosure=${workspaceClosure}, outbound=${outboundPolicy}, externalDataExchange=${externalExchange}`
  );

  const projects = await apiRequest('/permissions/projects', { token: adminToken });
  if (!Array.isArray(projects) || projects.length === 0) {
    throw new Error('No team projects found');
  }
  const project = projects[0];
  const targetNamespace = project.namespaces.includes(fixtureNamespace)
    ? fixtureNamespace
    : project.namespaces[0];
  if (!targetNamespace) throw new Error('No allowed namespace for acceptance fixture');
  logStep('读取团队项目', 'passed', `${project.name} (${project.id}), namespace=${targetNamespace}`);

  if (runtime?.providers?.harbor?.provider === 'mock') {
    const runnerName = runnerImageBase.split('/').pop();
    runnerImageBase = `${runtime.providers.harbor.endpoint || 'host.docker.internal:5000'}/${project.harborProjectId}/${runnerName}`;
    const existingImages = await apiRequest('/images', { token: adminToken });
    for (const tag of ['v1', 'v2']) {
      const fullName = `${runnerImageBase}:${tag}`;
      if (existingImages.some((image) => image.fullName === fullName)) continue;
      let task = await apiRequest('/images/push', {
        method: 'POST',
        token: adminToken,
        body: {
          sourceImage: 'nginx:latest',
          targetProject: project.id,
          targetName: runnerName,
          targetTag: tag,
        },
      });
      for (let index = 0; index < 20 && !['succeeded', 'failed'].includes(task.status); index += 1) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 500));
        task = await apiRequest(`/images/push-tasks/${task.id}`, { token: adminToken });
      }
      if (task.status !== 'succeeded') {
        throw new Error(`Mock runner image push failed (${tag}): ${task.error || task.status}`);
      }
    }
  }

  if (runtime?.providers?.harbor?.provider === 'real') {
    createdResources.harborApiBase = runtime.providers.harbor.apiBaseUrl;
    const createdHarborUser = await harborRequest('/users', {
      method: 'POST',
      body: {
        username: inviteEmail,
        email: inviteEmail,
        realname: `联调成员-${runId}`,
        password: invitePassword,
      },
    });
    createdResources.harborUsername = inviteEmail;
    createdResources.harborUserId = createdHarborUser.headers.get('location')?.match(/\/(\d+)$/)?.[1] || null;
    logStep('准备 Harbor 测试用户', 'passed', inviteEmail);
  }

  createdResources.inviteAttempted = true;
  const inviteResult = await apiRequest('/permissions/users', {
    method: 'POST',
    token: adminToken,
    body: {
      name: `联调成员-${runId}`,
      email: inviteEmail,
      role: 'developer',
      projectId: project.id,
    },
  });
  logStep('管理员邀请成员', 'passed', `${inviteResult.email} (${inviteResult.mailMode})`);
  if (inviteResult.id) {
    createdResources.userId = inviteResult.id;
  }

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
    logStep('受邀成员激活账号', 'warning', '目标邮箱为已存在成员，本次跳过激活');
  }

  if (skipImagePushApproval) {
    logStep('开发者提交镜像推送审批', 'warning', '根据 E2E_SKIP_IMAGE_PUSH_APPROVAL=true 跳过');
    logStep('管理员审批镜像推送', 'warning', '根据 E2E_SKIP_IMAGE_PUSH_APPROVAL=true 跳过');
  } else {
    const imageRequest = await apiRequest('/images/push-requests', {
      method: 'POST',
      token: developerToken,
      body: {
        sourceImage: 'local/ai-model-server:latest',
        targetProject: project.id,
        targetName: `workflow-e2e-${runId}`,
        targetTag: 'v1.0.0',
        reason: 'workflow smoke',
      },
    });
    logStep('开发者提交镜像推送审批', 'passed', imageRequest.id);
    createdResources.pushRequestId = imageRequest.id;
    if (imageRequest.status === 'executed' || imageRequest.status === 'failed') {
      logStep('管理员审批镜像推送', 'warning', `轻审批模式自动处理: ${imageRequest.status}`);
    } else {
      const approvedPush = await apiRequest(`/images/push-requests/${imageRequest.id}/approve`, {
        method: 'POST',
        token: adminToken,
        body: { comment: 'workflow smoke approve' },
      });
      logStep('管理员审批镜像推送', 'passed', `${approvedPush.request.status} / task=${approvedPush.task.id}`);
    }
  }

  const nonOfficeIngressReject = await expectApiFailure('/deployments', {
    method: 'POST',
    token: developerToken,
    body: {
      name: `workflow-public-reject-${runId}`,
      namespace: targetNamespace,
      projectId: project.id,
      image: 'harbor.company.com/test/image:latest',
      replicas: 1,
      ports: [{ containerPort: 8080, servicePort: 80, protocol: 'TCP' }],
      ingressEnabled: true,
      ingressHost: 'public.example.com',
      env: {},
    },
  });
  if (nonOfficeIngressReject.status !== 400) {
    throw new Error(`非办公网 ingressHost 拒绝校验异常，期望 400，实际 ${nonOfficeIngressReject.status}`);
  }
  logStep('阻止公网域名 Ingress', 'passed', 'public.example.com 已被拒绝');

  const deployments = await apiRequest('/deployments', { token: adminToken });
  let fixtureDeployment = Array.isArray(deployments)
    ? deployments.find((item) => item.name === fixtureName && item.namespace === targetNamespace)
    : undefined;
  if (!fixtureDeployment) {
    fixtureDeployment = await apiRequest('/deployments', {
      method: 'POST',
      token: adminToken,
      body: {
        name: fixtureName,
        namespace: targetNamespace,
        projectId: project.id,
        image: `${runnerImageBase}:v1`,
        replicas: 1,
        ports: [{ containerPort: 8080, servicePort: 8080, protocol: 'TCP' }],
        ingressEnabled: false,
        env: {},
      },
    });
  }
  logStep('准备发布 fixture 部署', 'passed', `${fixtureDeployment.name} (${fixtureDeployment.id}) image=${fixtureDeployment.image}`);
  const deployment = fixtureDeployment;
  logStep('读取部署列表', 'passed', `${deployment.name} (${deployment.id})`);

  if (skipHarborDependentSteps) {
    logStep('开发者提交发布审批', 'warning', '根据 E2E_SKIP_HARBOR_DEPENDENT_STEPS=true 跳过');
    logStep('管理员审批发布并执行', 'warning', '根据 E2E_SKIP_HARBOR_DEPENDENT_STEPS=true 跳过');
  } else {
    const currentTag = String(deployment.image).endsWith(':v2') ? 'v2' : 'v1';
    const targetImage = `${runnerImageBase}:${currentTag === 'v1' ? 'v2' : 'v1'}`;
    const releaseRequest = await apiRequest(`/deployments/${deployment.id}/release-requests`, {
      method: 'POST',
      token: developerToken,
      body: {
        targetImage,
        reason: 'workflow smoke release request',
      },
    });
    logStep('开发者提交发布审批', 'passed', `${releaseRequest.id} -> ${targetImage}`);
    createdResources.releaseRequestId = releaseRequest.id;
    if (releaseRequest.status === 'approved' || releaseRequest.status === 'rejected') {
      logStep('管理员审批发布并执行', 'warning', `轻审批模式自动处理: ${releaseRequest.status}`);
    } else {
      const approvedRelease = await apiRequest(`/deployments/release-requests/${releaseRequest.id}/approve`, {
        method: 'POST',
        token: adminToken,
        body: { comment: 'workflow smoke approve' },
      });
      logStep('管理员审批发布并执行', 'passed', approvedRelease.request.status);
    }
  }

  const officeIngressApply = await apiRequest('/platform/office-ingress/deploy', {
    method: 'POST',
    token: adminToken,
    body: {},
  });
  logStep('下发平台办公网 Ingress', 'passed', officeIngressApply.mode || 'unknown');

  const officeIngressVerify = await apiRequest('/platform/office-ingress/verify', {
    token: adminToken,
  });
  const verifyItems = officeIngressVerify?.verification
    ? Object.values(officeIngressVerify.verification)
    : [];
  const hasFailed = verifyItems.some((item) => item?.status === 'failed');
  const hasPending = verifyItems.some((item) => item?.status === 'pending');
  const hasSkipped = verifyItems.length > 0 && verifyItems.every((item) => item?.status === 'skipped');
  const ingressMode = officeIngressVerify?.mode || 'unknown';

  if (hasFailed || hasPending) {
    throw new Error(`办公网 Ingress 校验未通过（mode=${ingressMode}）`);
  }
  if (hasSkipped && strictIngress) {
    throw new Error(`办公网 Ingress 处于跳过状态（mode=${ingressMode}），严格模式不允许`);
  }

  const ingressDetail = hasSkipped
    ? `mode=${ingressMode}, verification=skipped`
    : `mode=${ingressMode}, verification=ready`;
  logStep('校验平台办公网 Ingress', hasSkipped ? 'warning' : 'passed', ingressDetail);
}

run()
  .then(async () => {
    const failed = summary.filter((item) => item.status === 'failed').length;
    const warned = summary.filter((item) => item.status === 'warning').length;
    await cleanupResources();
    console.log('\nWorkflow summary');
    for (const item of summary) {
      console.log(`- ${item.status.toUpperCase()}: ${item.name} => ${item.detail}`);
    }
    console.log(`\nResult: failed=${failed}, warning=${warned}, total=${summary.length}`);
    await writeReport('passed', null);
    process.exit(failed > 0 ? 1 : 0);
  })
  .catch(async (error) => {
    const message = error instanceof Error ? error.message : String(error);
    logStep('workflow', 'failed', error instanceof Error ? error.message : String(error));
    await cleanupResources();
    console.error('\nWorkflow aborted');
    for (const item of summary) {
      console.error(`- ${item.status.toUpperCase()}: ${item.name} => ${item.detail}`);
    }
    await writeReport('failed', message);
    process.exit(1);
  });
