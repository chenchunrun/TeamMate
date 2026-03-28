import { useEffect, useRef, useState } from 'react';

type ServiceHealthState = {
  status: 'checking' | 'healthy' | 'offline';
  lastOkAt: string | null;
  detail: string | null;
};

const POLL_INTERVAL_MS = 15_000;
const REQUEST_TIMEOUT_MS = 4_000;

function withTimeout(url: string, init?: RequestInit) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  return fetch(url, {
    ...init,
    credentials: 'include',
    signal: controller.signal,
  }).finally(() => window.clearTimeout(timer));
}

export function useServiceHealth() {
  const [state, setState] = useState<ServiceHealthState>({
    status: 'checking',
    lastOkAt: null,
    detail: null,
  });
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    const probe = async () => {
      try {
        const response = await withTimeout('/api/health');
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const payload = (await response.json()) as { status?: string; timestamp?: string };
        if (!mountedRef.current) {
          return;
        }
        setState({
          status: 'healthy',
          lastOkAt: payload.timestamp || new Date().toISOString(),
          detail: null,
        });
      } catch (error) {
        if (!mountedRef.current) {
          return;
        }
        setState((prev) => ({
          status: 'offline',
          lastOkAt: prev.lastOkAt,
          detail: error instanceof Error ? error.message : 'unknown error',
        }));
      }
    };

    void probe();
    const timer = window.setInterval(() => {
      void probe();
    }, POLL_INTERVAL_MS);

    const handleVisible = () => {
      if (document.visibilityState === 'visible') {
        void probe();
      }
    };

    document.addEventListener('visibilitychange', handleVisible);
    window.addEventListener('focus', handleVisible);

    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisible);
      window.removeEventListener('focus', handleVisible);
    };
  }, []);

  return state;
}
