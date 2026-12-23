import { Hono, type Context } from 'hono';
import { createAuth } from './auth';
import type { Bindings } from './env';
import { getPlayerRating } from './ratings';
import type { SeatInput } from './room';

type AppContext = Context<{ Bindings: Bindings }>;

const ROOM_CODE_RE = /^[A-Z2-9]{6}$/;
const GUEST_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const multiplayer = new Hono<{ Bindings: Bindings }>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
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

function sanitizeName(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const clean = value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24);
  return clean || fallback;
}

function newRoomCode(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let code = '';
  for (const byte of bytes) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return code;
}

async function sessionUser(c: AppContext) {
  const auth = createAuth(c.env, c.req.url);
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  return session?.user ?? null;
}

/** Reject cross-site WebSocket upgrades. Non-browser clients without Origin are allowed. */
function trustedOrigin(c: AppContext): boolean {
  const origin = c.req.header('Origin');
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const self = new URL(c.req.url);
    if (parsed.origin === self.origin) return true;
    // Vite dev server proxies /api to the Worker, so allow the local dev origins.
    if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
      return parsed.port === '5173' || parsed.port === '4173';
    }
    return false;
  } catch {
    return false;
  }
}

function roomStub(c: AppContext, code: string) {
  return c.env.GAME_ROOM.getByName(`room:${code}`);
}

function upgradeRequest(path: string, user: { id: string; name: string; rating: number | null } | null): Request {
  const headers = new Headers();
  headers.set('Upgrade', 'websocket');
  headers.set('Connection', 'Upgrade');
  if (user) {
    headers.set('x-chess-player-id', `u:${user.id}`);
    headers.set('x-chess-player-name', encodeURIComponent(user.name));
    if (user.rating !== null) headers.set('x-chess-rating', String(user.rating));
  }
  return new Request(`https://durable-object${path}`, { method: 'GET', headers });
}

// ---- Rating for the signed-in player ----
multiplayer.get('/rating', async (c) => {
  const user = await sessionUser(c);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const rating = await getPlayerRating(c.env.DB, user.id);
  return c.json({ rating: { ...rating, display: Math.round(rating.rating) } });
});

// ---- Create a private room ----
multiplayer.post('/rooms', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }
  if (!isRecord(body)) return c.json({ error: 'Invalid body' }, 400);

  const initial = Number(body.initial);
  const increment = Number(body.increment);
  if (!validTimeControl(initial, increment)) {
    return c.json({ error: 'Time control must be 15–3600s with 0–60s increment' }, 400);
  }

  const user = await sessionUser(c);
  let white: SeatInput | null = null;
  if (user) {
    const rating = await getPlayerRating(c.env.DB, user.id);
    white = { id: `u:${user.id}`, name: sanitizeName(user.name, 'Player'), guest: false, rating: Math.round(rating.rating) };
  } else {
    const guestId = typeof body.guestId === 'string' && GUEST_ID_RE.test(body.guestId) ? body.guestId : null;
    if (!guestId) return c.json({ error: 'Sign in or send a guest id' }, 400);
    white = { id: `g:${guestId}`, name: sanitizeName(body.guestName, 'Guest'), guest: true, rating: null };
  }

  let code = '';
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = newRoomCode();
    const info = (await (await roomStub(c, candidate).fetch('https://do/info')).json()) as { exists?: boolean };
    if (!info.exists) {
      code = candidate;
      break;
    }
  }
  if (!code) return c.json({ error: 'Could not allocate a room code' }, 503);

  const rated = Boolean(body.rated) && Boolean(user);
  const response = await roomStub(c, code).fetch('https://do/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, initial, increment, rated, white, black: null }),
  });
  if (!response.ok) return c.json({ error: 'Could not create room' }, 500);
  return c.json({ code, rated, initial, increment }, 201);
});

// ---- Room info ----
multiplayer.get('/rooms/:code', async (c) => {
  const code = c.req.param('code').toUpperCase();
  if (!ROOM_CODE_RE.test(code)) return c.json({ exists: false });
  const info = await roomStub(c, code).fetch('https://do/info');
  return c.json(await info.json());
});

// ---- Room WebSocket ----
multiplayer.get('/rooms/:code/ws', async (c) => {
  if (!trustedOrigin(c)) return c.json({ error: 'Forbidden origin' }, 403);
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
    return c.json({ error: 'Expected WebSocket upgrade' }, 426);
  }
  const code = c.req.param('code').toUpperCase();
  if (!ROOM_CODE_RE.test(code)) return c.json({ error: 'Room not found' }, 404);
  const user = await sessionUser(c);
  let rating: number | null = null;
  if (user) {
    try {
      rating = Math.round((await getPlayerRating(c.env.DB, user.id)).rating);
    } catch {
      rating = null;
    }
  }
  return roomStub(c, code).fetch(
    upgradeRequest('/ws', user ? { id: user.id, name: user.name, rating } : null),
  );
});

// ---- Quick-match queue WebSocket ----
multiplayer.get('/queue/ws', async (c) => {
  if (!trustedOrigin(c)) return c.json({ error: 'Forbidden origin' }, 403);
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
    return c.json({ error: 'Expected WebSocket upgrade' }, 426);
  }
  const initial = Number(c.req.query('initial'));
  const increment = Number(c.req.query('increment'));
  if (!validTimeControl(initial, increment)) {
    return c.json({ error: 'Invalid time control' }, 400);
  }
  const rated = c.req.query('rated') === '1' ? '1' : '0';
  const user = await sessionUser(c);
  let rating: number | null = null;
  if (user) {
    try {
      rating = Math.round((await getPlayerRating(c.env.DB, user.id)).rating);
    } catch {
      rating = null;
    }
  }
  const stub = c.env.MATCHMAKER.getByName('lobby');
  return stub.fetch(
    upgradeRequest(
      `/queue?initial=${initial}&increment=${increment}&rated=${rated}`,
      user ? { id: user.id, name: user.name, rating } : null,
    ),
  );
});

export default multiplayer;
