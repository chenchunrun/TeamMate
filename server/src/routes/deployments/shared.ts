import { AuthRequest } from '../../middleware/auth';
import { canAccessProject, resolveDeploymentProject } from '../../services/accessControl';
import type { AuthUser } from '../../types';
import { runtimeConfig } from '../../config/platform';
import type { Response } from 'express';
import type { ApiResponse, Deployment } from '../../types';

export function requireAdminAction(req: AuthRequest, res: Response): boolean {
  if (req.user?.role !== 'admin') {
    res.status(403).json({
      success: false,
      error: 'Insufficient permissions',
    } as ApiResponse);
    return false;
  }
  return true;
}

export function deploymentAudience(deployment: Deployment | undefined) {
  const project = deployment ? resolveDeploymentProject(deployment) : undefined;
  return project ? { projectId: project.id } : { adminOnly: true };
}

export function canReadDeployment(user: AuthUser | undefined, deployment: Deployment): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const project = resolveDeploymentProject(deployment);
  return Boolean(project && canAccessProject(user, project.id, 'read'));
}

export function canWriteDeployment(user: AuthUser | undefined, deployment: Deployment): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const project = resolveDeploymentProject(deployment);
  return Boolean(project && canAccessProject(user, project.id, 'write'));
}

export function sanitizeDeploymentForResponse(deployment: Deployment): Deployment {
  const env = { ...(deployment.env || {}) };
  const envSecrets = [...(deployment.envSecrets || [])];
  const sensitiveKeys: Array<[string, string]> = [
    ['DB_PASSWORD', 'db-password'],
    ['MYSQL_PASSWORD', 'password'],
    ['MYSQL_ROOT_PASSWORD', 'root-password'],
    ['POSTGRES_PASSWORD', 'password'],
    ['REDIS_PASSWORD', 'redis-password'],
  ];

  for (const [envName, secretKey] of sensitiveKeys) {
    if (!(envName in env)) {
      continue;
    }
    if (!envSecrets.some((item) => item.envName === envName)) {
      envSecrets.push({
        envName,
        secretName: `${deployment.name}-credentials`,
        secretKey,
      });
    }
    delete env[envName];
  }

  return {
    ...deployment,
    env,
    envSecrets,
  };
}

export function normalizeDnsLabel(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 63);
}

export function buildOfficeIngressHost(name: string, namespace: string) {
  const safeName = normalizeDnsLabel(name);
  const safeNamespace = normalizeDnsLabel(namespace);
  const prefix = [safeName, safeNamespace].filter(Boolean).join('-');
  const hostPrefix = prefix || 'app';
  return `${hostPrefix}.${runtimeConfig.ingressDomain}`;
}

export function isValidHostname(value: string) {
  if (!value || value.length > 253) {
    return false;
  }
  if (value.includes('/') || value.includes(':') || value.includes(' ')) {
    return false;
  }
  const labels = value.split('.');
  if (labels.some((label) => label.length === 0 || label.length > 63)) {
    return false;
  }
  return labels.every((label) => /^[a-z0-9-]+$/i.test(label) && !label.startsWith('-') && !label.endsWith('-'));
}

export function isOfficeIngressHost(value: string) {
  return value === runtimeConfig.ingressDomain || value.endsWith(`.${runtimeConfig.ingressDomain}`);
}

export function isValidIPv4(value: string) {
  const segments = value.split('.');
  if (segments.length !== 4) return false;
  return segments.every((segment) => {
    if (!/^\d+$/.test(segment)) return false;
    const num = Number(segment);
    return Number.isInteger(num) && num >= 0 && num <= 255;
  });
}

export function isPrivateIPv4(value: string) {
  if (!isValidIPv4(value)) return false;
  const [a, b] = value.split('.').map((item) => Number(item));
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function isValidK8sName(value: string) {
  return /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(value) && value.length <= 63;
}

export function isValidStorageSize(value: string) {
  return /^[1-9]\d*(Ei|Pi|Ti|Gi|Mi|Ki)$/.test(value);
}
