import { v4 as uuidv4 } from 'uuid';
import { platformConfig, runtimeConfig } from '../config/platform';
import { store } from './store';
import type {
  DevEnvironment,
  DevEnvironmentBindingPackage,
  DevEnvironmentBindingResult,
  DevEnvironmentHeartbeatDiagnosticReport,
  DevEnvironmentHeartbeatGuide,
} from '../types';

interface BindingSession {
  id: string;
  token: string;
  userId: string;
  userName: string;
  deviceName: string;
  createdAt: string;
  expiresAt: string;
  consumedAt?: string;
}

class EnvironmentBindingService {
  private readonly sessions = new Map<string, BindingSession>();
  private readonly heartbeatTokens = new Map<string, string>();

  private deriveWsEndpoint(apiBaseUrl: string) {
    try {
      const parsed = new URL(apiBaseUrl);
      const protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${protocol}//${parsed.host}`;
    } catch {
      return '';
    }
  }

  private getOrCreateHeartbeatToken(environmentId: string) {
    const existingToken = this.heartbeatTokens.get(environmentId);
    if (existingToken) {
      return existingToken;
    }

    const token = uuidv4();
    this.heartbeatTokens.set(environmentId, token);
    return token;
  }

  private buildHeartbeatCommandProfiles(input: {
    endpoint: string;
    wsEndpoint: string;
    environmentId: string;
    token: string;
    intervalSeconds: number;
  }) {
    const baseArgs = [
      `--endpoint "${input.endpoint}"`,
      `--ws-endpoint "${input.wsEndpoint}"`,
      `--environment-id "${input.environmentId}"`,
      `--token "${input.token}"`,
      '--transport auto',
      `--interval ${input.intervalSeconds}`,
    ];

    return {
      linux: ['node tools/workstation-agent.mjs', ...baseArgs].join(' '),
      macos: ['node tools/workstation-agent.mjs', ...baseArgs].join(' '),
      windowsPowerShell: ['node .\\tools\\workstation-agent.mjs', ...baseArgs].join(' '),
      windowsCmd: ['node .\\tools\\workstation-agent.mjs', ...baseArgs].join(' '),
    };
  }

  private buildDockerTrustProfiles(harborEndpoint: string) {
    const dockerDaemonConfig = `{
  "insecure-registries": ["${harborEndpoint}"]
}`;
    const windowsDockerConfigPath = '$env:ProgramData\\Docker\\config\\daemon.json';

    return {
      dockerDaemonConfig,
      profiles: {
        linux: [
          'sudo mkdir -p /etc/docker',
          `cat <<'EOF' | sudo tee /etc/docker/daemon.json >/dev/null`,
          dockerDaemonConfig,
          'EOF',
          'sudo systemctl restart docker || true',
        ].join('\n'),
        macos: [
          'mkdir -p ~/.docker',
          `cat <<'EOF' > ~/.docker/daemon.json`,
          dockerDaemonConfig,
          'EOF',
          'echo "请重启 Docker Desktop 使配置生效"',
        ].join('\n'),
        windowsPowerShell: [
          `$configPath = "${windowsDockerConfigPath}"`,
          '$configDir = Split-Path $configPath -Parent',
          'New-Item -ItemType Directory -Force -Path $configDir | Out-Null',
          `$json = @'\n${dockerDaemonConfig}\n'@`,
          'Set-Content -Path $configPath -Value $json -Encoding UTF8',
          'Restart-Service com.docker.service -ErrorAction SilentlyContinue',
        ].join('\n'),
        windowsCmd: [
          `powershell -NoProfile -Command "$configPath = '$env:ProgramData\\Docker\\config\\daemon.json'; $configDir = Split-Path $configPath -Parent; New-Item -ItemType Directory -Force -Path $configDir | Out-Null; $json = '{\\"insecure-registries\\": [\\"${harborEndpoint}\\"]}'; Set-Content -Path $configPath -Value $json -Encoding UTF8; Restart-Service com.docker.service -ErrorAction SilentlyContinue"`,
        ].join('\n'),
      },
    };
  }

