import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { PlatformProfile, TopologyNode } from '../types';

const harborEndpoint = process.env.HARBOR_ENDPOINT || 'harbor.company.local';
const harborPushEndpoint = process.env.HARBOR_PUSH_ENDPOINT || harborEndpoint;
const harborProjectStrategy =
  process.env.HARBOR_PROJECT_STRATEGY || '按团队项目隔离镜像仓库，并映射平台内权限范围。';
const ingressDomain = process.env.OFFICE_INGRESS_DOMAIN || 'ai-platform.office.local';
const ingressProtocol = (process.env.OFFICE_INGRESS_PROTOCOL || 'https') as 'http' | 'https';
const ingressClassName = process.env.OFFICE_INGRESS_CLASS || 'office-nginx';
const officeNetworkCidrs = process.env.OFFICE_NETWORK_CIDRS || '10.0.0.0/8,172.16.0.0/12,192.168.0.0/16';
const clusterName = process.env.K8S_CLUSTER_NAME || 'production-cluster';
const clusterVersion = process.env.K8S_CLUSTER_VERSION || 'v1.28.4';

export const platformNodes: TopologyNode[] = [
  {
    id: 'master-1',
    name: 'master-1',
    role: 'master',
    ipAddress: process.env.K8S_MASTER_IP || '10.10.0.10',
    responsibilities: ['K8s 控制面', 'Harbor 镜像库', '平台 Web/API'],
    status: 'healthy',
  },
  {
    id: 'worker-1',
    name: 'worker-1',
    role: 'worker',
    ipAddress: process.env.K8S_WORKER1_IP || '10.10.0.21',
    responsibilities: ['应用部署', '推理服务'],
    status: 'healthy',
  },
  {
    id: 'worker-2',
    name: 'worker-2',
    role: 'worker',
    ipAddress: process.env.K8S_WORKER2_IP || '10.10.0.22',
    responsibilities: ['应用部署', '训练任务'],
    status: 'healthy',
  },
  {
    id: 'worker-3',
    name: 'worker-3',
    role: 'worker',
    ipAddress: process.env.K8S_WORKER3_IP || '10.10.0.23',
    responsibilities: ['应用部署', '监控负载'],
    status: 'healthy',
  },
];

const defaultPlatformConfig: PlatformProfile = {
  name: process.env.PLATFORM_NAME || '团队级 AI 编码与发布平台',
  mode: (process.env.PLATFORM_MODE || 'air-gapped') as 'air-gapped' | 'hybrid',
  region: process.env.PLATFORM_REGION || '办公区内网',
  description:
    process.env.PLATFORM_DESCRIPTION ||
    '面向小团队的可视化 AI 应用开发、镜像发布、K8s 部署与运维平台。',
  topology: {
    controlPlane: platformNodes[0],
    workerNodes: platformNodes.slice(1),
    officeIngress: {
      domain: ingressDomain,
      protocol: ingressProtocol,
      exposure: 'office-network',
      description: '通过办公网 Ingress 暴露平台与已发布应用，不对公网开放。',
    },
  },
  registry: {
    type: 'harbor',
    endpoint: harborEndpoint,
    projectStrategy: harborProjectStrategy,
    trustMode: (process.env.HARBOR_TRUST_MODE || 'http-insecure') as 'http-insecure' | 'https-ca',
    retentionPolicy:
      process.env.HARBOR_RETENTION_POLICY || '保留最近 20 个版本，基础镜像进入公共 library 项目。',
  },
  networkPolicy: {
    workspaceClosure: true,
    outboundInternetAccess: 'disabled',
    externalDataExchange: 'blocked',
    officeAccess: '仅办公网可访问平台入口与业务 Ingress，工作区内部流量闭环。',
    notes: [
      '平台自身不主动向外部系统发送数据。',
      '应用默认仅访问集群内部服务与 Harbor。',
      '外部依赖接入需经过人工审批并做白名单登记。',
    ],
  },
  deploymentPolicy: {
    namespaceStrategy: '按团队或环境划分命名空间，如 production、staging、training。',
    ingressStrategy: '启用 Ingress 时自动生成办公网可访问域名并绑定服务端口。',
    defaultReplicaRange: [1, 5],
    defaultServiceType: 'ClusterIP',
    deliveryFlow: ['开发环境绑定', '镜像推送 Harbor', '选择镜像部署', '自动生成 K8s 配置', '监控与运维'],
  },
  supportedTools: [
    {
      name: 'VS Code',
      category: 'editor',
      status: 'ready',
      integration: '提供 Docker/Harbor 配置指引，可绑定镜像推送流程。',
    },
    {
      name: 'PyCharm',
      category: 'editor',
      status: 'ready',
      integration: '提供远程解释器与 Docker 镜像发布配置。',
    },
    {
      name: 'JupyterLab',
      category: 'notebook',
      status: 'guide-only',
      integration: '提供 Notebook 服务容器化和发布说明。',
    },
    {
      name: 'Docker Desktop',
      category: 'container',
      status: 'ready',
      integration: '自动下发 Harbor 信任与 insecure registry 配置说明。',
    },
  ],
};

