import { Hono, type Context } from "hono";
import { buildStats, checkStatsToken, recordVisit } from "./analytics";
import { createAuth } from "./auth";
import type { Bindings } from "./env";
import { registerInferenceRoutes } from "./inference";
import multiplayer from "./multiplayer";
import { getPlayerRating } from "./ratings";

export { GameRoom } from "./room";
export { Matchmaker } from "./lobby";
export { InferenceLimiter } from "./limiter";

type AppContext = Context<{ Bindings: Bindings }>;

type SavedRow = {
  id: string;
  label: string;
  pgn: string;
  depth: number | null;
  plies: number;
  accuracy_w: number | null;
  accuracy_b: number | null;
  opening: string | null;
  result: string | null;
  created_at: number;
  updated_at: number;
};

const MAX_PGN_LENGTH = 200_000;

const app = new Hono<{ Bindings: Bindings }>();

function authFor(c: AppContext) {
  return createAuth(c.env, c.req.url);
}

async function currentSession(c: AppContext) {
  return authFor(c).api.getSession({ headers: c.req.raw.headers });
}

async function requireUser(c: AppContext) {
  const session = await currentSession(c);
  if (!session) return null;
  return session.user;
}

function mapReview(row: SavedRow) {
  return {
    id: row.id,
    pgn: row.pgn,
    label: row.label,
    depth: row.depth ?? 13,
    date: Number(row.created_at),
    plies: Number(row.plies),
    accuracy: {
      w: row.accuracy_w ?? 0,
      b: row.accuracy_b ?? 0,
    },
    opening: row.opening ?? null,
  };
}

function mapGame(row: SavedRow) {
  return {
    id: row.id,
    pgn: row.pgn,
    label: row.label,
    date: Number(row.created_at),
    plies: Number(row.plies),
    opening: row.opening ?? null,
    result: row.result ?? null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function finiteNumber(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

function optionalText(value: unknown, maxLength: number): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length > maxLength) return undefined;
  return trimmed || null;
}

function userJson(user: {
  id: string;
  name: string;
  email: string;
  image?: string | null;
  bio?: string | null;
  createdAt?: Date | string;
}) {
  const createdAt = user.createdAt instanceof Date ? user.createdAt.toISOString() : String(user.createdAt ?? "");
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    image: user.image ?? null,
    bio: user.bio ?? "",
    createdAt,
  };
}

app.get("/api/health", (c) => c.json({ ok: true }));

// ---- First-party analytics (cookieless page-view ping + admin stats) ----
app.post("/api/track", async (c) => {
  try {
    await recordVisit(c.env, c.req.raw);
  } catch (error) {
    console.error("analytics error", error);
  }
  return c.body(null, 204);
});

app.get("/api/stats", async (c) => {
  const expected = c.env.STATS_TOKEN?.trim();
  if (!expected) return c.json({ error: "STATS_TOKEN is not configured on this Worker" }, 503);
  if (!checkStatsToken(expected, c.req.raw)) {
    return c.json({ error: "Unauthorized" }, 401, { "www-authenticate": "Bearer" });
  }
  return c.json(await buildStats(c.env));
});

// ---- Better Auth (email + password, sessions, profile update) ----
app.on(["GET", "POST"], "/api/auth/*", (c) => authFor(c).handler(c.req.raw));

// ---- Profile + account stats ----
app.get("/api/profile", async (c) => {
  const user = await requireUser(c);
  if (!user) return c.json({ error: "Unauthorized" }, 401);

  const [reviews, games, rating] = await Promise.all([
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM saved_games WHERE user_id = ? AND kind = 'review'")
      .bind(user.id)
      .first<{ n: number }>(),
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM saved_games WHERE user_id = ? AND kind = 'game'")
      .bind(user.id)
      .first<{ n: number }>(),
    getPlayerRating(c.env.DB, user.id),
  ]);

  return c.json({
    user: userJson(user),
    stats: {
      reviews: Number(reviews?.n ?? 0),
      savedGames: Number(games?.n ?? 0),
      rating: Math.round(rating.rating),
      ratingGames: rating.games,
      wins: rating.wins,
      losses: rating.losses,
      draws: rating.draws,
    },
  });
});

// ---- Game Review history sync ----
app.get("/api/reviews", async (c) => {
  const user = await requireUser(c);
  if (!user) return c.json({ error: "Unauthorized" }, 401);

  const { results } = await c.env.DB.prepare(
    "SELECT id, label, pgn, depth, plies, accuracy_w, accuracy_b, opening, result, created_at, updated_at " +
      "FROM saved_games WHERE user_id = ? AND kind = 'review' ORDER BY updated_at DESC LIMIT 100",
  )
    .bind(user.id)
    .all<SavedRow>();

  return c.json({ reviews: (results ?? []).map(mapReview) });
});

