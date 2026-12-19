import type { AuthEnv } from "./auth";

export type AnalyticsEnv = AuthEnv & {
  STATS_TOKEN?: string;
};

export type DailyStat = {
  day: string;
  uniqueVisitors: number;
  pageViews: number;
  registrations: number;
};

export type SiteStats = {
  generatedAt: string;
  registrations: {
    total: number;
    today: number;
    last7Days: number;
    last30Days: number;
    daily: Array<{ day: string; count: number }>;
    recent: Array<{ name: string; createdAt: string }>;
  };
  visitors: {
    allTime: {
      uniqueVisitors: number;
      pageViews: number;
      firstDay: string | null;
      lastDay: string | null;
    };
    today: { uniqueVisitors: number; pageViews: number };
    last7Days: { uniqueVisitors: number; pageViews: number };
    last30Days: { uniqueVisitors: number; pageViews: number };
    daily: DailyStat[];
  };
};

const BOT_UA = /bot|crawler|spider|slurp|bingpreview|facebookexternalhit|headless|lighthouse|curl\/|wget\/|python-requests/i;

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(day: string, delta: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return utcDay(date);
}

function toHex(buffer: ArrayBuffer): string {
  let out = "";
  for (const byte of new Uint8Array(buffer)) out += byte.toString(16).padStart(2, "0");
  return out;
}