  createBindingPackage(input: {
    userId: string;
    userName: string;
    deviceName: string;
    apiBaseUrl: string;
  }): DevEnvironmentBindingPackage {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 1000 * 60 * 30).toISOString();
    const session: BindingSession = {
      id: uuidv4(),
      token: uuidv4(),
      userId: input.userId,
      userName: input.userName,
      deviceName: input.deviceName,
      createdAt: now.toISOString(),
      expiresAt,
    };

    this.sessions.set(session.token, session);

    const dockerTrustProfiles = this.buildDockerTrustProfiles(runtimeConfig.harborEndpoint);
    const dockerDaemonConfig = dockerTrustProfiles.dockerDaemonConfig;
    const heartbeatEndpoint = `${input.apiBaseUrl}/environments/heartbeat`;
    const heartbeatWsEndpoint = this.deriveWsEndpoint(input.apiBaseUrl);
    const harborLoginCommand = `docker login ${runtimeConfig.harborEndpoint} -u <your-username>`;
    const activationCommandProfiles = {
      linux: `curl -X POST ${input.apiBaseUrl}/environments/bind-with-token -H "Content-Type: application/json" -d '{"token":"${session.token}","deviceName":"${input.deviceName}","ipAddress":"<your-ip-address>"}'`,
      macos: `curl -X POST ${input.apiBaseUrl}/environments/bind-with-token -H "Content-Type: application/json" -d '{"token":"${session.token}","deviceName":"${input.deviceName}","ipAddress":"<your-ip-address>"}'`,
      windowsPowerShell: `Invoke-RestMethod -Uri "${input.apiBaseUrl}/environments/bind-with-token" -Method Post -ContentType "application/json" -Body '{"token":"${session.token}","deviceName":"${input.deviceName}","ipAddress":"<your-ip-address>"}'`,
      windowsCmd: `curl -X POST ${input.apiBaseUrl}/environments/bind-with-token -H "Content-Type: application/json" -d "{\\"token\\":\\"${session.token}\\",\\"deviceName\\":\\"${input.deviceName}\\",\\"ipAddress\\":\\"<your-ip-address>\\"}"`,
    };
    const activationCommand = activationCommandProfiles.linux;
    const agentCommandTemplateProfiles = this.buildHeartbeatCommandProfiles({
      endpoint: heartbeatEndpoint,
      wsEndpoint: heartbeatWsEndpoint,
      environmentId: '<environment-id-from-bind-response>',
      token: '<heartbeat-token-from-bind-response>',
      intervalSeconds: 60,
    });
    const agentCommandTemplate = agentCommandTemplateProfiles.linux;
    const installScriptProfiles = {
      linux: [
        'set -e',
        dockerTrustProfiles.profiles.linux,
        harborLoginCommand,
        activationCommandProfiles.linux,
        `echo "After bind response, start agent: ${agentCommandTemplateProfiles.linux}"`,
      ].join('\n'),
      macos: [
        'set -e',
        dockerTrustProfiles.profiles.macos,
        harborLoginCommand,
        activationCommandProfiles.macos,
        `echo "After bind response, start agent: ${agentCommandTemplateProfiles.macos}"`,
      ].join('\n'),
      windowsPowerShell: [
        '$ErrorActionPreference = "Stop"',
        dockerTrustProfiles.profiles.windowsPowerShell,
        harborLoginCommand,
        activationCommandProfiles.windowsPowerShell,
        `Write-Host "After bind response, start agent: ${agentCommandTemplateProfiles.windowsPowerShell}"`,
      ].join('\n'),
      windowsCmd: [
        dockerTrustProfiles.profiles.windowsCmd,
        harborLoginCommand,
        activationCommandProfiles.windowsCmd,
        `echo After bind response, start agent: ${agentCommandTemplateProfiles.windowsCmd}`,
      ].join('\n'),
    };
    const installScript = installScriptProfiles.linux;

