import { DurableObject } from 'cloudflare:workers';
import { Chess } from 'chess.js';
import { applyRatedGame, getPlayerRating, type RatingChange } from './ratings';

export type Color = 'w' | 'b';
export type GameResult = '1-0' | '0-1' | '1/2-1/2';

export type Seat = {
  /** `u:<userId>` for signed-in users, `g:<guestId>` for guests. */
  id: string;
  name: string;
  guest: boolean;
  rating: number | null;
};

export type SeatInput = {
  id: string;
  name: string;
  guest: boolean;
  rating?: number | null;
};

export type GameMove = {
  san: string;
  uci: string;
  from: string;
  to: string;
  promotion?: string;
  color: Color;
  fenBefore: string;
  fenAfter: string;
};

type StoredState = {
  code: string;
  createdAt: number;
  initialMs: number;
  incrementMs: number;
  rated: boolean;
  status: 'waiting' | 'playing' | 'finished';
  white: Seat | null;
  black: Seat | null;
  fen: string;
  moves: GameMove[];
  turn: Color;
  /** Time when the side to move started using its clock. */
  lastMoveAt: number | null;
  /** Remaining milliseconds for each side as of lastMoveAt. */
  clock: Record<Color, number>;
  result: GameResult | null;
  resultReason: string | null;
  drawOfferBy: Color | null;
  rematchVotes: Record<Color, boolean>;
  ratingChanges: Record<Color, RatingChange | null> | null;
  ratedApplied: boolean;
};

type Attachment = {
  playerId: string | null;
  name: string | null;
  guest: boolean;
  color: Color | null;
};

type RoomEnv = { DB: D1Database };

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const CHAT_MAX = 300;
const CHAT_MIN_INTERVAL_MS = 350;

