#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const baseUrl = process.env.E2E_BASE_URL || 'http://127.0.0.1:3001';
const apiBase = process.env.E2E_API_BASE || `${baseUrl}/api`;
const adminEmail = process.env.E2E_ADMIN_EMAIL || 'zhangsan@company.com';
const adminPassword = process.env.E2E_ADMIN_PASSWORD || 'demo123';
let namespace = process.env.E2E_NAMESPACE || 'default';
const ingressDomain = process.env.E2E_INGRESS_DOMAIN || 'ai-platform.office.local';
const enableIngress = String(process.env.E2E_ENABLE_INGRESS || 'true').toLowerCase() !== 'false';
const keepResources = String(process.env.E2E_KEEP_RESOURCES || '').toLowerCase() === 'true';
const reportPathRaw =
  process.env.E2E_REAL_CLOSED_LOOP_REPORT_PATH || '.runtime/reports/real-closed-loop-latest.json';
const reportMarkdownPathRaw =
  process.env.E2E_REAL_CLOSED_LOOP_REPORT_MD || '.runtime/reports/real-closed-loop-latest.md';

const runId = Date.now().toString().slice(-6);
const dbName = `db-${runId}`;
const appName = `app-${runId}`;
const schemaConfigMapName = `${dbName}-schema-init`;
const schemaJobName = `${dbName}-schema-job`;
const dbSecretName = `${dbName}-credentials`;
const mysqlRootPassword = randomBytes(24).toString('base64url');
const mysqlPassword = randomBytes(24).toString('base64url');
let appIngressHost = `${appName}-${namespace}.${ingressDomain}`;

const summary = [];

function endpoint(path) {
  return `${apiBase}${path}`;
}

function logStep(name, status, detail) {
  summary.push({ name, status, detail });
  const mark = status === 'passed' ? 'PASS' : status === 'warning' ? 'WARN' : 'FAIL';
  console.log(`[${mark}] ${name} - ${detail}`);
}