async function visitorId(db: D1Database, ip: string, userAgent: string, month: string): Promise<string> {
  let salt = (await db.prepare("SELECT salt FROM analytics_salts WHERE month = ?").bind(month).first<{ salt: string }>())
    ?.salt;
  if (!salt) {
    await db
      .prepare("INSERT OR IGNORE INTO analytics_salts (month, salt, created_at) VALUES (?, ?, ?)")
      .bind(month, crypto.randomUUID(), Date.now())
      .run();
    salt = (await db.prepare("SELECT salt FROM analytics_salts WHERE month = ?").bind(month).first<{ salt: string }>())
      ?.salt;
    if (!salt) throw new Error("Could not create analytics salt");
  }

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(salt),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${ip}|${userAgent}|${month}`));
  return toHex(signature).slice(0, 32);
}

function sameOriginOrNoOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

/**
 * Records a single page view (one ping per page load from the SPA).
 * Returns true when the hit was counted. Bots, cross-site pings and
 * prefetches are ignored.
 */
export async function recordVisit(env: AnalyticsEnv, request: Request): Promise<boolean> {
  const userAgent = request.headers.get("user-agent")?.trim() ?? "";
  if (!userAgent || BOT_UA.test(userAgent)) return false;

  const purpose = request.headers.get("sec-purpose") ?? request.headers.get("purpose") ?? "";
  if (purpose.toLowerCase().includes("prefetch")) return false;
  if (request.headers.get("x-moz") === "prefetch") return false;
  if (!sameOriginOrNoOrigin(request)) return false;

  const now = new Date();
  const day = utcDay(now);
  const month = day.slice(0, 7);
  const ip =
    request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";

  const visitor = await visitorId(env.DB, ip, userAgent, month);

  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO visitor_days (day, visitor) VALUES (?, ?)").bind(day, visitor),
    env.DB.prepare(
      "INSERT INTO view_days (day, views) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET views = views + 1",
    ).bind(day),
  ]);

  return true;
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

/** Accepts `Authorization: Bearer <token>` or `?key=<token>`. */
export function checkStatsToken(expected: string, request: Request): boolean {
  const header = request.headers.get("authorization") ?? "";
  const bearer = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  const key = new URL(request.url).searchParams.get("key")?.trim() ?? "";
  const supplied = bearer || key;
  if (!supplied) return false;
  return constantTimeEqual(supplied, expected);
}

function parseDay(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : utcDay(date);
}

export async function buildStats(env: AnalyticsEnv, now: Date = new Date()): Promise<SiteStats> {
  const today = utcDay(now);
  const start7 = addDays(today, -6);
  const start30 = addDays(today, -29);

  const [usersResult, dayUniquesResult, dayViewsResult, visitorTotals, viewTotals] = await Promise.all([
    env.DB.prepare('SELECT name, createdAt FROM "user" ORDER BY createdAt DESC').all<{
      name: string;
      createdAt: string;
    }>(),
    env.DB
      .prepare("SELECT day, COUNT(*) AS n FROM visitor_days WHERE day >= ? GROUP BY day")
      .bind(start30)
      .all<{ day: string; n: number }>(),
    env.DB.prepare("SELECT day, views FROM view_days WHERE day >= ?").bind(start30).all<{ day: string; views: number }>(),
    env.DB.prepare(
      "SELECT COUNT(DISTINCT visitor) AS allTime, " +
        "COUNT(DISTINCT CASE WHEN day = ? THEN visitor END) AS today, " +
        "COUNT(DISTINCT CASE WHEN day >= ? THEN visitor END) AS last7, " +
        "COUNT(DISTINCT CASE WHEN day >= ? THEN visitor END) AS last30 " +
        "FROM visitor_days",
    )
      .bind(today, start7, start30)
      .first<{ allTime: number; today: number; last7: number; last30: number }>(),
    env.DB.prepare(
      "SELECT COALESCE(SUM(views), 0) AS allTime, " +
        "COALESCE(SUM(CASE WHEN day = ? THEN views ELSE 0 END), 0) AS today, " +
        "COALESCE(SUM(CASE WHEN day >= ? THEN views ELSE 0 END), 0) AS last7, " +
        "COALESCE(SUM(CASE WHEN day >= ? THEN views ELSE 0 END), 0) AS last30, " +
        "MIN(day) AS firstDay, MAX(day) AS lastDay " +
        "FROM view_days",
    )
      .bind(today, start7, start30)
      .first<{
        allTime: number;
        today: number;
        last7: number;
        last30: number;
        firstDay: string | null;
        lastDay: string | null;
      }>(),
  ]);

  const users = usersResult.results ?? [];
  let regTotal = 0;
  let regToday = 0;
  let reg7 = 0;
  let reg30 = 0;
  const registrationsByDay = new Map<string, number>();
  const recent: Array<{ name: string; createdAt: string }> = [];

  for (const user of users) {
    const day = parseDay(user.createdAt);
    if (!day) continue;
    regTotal += 1;
    if (recent.length < 10) recent.push({ name: user.name, createdAt: String(user.createdAt) });
    if (day === today) regToday += 1;
    if (day >= start7) reg7 += 1;
    if (day >= start30 && day <= today) {
      reg30 += 1;
      registrationsByDay.set(day, (registrationsByDay.get(day) ?? 0) + 1);
    }
  }

  const uniquesByDay = new Map<string, number>();
  for (const row of dayUniquesResult.results ?? []) uniquesByDay.set(row.day, Number(row.n));
  const viewsByDay = new Map<string, number>();
  for (const row of dayViewsResult.results ?? []) viewsByDay.set(row.day, Number(row.views));

  const days = new Set<string>([...uniquesByDay.keys(), ...viewsByDay.keys(), ...registrationsByDay.keys()]);
  const daily: DailyStat[] = [...days]
    .sort()
    .map((day) => ({
      day,
      uniqueVisitors: uniquesByDay.get(day) ?? 0,
      pageViews: viewsByDay.get(day) ?? 0,
      registrations: registrationsByDay.get(day) ?? 0,
    }));

  const regDaily = [...registrationsByDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, count]) => ({ day, count }));

  const visitors = visitorTotals ?? { allTime: 0, today: 0, last7: 0, last30: 0 };
  const views = viewTotals ?? { allTime: 0, today: 0, last7: 0, last30: 0, firstDay: null, lastDay: null };

  return {
    generatedAt: now.toISOString(),
    registrations: {
      total: regTotal,
      today: regToday,
      last7Days: reg7,
      last30Days: reg30,
      daily: regDaily,
      recent,
    },
    visitors: {
      allTime: {
        uniqueVisitors: Number(visitors.allTime ?? 0),
        pageViews: Number(views.allTime ?? 0),
        firstDay: views.firstDay ?? null,
        lastDay: views.lastDay ?? null,
      },
      today: { uniqueVisitors: Number(visitors.today ?? 0), pageViews: Number(views.today ?? 0) },
      last7Days: { uniqueVisitors: Number(visitors.last7 ?? 0), pageViews: Number(views.last7 ?? 0) },
      last30Days: { uniqueVisitors: Number(visitors.last30 ?? 0), pageViews: Number(views.last30 ?? 0) },
      daily,
    },
  };
}