function freshState(
  code: string,
  initial: number,
  increment: number,
  rated: boolean,
  white: Seat | null,
  black: Seat | null,
): StoredState {
  return {
    code,
    createdAt: Date.now(),
    initialMs: Math.round(initial * 1000),
    incrementMs: Math.round(increment * 1000),
    rated: Boolean(rated),
    status: 'waiting',
    white,
    black,
    fen: START_FEN,
    moves: [],
    turn: 'w',
    lastMoveAt: null,
    clock: { w: Math.round(initial * 1000), b: Math.round(initial * 1000) },
    result: null,
    resultReason: null,
    drawOfferBy: null,
    rematchVotes: { w: false, b: false },
    ratingChanges: null,
    ratedApplied: false,
  };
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

function replayChess(moves: GameMove[]): Chess {
  const chess = new Chess();
  for (const move of moves) {
    chess.move({ from: move.from, to: move.to, promotion: move.promotion || undefined });
  }
  return chess;
}

function statusOf(chess: Chess): { status: StoredState['status']; result: GameResult | null; resultReason: string | null } {
  if (chess.isCheckmate()) {
    const whiteWon = chess.turn() === 'b';
    return { status: 'finished', result: whiteWon ? '1-0' : '0-1', resultReason: 'Checkmate' };
  }
  if (chess.isStalemate()) return { status: 'finished', result: '1/2-1/2', resultReason: 'Stalemate' };
  if (chess.isInsufficientMaterial()) return { status: 'finished', result: '1/2-1/2', resultReason: 'Insufficient material' };
  if (chess.isThreefoldRepetition()) return { status: 'finished', result: '1/2-1/2', resultReason: 'Threefold repetition' };
  if (chess.isDraw()) return { status: 'finished', result: '1/2-1/2', resultReason: 'Fifty-move rule' };
  return { status: 'playing', result: null, resultReason: null };
}

function opponentOf(color: Color): Color {
  return color === 'w' ? 'b' : 'w';
}

function resultForWinner(winner: Color): GameResult {
  return winner === 'w' ? '1-0' : '0-1';
}

function publicSeat(seat: Seat | null): { name: string; rating: number | null } | null {
  return seat ? { name: seat.name, rating: seat.rating } : null;
}

export class GameRoom extends DurableObject<RoomEnv> {
  private state: StoredState | null = null;
  /** Serialize message handling so concurrent socket events cannot race. */
  private chain: Promise<void> = Promise.resolve();
  private lastChatAt = new Map<string, number>();

  constructor(ctx: DurableObjectState, env: RoomEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.state = (await ctx.storage.get<StoredState>('state')) ?? null;
    });
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.chain.then(task, task);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async persist(): Promise<void> {
    if (this.state) await this.ctx.storage.put('state', this.state);
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/create' && request.method === 'POST') {
      let response = Response.json({ error: 'Could not create room' }, { status: 500 });
      await this.enqueue(async () => {
        if (this.state) {
          response = Response.json({ ok: true, existed: true });
          return;
        }
        const body = (await request.json().catch(() => null)) as
          | {
              code?: string;
              initial?: number;
              increment?: number;
              rated?: boolean;
              white?: SeatInput | null;
              black?: SeatInput | null;
            }
          | null;
        if (!body || typeof body.code !== 'string' || !body.code) {
          response = Response.json({ error: 'Invalid create body' }, { status: 400 });
          return;
        }
        const initial = Number(body.initial);
        const increment = Number(body.increment);
        const toSeat = (input: SeatInput | null | undefined): Seat | null =>
          input && typeof input.id === 'string' && input.id
            ? {
                id: input.id,
                name: sanitizeName(input.name, input.guest ? 'Guest' : 'Player'),
                guest: Boolean(input.guest),
                rating: typeof input.rating === 'number' ? Math.round(input.rating) : null,
              }
            : null;
        const state = freshState(
          body.code,
          Number.isFinite(initial) ? initial : 300,
          Number.isFinite(increment) ? increment : 0,
          Boolean(body.rated),
          toSeat(body.white),
          toSeat(body.black),
        );
        this.state = state;
        if (state.white && state.black) await this.activateIfReady();
        await this.persist();
        response = Response.json({ ok: true });
      });
      return response;
    }

    if (url.pathname === '/info' && request.method === 'GET') {
      const state = this.state;
      if (!state) return Response.json({ exists: false });
      return Response.json({
        exists: true,
        status: state.status,
        rated: state.rated,
        initial: state.initialMs / 1000,
        increment: state.incrementMs / 1000,
        white: publicSeat(state.white),
        black: publicSeat(state.black),
        full: Boolean(state.white && state.black) && state.status !== 'finished',
      });
    }

    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return Response.json({ error: 'Expected WebSocket upgrade' }, { status: 426 });
      }
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.ctx.acceptWebSocket(server);
      const rawId = request.headers.get('x-chess-player-id');
      const rawName = request.headers.get('x-chess-player-name');
      let name: string | null = null;
      if (rawName) {
        try {
          name = decodeURIComponent(rawName);
        } catch {
          name = rawName;
        }
      }
      const attachment: Attachment = {
        playerId: rawId || null,
        name: name ? sanitizeName(name, 'Player') : null,
        guest: !rawId,
        color: null,
      };
      server.serializeAttachment(attachment);
      return new Response(null, { status: 101, webSocket: client });
    }

    return Response.json({ error: 'Not found' }, { status: 404 });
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
    await this.enqueue(() => this.handleMessage(ws, data));
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string, _wasClean: boolean): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
    await this.enqueue(async () => {
      if (this.state) await this.broadcastState();
    });
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, 'Socket error');
    } catch {
      // Already closed.
    }
  }

  override async alarm(): Promise<void> {
    await this.enqueue(async () => {
      const state = this.state;
      if (!state || state.status !== 'playing' || state.lastMoveAt === null) return;
      const now = Date.now();
      const remaining = state.clock[state.turn] - (now - state.lastMoveAt);
      if (remaining <= 0) {
        const winner = opponentOf(state.turn);
        state.clock[state.turn] = 0;
        await this.finish(resultForWinner(winner), 'Timeout');
      } else {
        // Wake again at the exact flag time in case of early wakeups.
        await this.ctx.storage.setAlarm(now + remaining);
      }
    });
  }

  private attachmentOf(ws: WebSocket): Attachment {
    return (ws.deserializeAttachment() as Attachment | null) ?? { playerId: null, name: null, guest: true, color: null };
  }

  private send(ws: WebSocket, payload: unknown): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Socket is gone; close handler cleans up.
    }
  }

  private sendError(ws: WebSocket, message: string): void {
    this.send(ws, { type: 'error', message });
  }

  private connectedColors(): { w: boolean; b: boolean } {
    const connected = { w: false, b: false };
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.attachmentOf(ws);
      if (att.color) connected[att.color] = true;
    }
    return connected;
  }

  private publicState(now: number) {
    const state = this.state!;
    const clock: Record<Color, number> = { ...state.clock };
    if (state.status === 'playing' && state.lastMoveAt !== null) {
      const elapsed = Math.max(0, now - state.lastMoveAt);
      clock[state.turn] = Math.max(0, clock[state.turn] - elapsed);
    }
    const last = state.moves[state.moves.length - 1];
    return {
      code: state.code,
      status: state.status,
      rated: state.rated,
      initialMs: state.initialMs,
      incrementMs: state.incrementMs,
      fen: state.fen,
      moves: state.moves,
      turn: state.turn,
      clock,
      serverTime: now,
      lastMove: last ? { from: last.from, to: last.to } : null,
      white: publicSeat(state.white),
      black: publicSeat(state.black),
      result: state.result,
      resultReason: state.resultReason,
      drawOfferBy: state.drawOfferBy,
      rematchVotes: state.rematchVotes,
      ratingChanges: state.ratingChanges,
      connected: this.connectedColors(),
    };
  }

  private async broadcastState(): Promise<void> {
    if (!this.state) return;
    const now = Date.now();
    const base = this.publicState(now);
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.attachmentOf(ws);
      if (!att.color) continue;
      this.send(ws, { type: 'state', state: { ...base, you: att.color } });
    }
  }

  private sendState(ws: WebSocket): void {
    if (!this.state) return;
    const att = this.attachmentOf(ws);
    if (!att.color) return;
    const now = Date.now();
    this.send(ws, { type: 'state', state: { ...this.publicState(now), you: att.color } });
  }

  private broadcastChat(payload: unknown): void {
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.attachmentOf(ws);
      if (att.color) this.send(ws, payload);
    }
  }

  private async activateIfReady(): Promise<void> {
    const state = this.state!;
    if (state.status !== 'waiting' || !state.white || !state.black) return;
    // Rated games need two signed-in players.
    if (state.rated && (state.white.guest || state.black.guest)) state.rated = false;
    const now = Date.now();
    state.status = 'playing';
    state.fen = START_FEN;
    state.moves = [];
    state.turn = 'w';
    state.lastMoveAt = now;
    state.clock = { w: state.initialMs, b: state.initialMs };
    state.result = null;
    state.resultReason = null;
    state.drawOfferBy = null;
    state.rematchVotes = { w: false, b: false };
    state.ratingChanges = null;
    state.ratedApplied = false;
    await this.ctx.storage.setAlarm(now + state.clock.w);
  }

  private async finish(result: GameResult, reason: string): Promise<void> {
    const state = this.state!;
    if (state.status === 'finished') return;
    state.status = 'finished';
    state.result = result;
    state.resultReason = reason;
    state.drawOfferBy = null;
    await this.ctx.storage.deleteAlarm();

    if (state.rated && !state.ratedApplied && state.white && state.black && !state.white.guest && !state.black.guest) {
      state.ratedApplied = true;
      try {
        const applied = await applyRatedGame(
          this.env.DB,
          state.white.id.slice(2),
          state.black.id.slice(2),
          result,
        );
        state.ratingChanges = { w: applied.w, b: applied.b };
        state.white.rating = Math.round(applied.whiteAfter.rating);
        state.black.rating = Math.round(applied.blackAfter.rating);
      } catch (error) {
        console.error('Rating update failed', error);
        state.ratingChanges = null;
      }
    }

    try {
      await this.env.DB.prepare(
        'INSERT INTO online_games (id, room_code, time_initial, time_increment, rated, white_id, black_id, ' +
          'white_name, black_name, white_rating_before, black_rating_before, white_rating_after, black_rating_after, ' +
          'result, result_reason, plies, created_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
        .bind(
          crypto.randomUUID(),
          state.code,
          Math.round(state.initialMs / 1000),
          Math.round(state.incrementMs / 1000),
          state.rated ? 1 : 0,
          state.white && !state.white.guest ? state.white.id.slice(2) : null,
          state.black && !state.black.guest ? state.black.id.slice(2) : null,
          state.white?.name ?? 'White',
          state.black?.name ?? 'Black',
          state.ratingChanges?.w?.before ?? null,
          state.ratingChanges?.b?.before ?? null,
          state.ratingChanges?.w?.after ?? null,
          state.ratingChanges?.b?.after ?? null,
          result,
          reason,
          state.moves.length,
          state.createdAt,
          Date.now(),
        )
        .run();
    } catch (error) {
      console.error('Could not archive online game', error);
    }

    await this.persist();
    await this.broadcastState();
  }

  private async handleMessage(ws: WebSocket, data: Record<string, unknown>): Promise<void> {
    const state = this.state;
    if (!state) {
      this.sendError(ws, 'Room not found');
      try {
        ws.close(4004, 'Room not found');
      } catch {
        // ignore
      }
      return;
    }

    const type = typeof data.type === 'string' ? data.type : '';
    const att = this.attachmentOf(ws);

    if (type === 'join') {
      if (att.color) {
        this.sendState(ws);
        return;
      }
      const seat = await this.resolveSeat(att, data);
      if (!seat) {
        this.sendError(ws, 'Missing player identity');
        return;
      }
      let color: Color | null = null;
      if (state.white?.id === seat.id) color = 'w';
      else if (state.black?.id === seat.id) color = 'b';
      else if (!state.white) {
        state.white = seat;
        color = 'w';
      } else if (!state.black) {
        state.black = seat;
        color = 'b';
      }
      if (!color) {
        this.sendError(ws, 'Room is full');
        try {
          ws.close(4004, 'Room is full');
        } catch {
          // ignore
        }
        return;
      }
      const nextAtt: Attachment = { ...att, playerId: seat.id, name: seat.name, guest: seat.guest, color };
      ws.serializeAttachment(nextAtt);
      if (state.status === 'waiting') await this.activateIfReady();
      await this.persist();
      await this.broadcastState();
      return;
    }

    if (!att.color) {
      this.sendError(ws, 'Join a room first');
      return;
    }
    const color = att.color;

    if (type === 'move') {
      if (state.status !== 'playing') {
        this.sendError(ws, 'Game is not in progress');
        return;
      }
      if (state.turn !== color) {
        this.sendError(ws, 'Not your turn');
        return;
      }
      const from = typeof data.from === 'string' ? data.from : '';
      const to = typeof data.to === 'string' ? data.to : '';
      const promotion = typeof data.promotion === 'string' ? data.promotion.toLowerCase() : undefined;
      if (!/^[a-h][1-8]$/.test(from) || !/^[a-h][1-8]$/.test(to)) {
        this.sendError(ws, 'Invalid move');
        return;
      }
      if (promotion && !['q', 'r', 'b', 'n'].includes(promotion)) {
        this.sendError(ws, 'Invalid promotion');
        return;
      }

      const now = Date.now();
      const elapsed = state.lastMoveAt !== null ? Math.max(0, now - state.lastMoveAt) : 0;
      const remaining = state.clock[color] - elapsed;
      if (remaining <= 0) {
        state.clock[color] = 0;
        await this.finish(resultForWinner(opponentOf(color)), 'Timeout');
        return;
      }

      const chess = replayChess(state.moves);
      let move;
      try {
        move = chess.move({ from, to, promotion: promotion || undefined });
      } catch {
        move = null;
      }
      if (!move) {
        this.sendError(ws, 'Illegal move');
        return;
      }

      state.clock[color] = remaining + state.incrementMs;
      state.moves.push({
        san: move.san,
        uci: move.lan,
        from: move.from,
        to: move.to,
        promotion: move.promotion,
        color: move.color,
        fenBefore: move.before,
        fenAfter: move.after,
      });
      state.fen = chess.fen();
      state.turn = chess.turn();
      state.lastMoveAt = now;
      state.drawOfferBy = null;
      state.rematchVotes = { w: false, b: false };

      const status = statusOf(chess);
      if (status.status === 'finished' && status.result && status.resultReason) {
        await this.finish(status.result, status.resultReason);
        return;
      }
      await this.ctx.storage.setAlarm(now + state.clock[state.turn]);
      await this.persist();
      await this.broadcastState();
      return;
    }

    if (type === 'resign') {
      if (state.status !== 'playing') return;
      await this.finish(resultForWinner(opponentOf(color)), 'Resignation');
      return;
    }

    if (type === 'offer-draw') {
      if (state.status !== 'playing') return;
      state.drawOfferBy = color;
      await this.persist();
      await this.broadcastState();
      return;
    }

    if (type === 'accept-draw') {
      if (state.status !== 'playing' || !state.drawOfferBy || state.drawOfferBy === color) return;
      await this.finish('1/2-1/2', 'Agreement');
      return;
    }

    if (type === 'decline-draw') {
      if (state.status !== 'playing' || !state.drawOfferBy || state.drawOfferBy === color) return;
      state.drawOfferBy = null;
      await this.persist();
      await this.broadcastState();
      return;
    }

    if (type === 'rematch') {
      if (state.status !== 'finished') return;
      state.rematchVotes[color] = true;
      if (state.rematchVotes.w && state.rematchVotes.b) {
        const oldWhite = state.white;
        state.white = state.black;
        state.black = oldWhite;
        state.status = 'waiting';
        state.rated = state.rated && Boolean(state.white && state.black && !state.white.guest && !state.black.guest);
        await this.activateIfReady();
        // Update socket colors so both players get their new side.
        for (const socket of this.ctx.getWebSockets()) {
          const socketAtt = this.attachmentOf(socket);
          if (!socketAtt.playerId) continue;
          if (state.white?.id === socketAtt.playerId) socket.serializeAttachment({ ...socketAtt, color: 'w' });
          else if (state.black?.id === socketAtt.playerId) socket.serializeAttachment({ ...socketAtt, color: 'b' });
        }
      }
      await this.persist();
      await this.broadcastState();
      return;
    }

    if (type === 'chat') {
      const text = typeof data.text === 'string' ? data.text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
      if (!text) return;
      const now = Date.now();
      const last = this.lastChatAt.get(att.playerId ?? '') ?? 0;
      if (now - last < CHAT_MIN_INTERVAL_MS) return;
      this.lastChatAt.set(att.playerId ?? '', now);
      this.broadcastChat({
        type: 'chat',
        color,
        name: att.name ?? (color === 'w' ? 'White' : 'Black'),
        text: text.slice(0, CHAT_MAX),
        at: now,
      });
      return;
    }
  }

  private async resolveSeat(att: Attachment, data: Record<string, unknown>): Promise<Seat | null> {
    if (att.playerId && !att.playerId.startsWith('g:')) {
      const userId = att.playerId.slice(2);
      let rating: number | null = null;
      try {
        rating = Math.round((await getPlayerRating(this.env.DB, userId)).rating);
      } catch (error) {
        console.error('Could not read rating', error);
      }
      return { id: att.playerId, name: sanitizeName(att.name, 'Player'), guest: false, rating };
    }
    const guestId = typeof data.guestId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(data.guestId) ? data.guestId : null;
    if (!guestId) return null;
    return {
      id: `g:${guestId}`,
      name: sanitizeName(data.guestName, 'Guest'),
      guest: true,
      rating: null,
    };
  }
}
