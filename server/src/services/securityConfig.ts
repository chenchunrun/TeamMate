import type { Request } from 'express';

export function validateSecurityConfiguration(env: NodeJS.ProcessEnv): void {
  if (env.NODE_ENV !== 'production') return;
  if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must contain at least 32 characters in production');
  }
  const publicBaseUrl = env.PUBLIC_BASE_URL || '';
  if (!publicBaseUrl || new URL(publicBaseUrl).protocol !== 'https:') {
    throw new Error('PUBLIC_BASE_URL must use HTTPS in production');
  }
  for (const key of ['HARBOR_API_BASE_URL', 'HARBOR_UI_BASE_URL'] as const) {
    const value = env[key];
    if (value && new URL(value).protocol !== 'https:') {
      throw new Error(`${key} must use HTTPS in production`);
    }
  }
  if (String(env.HARBOR_FAIL_OPEN || 'false').toLowerCase() === 'true') {
    throw new Error('HARBOR_FAIL_OPEN must be false in production');
  }
}

export function resolvePublicBaseUrl(req: Request): string {
  const configured = process.env.PUBLIC_BASE_URL?.trim().replace(/\/$/, '');
  return configured || `${req.protocol}://${req.get('host')}`;
}

export function resolveApiBaseUrl(req: Request): string {
  return `${resolvePublicBaseUrl(req)}/api`;
}

/**
 * Which `X-Forwarded-*` headers to believe. None unless the operator names a
 * proxy: an API reached directly then limits by the connection's address, which
 * a caller cannot choose. Behind a reverse proxy or an ingress, `TRUST_PROXY`
 * is a count of hops ("1") or the addresses to trust.
 */
export function trustProxySetting(value: string | undefined): boolean | number | string {
  const setting = (value ?? '').trim();
  if (!setting) return false;
  return /^\d+$/.test(setting) ? Number(setting) : setting;
}