app.post("/api/reviews", async (c) => {
  const user = await requireUser(c);
  if (!user) return c.json({ error: "Unauthorized" }, 401);

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
  if (!isRecord(body)) return c.json({ error: "Invalid body" }, 400);

  const pgn = typeof body.pgn === "string" ? body.pgn.trim() : "";
  if (!pgn || pgn.length > MAX_PGN_LENGTH) return c.json({ error: "A valid PGN is required" }, 400);

  const label = typeof body.label === "string" ? body.label.trim().slice(0, 160) || "Imported PGN" : "Imported PGN";
  const depth = finiteNumber(body.depth ?? 13, 1, 64);
  if (depth === null || !Number.isInteger(depth)) return c.json({ error: "Invalid depth" }, 400);

  const plies = finiteNumber(body.plies ?? 0, 0, 10_000);
  if (plies === null || !Number.isInteger(plies)) return c.json({ error: "Invalid plies" }, 400);

  const accuracy = isRecord(body.accuracy) ? body.accuracy : null;
  const accuracyW = finiteNumber(accuracy?.w, 0, 100);
  const accuracyB = finiteNumber(accuracy?.b, 0, 100);
  if (accuracyW === null || accuracyB === null) return c.json({ error: "Invalid accuracy" }, 400);

  const opening = optionalText(body.opening, 160);
  if (opening === undefined) return c.json({ error: "Invalid opening" }, 400);

  const now = Date.now();
  const date = finiteNumber(body.date, 0, 8_640_000_000_000_000) ?? now;
  const id = crypto.randomUUID();

  const entry: SavedRow = {
    id,
    label,
    pgn,
    depth,
    plies,
    accuracy_w: accuracyW,
    accuracy_b: accuracyB,
    opening,
    result: null,
    created_at: date,
    updated_at: now,
  };

  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM saved_games WHERE user_id = ? AND kind = 'review' AND pgn = ?").bind(user.id, pgn),
    c.env.DB.prepare(
      "INSERT INTO saved_games " +
        "(id, user_id, kind, label, pgn, depth, plies, accuracy_w, accuracy_b, opening, result, created_at, updated_at) " +
        "VALUES (?, ?, 'review', ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)",
    ).bind(
      entry.id,
      user.id,
      entry.label,
      entry.pgn,
      entry.depth,
      entry.plies,
      entry.accuracy_w,
      entry.accuracy_b,
      entry.opening,
      entry.created_at,
      entry.updated_at,
    ),
  ]);

  return c.json({ review: mapReview(entry) }, 201);
});

app.delete("/api/reviews/:id", async (c) => {
  const user = await requireUser(c);
  if (!user) return c.json({ error: "Unauthorized" }, 401);

  await c.env.DB.prepare("DELETE FROM saved_games WHERE id = ? AND user_id = ? AND kind = 'review'")
    .bind(c.req.param("id"), user.id)
    .run();
  return c.json({ ok: true });
});

app.delete("/api/reviews", async (c) => {
  const user = await requireUser(c);
  if (!user) return c.json({ error: "Unauthorized" }, 401);

  await c.env.DB.prepare("DELETE FROM saved_games WHERE user_id = ? AND kind = 'review'").bind(user.id).run();
  return c.json({ ok: true });
});

// ---- Realtime multiplayer (Durable Objects) + ratings ----
app.route("/api/multiplayer", multiplayer);

// ---- STB inference BFF (voice transcription + bot moves) ----
registerInferenceRoutes(app);

// ---- Games saved from Play ----
app.get("/api/games", async (c) => {
  const user = await requireUser(c);
  if (!user) return c.json({ error: "Unauthorized" }, 401);

  const { results } = await c.env.DB.prepare(
    "SELECT id, label, pgn, depth, plies, accuracy_w, accuracy_b, opening, result, created_at, updated_at " +
      "FROM saved_games WHERE user_id = ? AND kind = 'game' ORDER BY updated_at DESC LIMIT 100",
  )
    .bind(user.id)
    .all<SavedRow>();

  return c.json({ games: (results ?? []).map(mapGame) });
});

app.post("/api/games", async (c) => {
  const user = await requireUser(c);
  if (!user) return c.json({ error: "Unauthorized" }, 401);

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
  if (!isRecord(body)) return c.json({ error: "Invalid body" }, 400);

  const pgn = typeof body.pgn === "string" ? body.pgn.trim() : "";
  if (!pgn || pgn.length > MAX_PGN_LENGTH) return c.json({ error: "A valid PGN is required" }, 400);

  const label = typeof body.label === "string" ? body.label.trim().slice(0, 160) || "Saved game" : "Saved game";
  const plies = finiteNumber(body.plies ?? 0, 0, 10_000);
  if (plies === null || !Number.isInteger(plies)) return c.json({ error: "Invalid plies" }, 400);

  const opening = optionalText(body.opening, 160);
  if (opening === undefined) return c.json({ error: "Invalid opening" }, 400);
  const result = optionalText(body.result, 16);
  if (result === undefined) return c.json({ error: "Invalid result" }, 400);

  const now = Date.now();
  const date = finiteNumber(body.date, 0, 8_640_000_000_000_000) ?? now;
  const id = crypto.randomUUID();

  const entry: SavedRow = {
    id,
    label,
    pgn,
    depth: null,
    plies,
    accuracy_w: null,
    accuracy_b: null,
    opening,
    result,
    created_at: date,
    updated_at: now,
  };

  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM saved_games WHERE user_id = ? AND kind = 'game' AND pgn = ?").bind(user.id, pgn),
    c.env.DB.prepare(
      "INSERT INTO saved_games " +
        "(id, user_id, kind, label, pgn, depth, plies, accuracy_w, accuracy_b, opening, result, created_at, updated_at) " +
        "VALUES (?, ?, 'game', ?, ?, NULL, ?, NULL, NULL, ?, ?, ?, ?)",
    ).bind(
      entry.id,
      user.id,
      entry.label,
      entry.pgn,
      entry.plies,
      entry.opening,
      entry.result,
      entry.created_at,
      entry.updated_at,
    ),
  ]);

  return c.json({ game: mapGame(entry) }, 201);
});

app.delete("/api/games/:id", async (c) => {
  const user = await requireUser(c);
  if (!user) return c.json({ error: "Unauthorized" }, 401);

  await c.env.DB.prepare("DELETE FROM saved_games WHERE id = ? AND user_id = ? AND kind = 'game'")
    .bind(c.req.param("id"), user.id)
    .run();
  return c.json({ ok: true });
});

app.onError((error, c) => {
  console.error("API error", error);
  return c.json({ error: "Internal server error" }, 500);
});

export default app;