export const runtimeConfig = {
  harborEndpoint,
  harborPushEndpoint,
  clusterName,
  clusterVersion,
  ingressDomain,
  ingressProtocol,
  ingressClassName,
  officeNetworkCidrs,
};

const persistenceEnabled = String(process.env.PLATFORM_CONFIG_PERSISTENCE || 'true').toLowerCase() !== 'false';
const persistenceFile = process.env.PLATFORM_CONFIG_STATE_FILE
  || join(process.cwd(), '.runtime', 'platform-config-state.json');

const restartRequiredKeys = [
  'topology.officeIngress.domain',
  'topology.officeIngress.protocol',
  'registry.endpoint',
  'registry.trustMode',
] as const;

function cloneProfile(profile: PlatformProfile): PlatformProfile {
  return JSON.parse(JSON.stringify(profile)) as PlatformProfile;
}

function toNumberArray(value: unknown): [number, number] | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const first = Number(value[0]);
  const second = Number(value[1]);
  if (!Number.isFinite(first) || !Number.isFinite(second)) return null;
  return [Math.floor(first), Math.floor(second)];
}

function normalizeNode(input: Partial<TopologyNode>, fallbackRole?: TopologyNode['role']): TopologyNode | null {
  const role = input.role === 'master' || input.role === 'worker' ? input.role : fallbackRole;
  const status =
    input.status === 'healthy' || input.status === 'warning' || input.status === 'offline'
      ? input.status
      : undefined;
  const responsibilities = Array.isArray(input.responsibilities)
    ? input.responsibilities.map((item) => String(item).trim()).filter(Boolean)
    : [];

  if (!role || !status) return null;
  const id = String(input.id || '').trim();
  const name = String(input.name || '').trim();
  const ipAddress = String(input.ipAddress || '').trim();
  if (!id || !name || !ipAddress || responsibilities.length === 0) return null;

  return {
    id,
    name,
    role,
    ipAddress,
    responsibilities,
    status,
  };
}

