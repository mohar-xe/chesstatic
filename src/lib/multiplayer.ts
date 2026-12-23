/** Shared client types and helpers for realtime multiplayer. */

export type Color = 'w' | 'b';
export type GameResult = '1-0' | '0-1' | '1/2-1/2';

export type OnlineMove = {
  san: string;
  uci: string;
  from: string;
  to: string;
  promotion?: string;
  color: Color;
  fenBefore: string;
  fenAfter: string;
};

export type OnlineSeat = {
  name: string;
  rating: number | null;
};

export type RatingChange = {
  before: number;
  after: number;
  delta: number;
};

export type RoomState = {
  code: string;
  status: 'waiting' | 'playing' | 'finished';
  rated: boolean;
  initialMs: number;
  incrementMs: number;
  fen: string;
  moves: OnlineMove[];
  turn: Color;
  /** Remaining time as of serverTime (or receivedAt on the client). */
  clock: Record<Color, number>;
  serverTime: number;
  lastMove: { from: string; to: string } | null;
  white: OnlineSeat | null;
  black: OnlineSeat | null;
  result: GameResult | null;
  resultReason: string | null;
  drawOfferBy: Color | null;
  rematchVotes: Record<Color, boolean>;
  ratingChanges: Record<Color, RatingChange | null> | null;
  connected: Record<Color, boolean>;
  you: Color;
};

export type OnlineChat = {
  color: Color;
  name: string;
  text: string;
  at: number;
};

export const ROOM_CODE_RE = /^[A-Z2-9]{6}$/;
export const GUEST_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

const GUEST_KEY = 'chesstatic-guest-id';
let memoryGuestId: string | null = null;

/** Stable guest identity stored in localStorage, with an in-memory fallback. */
export function getGuestId(): string {
  if (memoryGuestId) return memoryGuestId;
  try {
    const stored = localStorage.getItem(GUEST_KEY);
    if (stored && GUEST_ID_RE.test(stored)) {
      memoryGuestId = stored;
      return stored;
    }
    const fresh = crypto.randomUUID();
    localStorage.setItem(GUEST_KEY, fresh);
    memoryGuestId = fresh;
    return fresh;
  } catch {
    memoryGuestId = crypto.randomUUID();
    return memoryGuestId;
  }
}

export function multiplayerWsUrl(path: string): string {
  const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${window.location.host}${path}`;
}

export function timeControlLabel(initialMs: number, incrementMs: number): string {
  const initial = Math.round(initialMs / 60000);
  const increment = Math.round(incrementMs / 1000);
  return `${initial}+${increment}`;
}

export function formatClock(ms: number): string {
  if (ms <= 0) return '0:00';
  if (ms < 20_000) return `${(ms / 1000).toFixed(1)}`;
  const total = Math.ceil(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
