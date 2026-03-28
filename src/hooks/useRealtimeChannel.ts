import { useEffect, useMemo, useRef, useState } from 'react';

type RealtimeStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

type RealtimeMessage<TPayload> = {
  channel: string;
  data: TPayload;
  timestamp?: string;
};

function resolveWebSocketUrl() {
  const explicit = import.meta.env.VITE_WS_URL;
  if (explicit) {
    return explicit;
  }

  const apiBase = import.meta.env.VITE_API_BASE_URL;
  if (apiBase && /^https?:\/\//.test(apiBase)) {
    return apiBase.replace(/^http/, 'ws').replace(/\/api\/?$/, '');
  }

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  if (import.meta.env.DEV) {
    return `${protocol}//127.0.0.1:3001`;
  }
  return `${protocol}//${window.location.host}`;
}

export function useRealtimeChannel<TPayload>(
  channel: string,
  onMessage: (message: RealtimeMessage<TPayload>) => void,
  enabled = true,
) {
  const callbackRef = useRef(onMessage);
  const reconnectTimerRef = useRef<number | null>(null);
  const attemptsRef = useRef(0);
  const [status, setStatus] = useState<RealtimeStatus>(enabled ? 'connecting' : 'disconnected');
  const socketUrl = useMemo(() => resolveWebSocketUrl(), []);

  useEffect(() => {
    callbackRef.current = onMessage;
  }, [onMessage]);

  useEffect(() => {
    if (!enabled) {
      setStatus('disconnected');
      return;
    }

    let socket: WebSocket | null = null;
    let disposed = false;

    const clearReconnectTimer = () => {
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };

    const scheduleReconnect = () => {
      if (disposed) {
        return;
      }
      clearReconnectTimer();
      attemptsRef.current += 1;
      setStatus('reconnecting');
      const delay = Math.min(1000 * (2 ** (attemptsRef.current - 1)), 10000);
      reconnectTimerRef.current = window.setTimeout(() => {
        connect();
      }, delay);
    };

    const connect = () => {
      if (disposed) {
        return;
      }
      setStatus(attemptsRef.current > 0 ? 'reconnecting' : 'connecting');
      socket = new WebSocket(socketUrl);

      socket.addEventListener('open', () => {
        if (disposed || !socket) {
          return;
        }
        attemptsRef.current = 0;
        setStatus('connected');
        socket.send(JSON.stringify({
          type: 'subscribe',
          channels: [channel],
        }));
      });

      socket.addEventListener('message', (event) => {
        try {
          const payload = JSON.parse(event.data) as RealtimeMessage<TPayload> & { type?: string };
          if (payload.channel !== channel || !('data' in payload)) {
            return;
          }
          callbackRef.current(payload);
        } catch {
          // Ignore malformed realtime payloads.
        }
      });

      socket.addEventListener('close', () => {
        if (disposed) {
          return;
        }
        scheduleReconnect();
      });

      socket.addEventListener('error', () => {
        if (disposed) {
          return;
        }
        socket?.close();
      });
    };

    connect();

    return () => {
      disposed = true;
      clearReconnectTimer();
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
          type: 'unsubscribe',
          channels: [channel],
        }));
      }
      socket?.close();
      setStatus('disconnected');
    };
  }, [channel, enabled, socketUrl]);

  return {
    status,
    connected: status === 'connected',
  };
}
