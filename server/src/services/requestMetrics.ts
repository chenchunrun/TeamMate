import type { Request, Response, NextFunction } from 'express';

type RequestMetricEntry = {
  method: string;
  route: string;
  count: number;
  errorCount: number;
  lastStatus: number;
  lastDurationMs: number;
  avgDurationMs: number;
  maxDurationMs: number;
  lastSeenAt: string;
};

type RequestMetricsSnapshot = {
  collectedAt: string;
  totalRequests: number;
  totalErrors: number;
  routeCount: number;
  items: RequestMetricEntry[];
};

class RequestMetricsService {
  private readonly metrics = new Map<string, RequestMetricEntry>();
  private readonly maxRoutes: number;

  constructor() {
    const raw = Number(process.env.REQUEST_METRICS_MAX_ROUTES || '200');
    this.maxRoutes = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 200;
  }

  middleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      const startedAt = process.hrtime.bigint();
      res.on('finish', () => {
        const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
        this.record(req, res.statusCode, durationMs);
      });
      next();
    };
  }

  private resolveRoute(req: Request) {
    if (req.route?.path) {
      const base = req.baseUrl || '';
      return `${req.method.toUpperCase()} ${base}${req.route.path}`;
    }
    return `${req.method.toUpperCase()} ${req.baseUrl || ''}${req.path || req.url}`;
  }

  private record(req: Request, statusCode: number, durationMs: number) {
    const route = this.resolveRoute(req);
    const current = this.metrics.get(route);
    const rounded = Math.round(durationMs * 100) / 100;

    if (!current) {
      if (this.metrics.size >= this.maxRoutes) {
        const oldest = Array.from(this.metrics.entries()).sort(
          (left, right) => new Date(left[1].lastSeenAt).getTime() - new Date(right[1].lastSeenAt).getTime()
        )[0]?.[0];
        if (oldest) {
          this.metrics.delete(oldest);
        }
      }

      this.metrics.set(route, {
        method: req.method.toUpperCase(),
        route,
        count: 1,
        errorCount: statusCode >= 500 ? 1 : 0,
        lastStatus: statusCode,
        lastDurationMs: rounded,
        avgDurationMs: rounded,
        maxDurationMs: rounded,
        lastSeenAt: new Date().toISOString(),
      });
      return;
    }

    current.count += 1;
    if (statusCode >= 500) {
      current.errorCount += 1;
    }
    current.lastStatus = statusCode;
    current.lastDurationMs = rounded;
    current.avgDurationMs = Math.round((((current.avgDurationMs * (current.count - 1)) + rounded) / current.count) * 100) / 100;
    current.maxDurationMs = Math.max(current.maxDurationMs, rounded);
    current.lastSeenAt = new Date().toISOString();
  }

  getSnapshot(limit = 50): RequestMetricsSnapshot {
    const items = Array.from(this.metrics.values())
      .sort((left, right) => new Date(right.lastSeenAt).getTime() - new Date(left.lastSeenAt).getTime())
      .slice(0, limit);

    const totalRequests = items.reduce((sum, item) => sum + item.count, 0);
    const totalErrors = items.reduce((sum, item) => sum + item.errorCount, 0);

    return {
      collectedAt: new Date().toISOString(),
      totalRequests,
      totalErrors,
      routeCount: this.metrics.size,
      items,
    };
  }
}

export const requestMetricsService = new RequestMetricsService();
export type { RequestMetricsSnapshot, RequestMetricEntry };
