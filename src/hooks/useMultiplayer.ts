import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppUser } from '../lib/authClient';
import {
  getGuestId,
  multiplayerWsUrl,
  ROOM_CODE_RE,
  type Color,
  type OnlineChat,
  type RoomState,
} from '../lib/multiplayer';

export type ConnectionStatus = 'idle' | 'connecting' | 'online' | 'reconnecting';

export type MultiplayerTarget =
  | { kind: 'room'; code: string }
  | { kind: 'queue'; initial: number; increment: number; rated: boolean }
  | null;

export type ReceivedState = { state: RoomState; receivedAt: number };

type ServerMessage =
  | { type: 'state'; state: RoomState }
  | { type: 'chat'; color: Color; name: string; text: string; at: number }
  | { type: 'error'; message: string }
  | { type: 'queued'; position: number; rated: boolean }
  | { type: 'matched'; code: string; color: Color };

/**
 * Owns one multiplayer WebSocket at a time: a private room or the quick-match
 * queue. Reconnects automatically and re-sends the join message on reopen.
 */
export function useMultiplayer(user: AppUser | null) {
  const [target, setTarget] = useState<MultiplayerTarget>(null);
  const [received, setReceived] = useState<ReceivedState | null>(null);
  const [chats, setChats] = useState<OnlineChat[]>([]);
  const [connection, setConnection] = useState<ConnectionStatus>('idle');
  const [queue, setQueue] = useState<{ position: number; rated: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const socketRef = useRef<WebSocket | null>(null);

  const userId = user?.id ?? null;
  const userName = user?.name ?? null;

  useEffect(() => {
    if (!target) {
      setConnection('idle');
      return;
    }
    let cancelled = false;
    let socket: WebSocket | null = null;
    let timer: number | null = null;
    let retries = 0;
    const guestId = getGuestId();
    const guestName = (userName ?? 'Guest').slice(0, 24);
    const activeTarget = target;

    const connect = () => {
      if (cancelled) return;
      setConnection((current) => (current === 'online' ? 'reconnecting' : 'connecting'));
      const url =
        activeTarget.kind === 'room'
          ? multiplayerWsUrl(`/api/multiplayer/rooms/${encodeURIComponent(activeTarget.code)}/ws`)
          : multiplayerWsUrl(
              `/api/multiplayer/queue/ws?initial=${activeTarget.initial}&increment=${activeTarget.increment}&rated=${activeTarget.rated ? 1 : 0}`,
            );
      const ws = new WebSocket(url);
      socket = ws;
      socketRef.current = ws;

      ws.onopen = () => {
        if (cancelled) {
          ws.close();
          return;
        }
        retries = 0;
        ws.send(
          JSON.stringify(
            activeTarget.kind === 'room'
              ? { type: 'join', guestId, guestName }
              : { type: 'queue', guestId, guestName },
          ),
        );
        if (activeTarget.kind === 'queue') setConnection('online');
      };

      ws.onmessage = (event) => {
        if (cancelled) return;
        let message: ServerMessage;
        try {
          message = JSON.parse(String(event.data)) as ServerMessage;
        } catch {
          return;
        }
        switch (message.type) {
          case 'state':
            setReceived({ state: message.state, receivedAt: Date.now() });
            setConnection('online');
            setError(null);
            break;
          case 'chat':
            setChats((current) => [
              ...current.slice(-99),
              { color: message.color, name: message.name, text: message.text, at: message.at },
            ]);
            break;
          case 'error':
            setError(message.message);
            break;
          case 'queued':
            setConnection('online');
            setQueue({ position: message.position, rated: message.rated });
            break;
          case 'matched':
            setReceived(null);
            setChats([]);
            setQueue(null);
            setError(null);
            setTarget({ kind: 'room', code: message.code });
            break;
        }
      };

      ws.onclose = (event) => {
        if (cancelled || socket !== ws) return;
        if (event.code === 4004) {
          setConnection('idle');
          setTarget(null);
          return;
        }
        setConnection('reconnecting');
        const delay = Math.min(5000, 400 * 2 ** retries);
        retries += 1;
        timer = window.setTimeout(connect, delay);
      };

      ws.onerror = () => {
        // The close handler drives reconnection.
      };
    };

    connect();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        socket.onerror = null;
        try {
          socket.close();
        } catch {
          // Already closed.
        }
      }
      if (socketRef.current === socket) socketRef.current = null;
    };
  }, [target, userId, userName]);

  const send = useCallback((payload: Record<string, unknown>) => {
    const ws = socketRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }, []);

  const enterRoom = useCallback((rawCode: string): boolean => {
    const code = rawCode.trim().toUpperCase();
    if (!ROOM_CODE_RE.test(code)) {
      setError('Room codes have 6 characters, like ABC234.');
      return false;
    }
    setError(null);
    setReceived(null);
    setChats([]);
    setQueue(null);
    setTarget({ kind: 'room', code });
    return true;
  }, []);

  const startQueue = useCallback((initial: number, increment: number, rated: boolean) => {
    setError(null);
    setReceived(null);
    setChats([]);
    setQueue({ position: 0, rated });
    setTarget({ kind: 'queue', initial, increment, rated });
  }, []);

  const leave = useCallback(() => {
    setTarget(null);
    setReceived(null);
    setChats([]);
    setQueue(null);
    setError(null);
    setConnection('idle');
  }, []);

  const clearError = useCallback(() => setError(null), []);

  const move = useCallback(
    (from: string, to: string, promotion?: string) => send({ type: 'move', from, to, promotion }),
    [send],
  );
  const resign = useCallback(() => send({ type: 'resign' }), [send]);
  const offerDraw = useCallback(() => send({ type: 'offer-draw' }), [send]);
  const acceptDraw = useCallback(() => send({ type: 'accept-draw' }), [send]);
  const declineDraw = useCallback(() => send({ type: 'decline-draw' }), [send]);
  const rematch = useCallback(() => send({ type: 'rematch' }), [send]);
  const chat = useCallback((text: string) => send({ type: 'chat', text }), [send]);

  const roomCode = target?.kind === 'room' ? target.code : null;
  const queueTarget = target?.kind === 'queue' ? target : null;

  return {
    roomCode,
    queueTarget,
    state: received,
    chats,
    connection,
    queue,
    error,
    enterRoom,
    startQueue,
    leave,
    clearError,
    move,
    resign,
    offerDraw,
    acceptDraw,
    declineDraw,
    rematch,
    chat,
  };
}
