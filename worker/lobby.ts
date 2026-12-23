import { DurableObject } from 'cloudflare:workers';
import type { GameRoom, SeatInput } from './room';

type LobbyEnv = {
  DB: D1Database;
  GAME_ROOM: DurableObjectNamespace<GameRoom>;
};

type QueueEntry = {
  key: string;
  playerId: string;
  name: string;
  guest: boolean;
  rating: number | null;
  initial: number;
  increment: number;
  rated: boolean;
  joinedAt: number;
};

type LobbyAttachment = {
  playerId: string | null;
  name: string | null;
  guest: boolean;
  rating: number | null;
  initial: number;
  increment: number;
  rated: boolean;
  queued: boolean;
};

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const QUEUE_TTL_MS = 120_000;

function newCode(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let code = '';
  for (const byte of bytes) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return code;
}

function sanitizeName(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const clean = value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24);
  return clean || fallback;
}

function validTimeControl(initial: number, increment: number): boolean {
  return (
    Number.isInteger(initial) &&
    Number.isInteger(increment) &&
    initial >= 15 &&
    initial <= 3600 &&
    increment >= 0 &&
    increment <= 60
  );
}

/** One singleton Durable Object that pairs players in the quick-match queue. */
export class Matchmaker extends DurableObject<LobbyEnv> {
  private queue: QueueEntry[] = [];
  private chain: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: LobbyEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.queue = (await ctx.storage.get<QueueEntry[]>('queue')) ?? [];
    });
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.chain.then(task, task);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async persist(): Promise<void> {
    await this.ctx.storage.put('queue', this.queue);
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== '/queue') return Response.json({ error: 'Not found' }, { status: 404 });
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return Response.json({ error: 'Expected WebSocket upgrade' }, { status: 426 });
    }
    const initial = Number(url.searchParams.get('initial'));
    const increment = Number(url.searchParams.get('increment'));
    const rated = url.searchParams.get('rated') === '1';
    if (!validTimeControl(initial, increment)) {
      return Response.json({ error: 'Invalid time control' }, { status: 400 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    const rawName = request.headers.get('x-chess-player-name');
    let name: string | null = null;
    if (rawName) {
      try {
        name = decodeURIComponent(rawName);
      } catch {
        name = rawName;
      }
    }
    const rawRating = Number(request.headers.get('x-chess-rating'));
    const attachment: LobbyAttachment = {
      playerId: request.headers.get('x-chess-player-id') || null,
      name: name ? sanitizeName(name, 'Player') : null,
      guest: !request.headers.get('x-chess-player-id'),
      rating: Number.isFinite(rawRating) && rawRating > 0 ? rawRating : null,
      initial,
      increment,
      rated,
      queued: false,
    };
    server.serializeAttachment(attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
    let data: Record<string, unknown>;
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      data = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    if (data.type !== 'queue') return;
    await this.enqueue(() => this.handleQueue(ws, data));
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string, _wasClean: boolean): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
    await this.enqueue(async () => {
      await this.pruneQueue();
    });
  }

  private attachmentOf(ws: WebSocket): LobbyAttachment {
    return (
      (ws.deserializeAttachment() as LobbyAttachment | null) ?? {
        playerId: null,
        name: null,
        guest: true,
        rating: null,
        initial: 300,
        increment: 0,
        rated: false,
        queued: false,
      }
    );
  }

  private send(ws: WebSocket, payload: unknown): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Socket is gone.
    }
  }

  /** Drop entries whose socket is no longer connected or has expired. */
  private async pruneQueue(): Promise<void> {
    const active = new Map<string, QueueEntry>();
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.attachmentOf(ws);
      if (att.queued && att.playerId) {
        active.set(att.playerId, {
          key: `${att.rated && !att.guest ? 'r' : 'c'}:${att.initial}:${att.increment}`,
          playerId: att.playerId,
          name: att.name ?? 'Player',
          guest: att.guest,
          rating: att.rating,
          initial: att.initial,
          increment: att.increment,
          rated: att.rated && !att.guest,
          joinedAt: 0,
        });
      }
    }
    const kept = this.queue.filter((entry) => {
      const live = active.get(entry.playerId);
      if (!live || live.key !== entry.key) return false;
      if (now - entry.joinedAt > QUEUE_TTL_MS) return false;
      return true;
    });
    // Refresh joinedAt for entries that survived pruning only if still connected.
    this.queue = kept;
    await this.persist();
  }

  private async handleQueue(ws: WebSocket, data: Record<string, unknown>): Promise<void> {
    const att = this.attachmentOf(ws);
    let playerId = att.playerId;
    let name = att.name;
    let guest = att.guest;
    let rating = att.rating;
    if (!playerId) {
      const guestId = typeof data.guestId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(data.guestId) ? data.guestId : null;
      if (!guestId) {
        this.send(ws, { type: 'error', message: 'Missing player identity' });
        return;
      }
      playerId = `g:${guestId}`;
      name = sanitizeName(data.guestName, 'Guest');
      guest = true;
      rating = null;
    }
    name = sanitizeName(name, guest ? 'Guest' : 'Player');

    // Keep only live entries, and remove any older entry for this player.
    const liveIds = new Set<string>();
    for (const socket of this.ctx.getWebSockets()) {
      const socketAtt = this.attachmentOf(socket);
      if (socketAtt.queued && socketAtt.playerId) liveIds.add(socketAtt.playerId);
    }
    const now = Date.now();
    this.queue = this.queue.filter(
      (entry) => entry.playerId !== playerId && liveIds.has(entry.playerId) && now - entry.joinedAt <= QUEUE_TTL_MS,
    );

    const effectiveRated = Boolean(att.rated && !guest);
    const key = `${effectiveRated ? 'r' : 'c'}:${att.initial}:${att.increment}`;
    const opponentIndex = this.queue.findIndex((entry) => entry.key === key);
    const nextAtt: LobbyAttachment = { ...att, playerId, name, guest, rating, queued: true };
    ws.serializeAttachment(nextAtt);

    if (opponentIndex === -1) {
      this.queue.push({
        key,
        playerId,
        name,
        guest,
        rating,
        initial: att.initial,
        increment: att.increment,
        rated: effectiveRated,
        joinedAt: now,
      });
      await this.persist();
      this.send(ws, { type: 'queued', position: this.queue.length, rated: effectiveRated });
      return;
    }

    const opponent = this.queue.splice(opponentIndex, 1)[0]!;
    // Find the opponent's live socket.
    let opponentSocket: WebSocket | null = null;
    for (const socket of this.ctx.getWebSockets()) {
      const socketAtt = this.attachmentOf(socket);
      if (socketAtt.queued && socketAtt.playerId === opponent.playerId) {
        opponentSocket = socket;
        socket.serializeAttachment({ ...socketAtt, queued: false });
        break;
      }
    }
    ws.serializeAttachment({ ...nextAtt, queued: false });
    if (!opponentSocket) {
      await this.persist();
      // Opponent vanished; queue this player instead.
      this.queue.push({
        key,
        playerId,
        name,
        guest,
        rating,
        initial: att.initial,
        increment: att.increment,
        rated: effectiveRated,
        joinedAt: now,
      });
      ws.serializeAttachment(nextAtt);
      await this.persist();
      this.send(ws, { type: 'queued', position: this.queue.length, rated: effectiveRated });
      return;
    }

    const selfSeat: SeatInput = { id: playerId, name, guest, rating };
    const oppSeat: SeatInput = {
      id: opponent.playerId,
      name: opponent.name,
      guest: opponent.guest,
      rating: opponent.rating,
    };
    const selfIsWhite = Math.random() < 0.5;
    const white = selfIsWhite ? selfSeat : oppSeat;
    const black = selfIsWhite ? oppSeat : selfSeat;

    let code = newCode();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = attempt === 0 ? code : newCode();
      code = candidate;
      const stub = this.env.GAME_ROOM.getByName(`room:${code}`);
      const info = (await stub.fetch('https://room/info').then((r) => r.json())) as { exists?: boolean };
      if (!info.exists) break;
    }

    const stub = this.env.GAME_ROOM.getByName(`room:${code}`);
    const createResponse = await stub.fetch('https://room/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code,
        initial: att.initial,
        increment: att.increment,
        rated: effectiveRated && !opponent.guest,
        white,
        black,
      }),
    });
    if (!createResponse.ok) {
      this.send(ws, { type: 'error', message: 'Could not create the game room' });
      if (opponentSocket) this.send(opponentSocket, { type: 'error', message: 'Could not create the game room' });
      return;
    }
    await this.persist();
    this.send(opponentSocket, { type: 'matched', code, color: selfIsWhite ? 'b' : 'w' });
    this.send(ws, { type: 'matched', code, color: selfIsWhite ? 'w' : 'b' });
  }
}