    return {
      sessionId: session.id,
      token: session.token,
      deviceName: input.deviceName,
      harborEndpoint: runtimeConfig.harborEndpoint,
      harborProjectStrategy: platformConfig.registry.projectStrategy,
      expiresAt,
      dockerDaemonConfig,
      harborLoginCommand,
      activationCommand,
      installScript,
      heartbeatEndpoint,
      heartbeatWsEndpoint,
      agentCommandTemplate,
      dockerTrustConfigProfiles: dockerTrustProfiles.profiles,
      activationCommandProfiles,
      installScriptProfiles,
      agentCommandTemplateProfiles,
    };
  }

  bindWithToken(input: {
    token: string;
    deviceName: string;
    ipAddress: string;
    apiBaseUrl: string;
    associatedTools?: DevEnvironment['associatedTools'];
  }): DevEnvironmentBindingResult {
    const session = this.sessions.get(input.token);
    if (!session) {
      throw new Error('Binding token not found');
    }

    if (session.consumedAt) {
      throw new Error('Binding token already used');
    }

    if (new Date(session.expiresAt).getTime() < Date.now()) {
      throw new Error('Binding token expired');
    }

    const environment = store.createDevEnvironment({
      userId: session.userId,
      deviceName: input.deviceName || session.deviceName,
      ipAddress: input.ipAddress,
      dockerConfigured: true,
      harborTrusted: true,
      associatedTools: input.associatedTools || [],
    });
    const heartbeatToken = this.getOrCreateHeartbeatToken(environment.id);
    const heartbeatEndpoint = `${input.apiBaseUrl}/environments/heartbeat`;
    const heartbeatWsEndpoint = this.deriveWsEndpoint(input.apiBaseUrl);
    const commandProfiles = this.buildHeartbeatCommandProfiles({
      endpoint: heartbeatEndpoint,
      wsEndpoint: heartbeatWsEndpoint,
      environmentId: environment.id,
      token: heartbeatToken,
      intervalSeconds: 60,
    });

    session.consumedAt = new Date().toISOString();

    store.addActivityLog({
      userId: session.userId,
      userName: session.userName,
      action: '绑定环境',
      resource: '环境',
      resourceId: environment.id,
      details: `通过绑定令牌注册开发环境 ${environment.deviceName}`,
      type: 'success',
    });

    return {
      environment,
      heartbeat: {
        environmentId: environment.id,
        endpoint: heartbeatEndpoint,
        wsEndpoint: heartbeatWsEndpoint,
        token: heartbeatToken,
        intervalSeconds: 60,
        agentCommand: commandProfiles.linux,
      },
    };
  }

  unbindEnvironment(environmentId: string): DevEnvironment | undefined {
    const removed = store.deleteDevEnvironment(environmentId);
    if (!removed) {
      return undefined;
    }

    this.heartbeatTokens.delete(environmentId);
    return removed;
  }

  heartbeat(input: {
    environmentId: string;
    token: string;
    ipAddress?: string;
    transport?: 'http' | 'ws';
    clientType?: string;
    userAgent?: string;
  }): DevEnvironment {
    const expectedToken = this.heartbeatTokens.get(input.environmentId);
    if (!expectedToken || expectedToken !== input.token) {
      throw new Error('Invalid heartbeat token');
    }

    const environment = store.updateDevEnvironment(input.environmentId, {
      lastConnected: new Date().toISOString(),
      status: 'online',
      ...(input.ipAddress ? { ipAddress: input.ipAddress } : {}),
      ...(input.transport ? { lastHeartbeatTransport: input.transport } : {}),
      ...(input.clientType ? { lastHeartbeatClientType: input.clientType } : {}),
      ...(input.userAgent ? { lastHeartbeatUserAgent: input.userAgent } : {}),
    });

    if (!environment) {
      throw new Error('Environment not found');
    }

    return environment;
  }

  heartbeatViaSession(input: {
    environmentId: string;
    token: string;
    ipAddress?: string;
    clientType?: string;
    userAgent?: string;
  }): DevEnvironment {
    return this.heartbeat({
      ...input,
      transport: 'ws',
    });
  }

  getHeartbeatGuide(input: { environmentId: string; apiBaseUrl: string }): DevEnvironmentHeartbeatGuide {
    const environment = store.getDevEnvironmentById(input.environmentId);
    if (!environment) {
      throw new Error('Environment not found');
    }

    const token = this.getOrCreateHeartbeatToken(environment.id);
    const endpoint = `${input.apiBaseUrl}/environments/heartbeat`;
    const wsEndpoint = this.deriveWsEndpoint(input.apiBaseUrl);
    const commandProfiles = this.buildHeartbeatCommandProfiles({
      endpoint,
      wsEndpoint,
      environmentId: environment.id,
      token,
      intervalSeconds: 60,
    });

    return {
      environmentId: environment.id,
      endpoint,
      wsEndpoint,
      token,
      intervalSeconds: 60,
      agentCommand: commandProfiles.linux,
      commandProfiles,
    };
  }

  runHeartbeatDiagnostics(input: {
    environmentId: string;
    apiBaseUrl: string;
  }): DevEnvironmentHeartbeatDiagnosticReport {
    const environment = store.getDevEnvironmentById(input.environmentId);
    if (!environment) {
      throw new Error('Environment not found');
    }

    const guide = this.getHeartbeatGuide({
      environmentId: environment.id,
      apiBaseUrl: input.apiBaseUrl,
    });
    const now = Date.now();
    const lastConnectedAt = new Date(environment.lastConnected).getTime();
    const minutesSinceLastHeartbeat = Number.isFinite(lastConnectedAt)
      ? Math.floor((now - lastConnectedAt) / (1000 * 60))
      : Number.NaN;

    const checks = [
      {
        id: 'docker-configured',
        name: 'Docker 配置状态',
        status: environment.dockerConfigured ? ('passed' as const) : ('failed' as const),
        detail: environment.dockerConfigured ? 'Docker 已配置' : 'Docker 尚未配置',
      },
      {
        id: 'harbor-trusted',
        name: 'Harbor 信任状态',
        status: environment.harborTrusted ? ('passed' as const) : ('warning' as const),
        detail: environment.harborTrusted ? 'Harbor 证书信任正常' : 'Harbor 信任未完成，可能影响镜像拉取',
      },
      {
        id: 'heartbeat-token',
        name: '心跳 Token 可用性',
        status: guide.token ? ('passed' as const) : ('failed' as const),
        detail: guide.token ? '已生成可用心跳 Token' : '未生成心跳 Token',
      },
      {
        id: 'last-heartbeat',
        name: '最近心跳时效',
        status:
          Number.isFinite(minutesSinceLastHeartbeat) && minutesSinceLastHeartbeat <= 5
            ? ('passed' as const)
            : Number.isFinite(minutesSinceLastHeartbeat) && minutesSinceLastHeartbeat <= 15
            ? ('warning' as const)
            : ('failed' as const),
        detail: Number.isFinite(minutesSinceLastHeartbeat)
          ? `距离最近心跳 ${minutesSinceLastHeartbeat} 分钟`
          : '无法解析最近心跳时间',
        recommendedCommand: guide.commandProfiles.linux,
      },
      {
        id: 'endpoint-format',
        name: '心跳接口地址检查',
        status: guide.endpoint.startsWith('http') ? ('passed' as const) : ('failed' as const),
        detail: guide.endpoint.startsWith('http')
          ? `接口地址有效: ${guide.endpoint}`
          : `接口地址异常: ${guide.endpoint}`,
        recommendedCommand: `curl -i "${guide.endpoint}" -H "Content-Type: application/json" -d '{"environmentId":"${guide.environmentId}","token":"${guide.token}"}'`,
      },
    ];

    const summary = checks.reduce(
      (acc, item) => {
        if (item.status === 'passed') acc.passed += 1;
        if (item.status === 'warning') acc.warning += 1;
        if (item.status === 'failed') acc.failed += 1;
        return acc;
      },
      { passed: 0, warning: 0, failed: 0 }
    );

    return {
      environmentId: environment.id,
      executedAt: new Date().toISOString(),
      summary,
      checks,
    };
  }
}

export const environmentBindingService = new EnvironmentBindingService();