function loadPersistedConfig(): PlatformProfile | null {
  if (!persistenceEnabled || !existsSync(persistenceFile)) return null;
  try {
    const payload = readFileSync(persistenceFile, 'utf-8');
    const parsed = JSON.parse(payload) as PlatformProfile;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

function persistConfig(config: PlatformProfile) {
  if (!persistenceEnabled) return;
  const directory = dirname(persistenceFile);
  if (!existsSync(directory)) {
    mkdirSync(directory, { recursive: true });
  }
  const tmp = `${persistenceFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf-8');
  renameSync(tmp, persistenceFile);
}

export const platformConfig: PlatformProfile = loadPersistedConfig() || cloneProfile(defaultPlatformConfig);

export type PlatformConfigPatch = Partial<{
  name: string;
  mode: PlatformProfile['mode'];
  region: string;
  description: string;
  topology: Partial<{
    controlPlane: Partial<TopologyNode>;
    workerNodes: Array<Partial<TopologyNode>>;
    officeIngress: Partial<{
      domain: string;
      protocol: 'http' | 'https';
      exposure: 'office-network' | 'internal-only';
      description: string;
    }>;
  }>;
  registry: Partial<{
    endpoint: string;
    projectStrategy: string;
    trustMode: 'http-insecure' | 'https-ca';
    retentionPolicy: string;
  }>;
  networkPolicy: Partial<{
    workspaceClosure: boolean;
    outboundInternetAccess: 'disabled' | 'restricted' | 'enabled';
    externalDataExchange: 'blocked' | 'manual-approval' | 'allowed';
    officeAccess: string;
    notes: string[];
  }>;
  deploymentPolicy: Partial<{
    namespaceStrategy: string;
    ingressStrategy: string;
    defaultReplicaRange: [number, number];
    defaultServiceType: 'ClusterIP' | 'NodePort' | 'LoadBalancer';
    deliveryFlow: string[];
  }>;
  supportedTools: Array<{
    name: string;
    category: 'editor' | 'notebook' | 'container' | 'cli';
    status: 'ready' | 'guide-only' | 'planned';
    integration: string;
  }>;
}>;

export function getPlatformConfig(): PlatformProfile {
  return cloneProfile(platformConfig);
}

export function updatePlatformConfig(patch: PlatformConfigPatch) {
  const changedKeys: string[] = [];
  const before = cloneProfile(platformConfig);

  const setIfChanged = <T>(path: string, current: T, next: T, setter: () => void) => {
    if (JSON.stringify(current) === JSON.stringify(next)) return;
    setter();
    changedKeys.push(path);
  };

  if (typeof patch.name === 'string') {
    const value = patch.name.trim();
    if (value) {
      setIfChanged('name', platformConfig.name, value, () => {
        platformConfig.name = value;
      });
    }
  }
  if (patch.mode === 'air-gapped' || patch.mode === 'hybrid') {
    setIfChanged('mode', platformConfig.mode, patch.mode, () => {
      platformConfig.mode = patch.mode!;
    });
  }
  if (typeof patch.region === 'string') {
    const value = patch.region.trim();
    if (value) {
      setIfChanged('region', platformConfig.region, value, () => {
        platformConfig.region = value;
      });
    }
  }
  if (typeof patch.description === 'string') {
    const value = patch.description.trim();
    if (value) {
      setIfChanged('description', platformConfig.description, value, () => {
        platformConfig.description = value;
      });
    }
  }

  if (patch.topology?.officeIngress) {
    const next = patch.topology.officeIngress;
    if (typeof next.domain === 'string' && next.domain.trim()) {
      const value = next.domain.trim();
      setIfChanged('topology.officeIngress.domain', platformConfig.topology.officeIngress.domain, value, () => {
        platformConfig.topology.officeIngress.domain = value;
      });
    }
    if (next.protocol === 'http' || next.protocol === 'https') {
      setIfChanged('topology.officeIngress.protocol', platformConfig.topology.officeIngress.protocol, next.protocol, () => {
        platformConfig.topology.officeIngress.protocol = next.protocol!;
      });
    }
    if (next.exposure === 'office-network' || next.exposure === 'internal-only') {
      setIfChanged('topology.officeIngress.exposure', platformConfig.topology.officeIngress.exposure, next.exposure, () => {
        platformConfig.topology.officeIngress.exposure = next.exposure!;
      });
    }
    if (typeof next.description === 'string' && next.description.trim()) {
      const value = next.description.trim();
      setIfChanged('topology.officeIngress.description', platformConfig.topology.officeIngress.description, value, () => {
        platformConfig.topology.officeIngress.description = value;
      });
    }
  }

  if (patch.topology?.controlPlane) {
    const merged = {
      ...platformConfig.topology.controlPlane,
      ...patch.topology.controlPlane,
    };
    const normalized = normalizeNode(merged, 'master');
    if (normalized) {
      setIfChanged('topology.controlPlane', platformConfig.topology.controlPlane, normalized, () => {
        platformConfig.topology.controlPlane = normalized;
      });
    }
  }

  if (Array.isArray(patch.topology?.workerNodes)) {
    const normalizedWorkers = patch.topology.workerNodes
      .map((workerPatch, index) => {
        const current = platformConfig.topology.workerNodes[index];
        const merged = current ? { ...current, ...workerPatch } : workerPatch;
        return normalizeNode(merged, 'worker');
      })
      .filter((node): node is TopologyNode => Boolean(node));
    if (normalizedWorkers.length) {
      setIfChanged('topology.workerNodes', platformConfig.topology.workerNodes, normalizedWorkers, () => {
        platformConfig.topology.workerNodes = normalizedWorkers;
      });
    }
  }

  if (patch.registry) {
    const next = patch.registry;
    if (typeof next.endpoint === 'string' && next.endpoint.trim()) {
      const value = next.endpoint.trim();
      setIfChanged('registry.endpoint', platformConfig.registry.endpoint, value, () => {
        platformConfig.registry.endpoint = value;
      });
    }
    if (typeof next.projectStrategy === 'string' && next.projectStrategy.trim()) {
      const value = next.projectStrategy.trim();
      setIfChanged('registry.projectStrategy', platformConfig.registry.projectStrategy, value, () => {
        platformConfig.registry.projectStrategy = value;
      });
    }
    if (next.trustMode === 'http-insecure' || next.trustMode === 'https-ca') {
      setIfChanged('registry.trustMode', platformConfig.registry.trustMode, next.trustMode, () => {
        platformConfig.registry.trustMode = next.trustMode!;
      });
    }
    if (typeof next.retentionPolicy === 'string' && next.retentionPolicy.trim()) {
      const value = next.retentionPolicy.trim();
      setIfChanged('registry.retentionPolicy', platformConfig.registry.retentionPolicy, value, () => {
        platformConfig.registry.retentionPolicy = value;
      });
    }
  }

  if (patch.networkPolicy) {
    const next = patch.networkPolicy;
    if (typeof next.workspaceClosure === 'boolean') {
      setIfChanged('networkPolicy.workspaceClosure', platformConfig.networkPolicy.workspaceClosure, next.workspaceClosure, () => {
        platformConfig.networkPolicy.workspaceClosure = next.workspaceClosure!;
      });
    }
    if (next.outboundInternetAccess === 'disabled' || next.outboundInternetAccess === 'restricted' || next.outboundInternetAccess === 'enabled') {
      setIfChanged('networkPolicy.outboundInternetAccess', platformConfig.networkPolicy.outboundInternetAccess, next.outboundInternetAccess, () => {
        platformConfig.networkPolicy.outboundInternetAccess = next.outboundInternetAccess!;
      });
    }
    if (next.externalDataExchange === 'blocked' || next.externalDataExchange === 'manual-approval' || next.externalDataExchange === 'allowed') {
      setIfChanged('networkPolicy.externalDataExchange', platformConfig.networkPolicy.externalDataExchange, next.externalDataExchange, () => {
        platformConfig.networkPolicy.externalDataExchange = next.externalDataExchange!;
      });
    }
    if (typeof next.officeAccess === 'string' && next.officeAccess.trim()) {
      const value = next.officeAccess.trim();
      setIfChanged('networkPolicy.officeAccess', platformConfig.networkPolicy.officeAccess, value, () => {
        platformConfig.networkPolicy.officeAccess = value;
      });
    }
    if (Array.isArray(next.notes)) {
      const normalized = next.notes.map((note) => String(note).trim()).filter(Boolean);
      if (normalized.length) {
        setIfChanged('networkPolicy.notes', platformConfig.networkPolicy.notes, normalized, () => {
          platformConfig.networkPolicy.notes = normalized;
        });
      }
    }
  }

  if (patch.deploymentPolicy) {
    const next = patch.deploymentPolicy;
    if (typeof next.namespaceStrategy === 'string' && next.namespaceStrategy.trim()) {
      const value = next.namespaceStrategy.trim();
      setIfChanged('deploymentPolicy.namespaceStrategy', platformConfig.deploymentPolicy.namespaceStrategy, value, () => {
        platformConfig.deploymentPolicy.namespaceStrategy = value;
      });
    }
    if (typeof next.ingressStrategy === 'string' && next.ingressStrategy.trim()) {
      const value = next.ingressStrategy.trim();
      setIfChanged('deploymentPolicy.ingressStrategy', platformConfig.deploymentPolicy.ingressStrategy, value, () => {
        platformConfig.deploymentPolicy.ingressStrategy = value;
      });
    }
    const range = toNumberArray(next.defaultReplicaRange);
    if (range) {
      const normalized: [number, number] = [
        Math.max(0, Math.min(range[0], range[1])),
        Math.max(range[0], range[1]),
      ];
      setIfChanged('deploymentPolicy.defaultReplicaRange', platformConfig.deploymentPolicy.defaultReplicaRange, normalized, () => {
        platformConfig.deploymentPolicy.defaultReplicaRange = normalized;
      });
    }
    if (next.defaultServiceType === 'ClusterIP' || next.defaultServiceType === 'NodePort' || next.defaultServiceType === 'LoadBalancer') {
      setIfChanged('deploymentPolicy.defaultServiceType', platformConfig.deploymentPolicy.defaultServiceType, next.defaultServiceType, () => {
        platformConfig.deploymentPolicy.defaultServiceType = next.defaultServiceType!;
      });
    }
    if (Array.isArray(next.deliveryFlow)) {
      const normalized = next.deliveryFlow.map((step) => String(step).trim()).filter(Boolean);
      if (normalized.length) {
        setIfChanged('deploymentPolicy.deliveryFlow', platformConfig.deploymentPolicy.deliveryFlow, normalized, () => {
          platformConfig.deploymentPolicy.deliveryFlow = normalized;
        });
      }
    }
  }

  if (Array.isArray(patch.supportedTools)) {
    const normalized = patch.supportedTools
      .map((tool) => ({
        name: String(tool?.name || '').trim(),
        category: tool?.category,
        status: tool?.status,
        integration: String(tool?.integration || '').trim(),
      }))
      .filter((tool) =>
        tool.name
        && (tool.category === 'editor' || tool.category === 'notebook' || tool.category === 'container' || tool.category === 'cli')
        && (tool.status === 'ready' || tool.status === 'guide-only' || tool.status === 'planned')
        && tool.integration
      ) as PlatformProfile['supportedTools'];

    if (normalized.length) {
      setIfChanged('supportedTools', platformConfig.supportedTools, normalized, () => {
        platformConfig.supportedTools = normalized;
      });
    }
  }

  if (changedKeys.length) {
    persistConfig(platformConfig);
  }

  const restartRequired = changedKeys.some((path) => restartRequiredKeys.includes(path as (typeof restartRequiredKeys)[number]));

  return {
    before,
    after: getPlatformConfig(),
    changedKeys,
    restartRequired,
  };
}