function buildManifestYaml() {
  const ingressYaml = enableIngress
    ? [
        '---',
        'apiVersion: networking.k8s.io/v1',
        'kind: Ingress',
        'metadata:',
        `  name: ${appName}-ingress`,
        `  namespace: ${namespace}`,
        'spec:',
        '  rules:',
        `  - host: ${appIngressHost}`,
        '    http:',
        '      paths:',
        '      - path: /',
        '        pathType: Prefix',
        '        backend:',
        '          service:',
        `            name: ${appName}`,
        '            port:',
        '              number: 8080',
      ]
    : [];

  return [
    'apiVersion: v1',
    'kind: Secret',
    'metadata:',
    `  name: ${dbSecretName}`,
    `  namespace: ${namespace}`,
    'type: Opaque',
    'stringData:',
    `  root-password: "${mysqlRootPassword}"`,
    `  password: "${mysqlPassword}"`,
    '---',
    'apiVersion: v1',
    'kind: PersistentVolumeClaim',
    'metadata:',
    `  name: ${dbName}-data`,
    `  namespace: ${namespace}`,
    'spec:',
    '  accessModes: ["ReadWriteOnce"]',
    '  resources:',
    '    requests:',
    '      storage: 10Gi',
    '---',
    'apiVersion: apps/v1',
    'kind: Deployment',
    'metadata:',
    `  name: ${dbName}`,
    `  namespace: ${namespace}`,
    'spec:',
    '  replicas: 1',
    '  selector:',
    '    matchLabels:',
    `      app: ${dbName}`,
    '  template:',
    '    metadata:',
    '      labels:',
    `        app: ${dbName}`,
    '    spec:',
    '      containers:',
    '      - name: mysql',
    '        image: mysql:8.4',
    '        ports:',
    '        - containerPort: 3306',
    '        env:',
    '        - name: MYSQL_ROOT_PASSWORD',
    '          valueFrom:',
    '            secretKeyRef:',
    `              name: ${dbSecretName}`,
    '              key: root-password',
    '        - name: MYSQL_DATABASE',
    '          value: "appdb"',
    '        - name: MYSQL_USER',
    '          value: "app"',
    '        - name: MYSQL_PASSWORD',
    '          valueFrom:',
    '            secretKeyRef:',
    `              name: ${dbSecretName}`,
    '              key: password',
    '        volumeMounts:',
    '        - name: data',
    '          mountPath: /var/lib/mysql',
    '      volumes:',
    '      - name: data',
    '        persistentVolumeClaim:',
    `          claimName: ${dbName}-data`,
    '---',
    'apiVersion: v1',
    'kind: Service',
    'metadata:',
    `  name: ${dbName}`,
    `  namespace: ${namespace}`,
    'spec:',
    '  selector:',
    `    app: ${dbName}`,
    '  ports:',
    '  - port: 3306',
    '    targetPort: 3306',
    '    protocol: TCP',
    '  type: ClusterIP',
    '---',
    'apiVersion: v1',
    'kind: ConfigMap',
    'metadata:',
    `  name: ${schemaConfigMapName}`,
    `  namespace: ${namespace}`,
    'data:',
    '  init.sql: |',
    '    CREATE TABLE IF NOT EXISTS smoke_users (',
    '      id BIGINT PRIMARY KEY AUTO_INCREMENT,',
    '      username VARCHAR(64) NOT NULL,',
    '      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP',
    '    );',
    '---',
    'apiVersion: batch/v1',
    'kind: Job',
    'metadata:',
    `  name: ${schemaJobName}`,
    `  namespace: ${namespace}`,
    'spec:',
    '  backoffLimit: 3',
    '  template:',
    '    spec:',
    '      restartPolicy: OnFailure',
    '      containers:',
    '      - name: schema-init',
    '        image: mysql:8.4',
    '        env:',
    '        - name: DB_HOST',
    `          value: "${dbName}"`,
    '        - name: DB_PORT',
    '          value: "3306"',
    '        - name: DB_NAME',
    '          value: "appdb"',
    '        - name: DB_USER',
    '          value: "app"',
    '        - name: DB_PASSWORD',
    '          valueFrom:',
    '            secretKeyRef:',
    `              name: ${dbSecretName}`,
    '              key: password',
    '        command:',
    '        - /bin/sh',
    '        - -c',
    '        - mysql -h "$DB_HOST" -P "$DB_PORT" -u"$DB_USER" -p"$DB_PASSWORD" "$DB_NAME" < /schema/init.sql',
    '        volumeMounts:',
    '        - name: schema',
    '          mountPath: /schema/init.sql',
    '          subPath: init.sql',
    '      volumes:',
    '      - name: schema',
    '        configMap:',
    `          name: ${schemaConfigMapName}`,
    '---',
    'apiVersion: apps/v1',
    'kind: Deployment',
    'metadata:',
    `  name: ${appName}`,
    `  namespace: ${namespace}`,
    'spec:',
    '  replicas: 1',
    '  selector:',
    '    matchLabels:',
    `      app: ${appName}`,
    '  template:',
    '    metadata:',
    '      labels:',
    `        app: ${appName}`,
    '    spec:',
    '      containers:',
    '      - name: app',
    '        image: nginx:1.27',
    '        ports:',
    '        - containerPort: 8080',
    '        env:',
    '        - name: DB_HOST',
    `          value: "${dbName}"`,
    '        - name: DB_PORT',
    '          value: "3306"',
    '---',
    'apiVersion: v1',
    'kind: Service',
    'metadata:',
    `  name: ${appName}`,
    `  namespace: ${namespace}`,
    'spec:',
    '  selector:',
    `    app: ${appName}`,
    '  ports:',
    '  - port: 8080',
    '    targetPort: 8080',
    '    protocol: TCP',
    '  type: ClusterIP',
    ...ingressYaml,
  ].join('\n');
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

async function deleteRunResources(token, deploymentIds, k8sIsReal) {
  if (keepResources) {
    logStep('清理导入资源', 'warning', 'E2E_KEEP_RESOURCES=true，已保留资源');
    return;
  }

  const apiErrors = [];
  for (const id of deploymentIds) {
    try {
      await apiRequest(`/deployments/${id}`, { method: 'DELETE', token });
    } catch (error) {
      apiErrors.push(error instanceof Error ? error.message : String(error));
    }
  }

  if (k8sIsReal) {
    const kubeconfig = process.env.KUBECONFIG;
    if (!kubeconfig) {
      throw new Error(`真实集群清理需要显式设置 KUBECONFIG；API 清理错误: ${apiErrors.join(' | ') || '-'}`);
    }
    const resources = [
      `ingress/${appName}-ingress`,
      `job/${schemaJobName}`,
      `deployment/${dbName}`,
      `deployment/${appName}`,
      `service/${dbName}`,
      `service/${appName}`,
      `configmap/${schemaConfigMapName}`,
      `secret/${dbSecretName}`,
      `persistentvolumeclaim/${dbName}-data`,
    ];
    if (!enableIngress) resources.shift();
    try {
      await new Promise((resolveCleanup, rejectCleanup) => {
        const child = spawn('kubectl', [
          '--kubeconfig', kubeconfig,
          '--namespace', namespace,
          'delete',
          ...resources,
          '--ignore-not-found=true',
          '--wait=true',
          '--timeout=120s',
        ], { stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
        child.on('error', rejectCleanup);
        child.on('exit', (code) => {
          if (code === 0) resolveCleanup();
          else rejectCleanup(new Error(`kubectl delete exited with code ${code}: ${stderr.trim()}`));
        });
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`真实集群资源清理失败: ${detail}; API 清理错误: ${apiErrors.join(' | ') || '-'}`);
    }
  } else if (apiErrors.length > 0) {
    throw new Error(`mock 资源清理失败: ${apiErrors.join(' | ')}`);
  }

  logStep('清理导入资源', 'passed', `deployments=${deploymentIds.length}, namespace=${namespace}, runId=${runId}`);
}

async function writeReport(result, errorMessage) {
  const report = {
    generatedAt: new Date().toISOString(),
    apiBase,
    namespace,
    runId,
    resources: {
      dbName,
      appName,
      schemaConfigMapName,
      schemaJobName,
      appIngressHost: enableIngress ? appIngressHost : null,
      keepResources,
    },
    result,
    error: errorMessage || null,
    total: summary.length,
    failed: summary.filter((item) => item.status === 'failed').length,
    warning: summary.filter((item) => item.status === 'warning').length,
    steps: summary,
  };
  const reportPath = resolve(process.cwd(), reportPathRaw);
  const markdownPath = resolve(process.cwd(), reportMarkdownPathRaw);
  await mkdir(dirname(reportPath), { recursive: true });
  await mkdir(dirname(markdownPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf-8');
  const markdown = [
    '# TeamWork Real Closed Loop',
    '',
    `- Generated At: ${report.generatedAt}`,
    `- API Base: ${apiBase}`,
    `- Namespace: ${namespace}`,
    `- Result: ${result}`,
    `- Failed: ${report.failed}`,
    `- Warning: ${report.warning}`,
    '',
    '## Steps',
    ...summary.map((item) => `- ${item.status.toUpperCase()}: ${item.name} => ${item.detail}`),
    '',
  ].join('\n');
  await writeFile(markdownPath, `${markdown}\n`, 'utf-8');
  console.log(`[report] ${reportPath}`);
  console.log(`[report-md] ${markdownPath}`);
}

async function run() {
  console.log(`TeamWork real closed-loop start: ${new Date().toISOString()}`);
  console.log(`API Base: ${apiBase}`);

  const login = await apiRequest('/auth/login', {
    method: 'POST',
    body: { email: adminEmail, password: adminPassword },
  });
  const token = login.token;
  logStep('登录管理员', 'passed', adminEmail);

  const runtime = await apiRequest('/platform/runtime', { token });
  const runtimeDetail =
    `harbor=${runtime?.providers?.harbor?.provider || '-'}, k8s=${runtime?.providers?.k8s?.provider || '-'}, `
    + `imagePush=${runtime?.providers?.imagePush?.provider || '-'}`;
  const k8sIsReal = runtime?.providers?.k8s?.provider === 'real';
  if (!k8sIsReal) {
    logStep('读取平台运行态', 'warning', `${runtimeDetail} (当前非 real，仅执行流程演练)`);
  } else {
    logStep('读取平台运行态', 'passed', runtimeDetail);
  }

  const projects = await apiRequest('/permissions/projects', { token });
  if (!Array.isArray(projects) || projects.length === 0) {
    throw new Error('No team projects found');
  }
  const project = projects[0];
  namespace = project.namespaces.includes(namespace) ? namespace : project.namespaces[0];
  if (!namespace) throw new Error('No allowed namespace for real closed-loop manifest');
  appIngressHost = `${appName}-${namespace}.${ingressDomain}`;
  logStep('读取团队项目', 'passed', `${project.name} (${project.id}), namespace=${namespace}`);

  const manifest = buildManifestYaml();
  const deploymentIds = [];
  let importAttempted = false;
  try {
    const validation = await apiRequest('/deployments/import-manifest/validate', {
      method: 'POST',
      token,
      body: { manifest, projectId: project.id },
    });
    if (!validation.valid) {
      const reasons = Array.isArray(validation.skipped)
        ? validation.skipped.map((item) => `${item.kind}/${item.name}:${item.reason}`).join(' | ')
        : '';
      throw new Error(`manifest validate failed: skipped=${validation.skipped?.length || 0} ${reasons}`);
    }
    logStep('编排预检', 'passed', `parsed=${validation.parsedDocuments}, applicable=${validation.applicableDocuments}`);

    importAttempted = true;
    const imported = await apiRequest('/deployments/import-manifest', {
      method: 'POST',
      token,
      body: { manifest, projectId: project.id },
    });
    const appliedKinds = Array.isArray(imported.applied)
      ? imported.applied.map((item) => item.kind).join(',')
      : '';
    logStep('导入编排', 'passed', `applied=${imported.applied?.length || 0}, skipped=${imported.skipped?.length || 0}, kinds=${appliedKinds}`);

    deploymentIds.push(...(Array.isArray(imported.deployments)
      ? imported.deployments.map((item) => item.id).filter(Boolean)
      : []));
    if (!deploymentIds.length) {
      throw new Error('manifest imported but no deployments tracked');
    }

    const healthReports = await apiRequest('/deployments/health-check', {
      method: 'POST',
      token,
      body: {
        deploymentIds,
        waitForReady: true,
        timeoutMs: 120000,
        intervalMs: 3000,
      },
    });
    for (const report of Array.isArray(healthReports) ? healthReports : []) {
      const checks = (report.checks || [])
        .filter((check) => check.status !== 'passed')
        .map((check) => `${check.name}:${check.status}:${check.detail}`)
        .join(' | ');
      logStep(
        `健康检查明细(${report.deploymentName})`,
        report.level === 'healthy' ? 'passed' : 'warning',
        `${report.level}${checks ? `, ${checks}` : ', checks=passed'}`
      );
    }
    const criticalReports = Array.isArray(healthReports)
      ? healthReports.filter((item) => item.level === 'critical')
      : [];
    for (const report of criticalReports) {
      try {
        const events = await apiRequest(`/deployments/${report.deploymentId}/events`, { token });
        const detail = Array.isArray(events)
          ? events.slice(0, 5).map((event) => `${event.reason || '-'}:${event.message || event.detail || '-'}`).join(' | ')
          : '-';
        logStep(`失败部署事件(${report.deploymentName})`, 'warning', detail || '无事件');
      } catch (error) {
        logStep(`失败部署事件(${report.deploymentName})`, 'warning', error instanceof Error ? error.message : String(error));
      }
    }
    const critical = criticalReports.length;
    const warning = Array.isArray(healthReports)
      ? healthReports.filter((item) => item.level === 'warning').length
      : 0;
    if (critical > 0 && k8sIsReal) {
      throw new Error(`health-check critical=${critical}`);
    }
    const healthStatus = critical > 0 || warning > 0 ? 'warning' : 'passed';
    const healthDetail = k8sIsReal
      ? `critical=${critical}, warning=${warning}, total=${healthReports.length}`
      : `critical=${critical}, warning=${warning}, total=${healthReports.length} (mock 演练结果，仅供流程验证)`;
    logStep('部署健康检查', healthStatus, healthDetail);
  } finally {
    if (importAttempted) {
      await deleteRunResources(token, deploymentIds, k8sIsReal);
    }
  }
}

run()
  .then(async () => {
    await writeReport('passed', null);
    process.exit(0);
  })
  .catch(async (error) => {
    const msg = error instanceof Error ? error.message : String(error);
    logStep('real-closed-loop', 'failed', msg);
    await writeReport('failed', msg);
    process.exit(1);
  });
