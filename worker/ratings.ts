import { DEFAULT_RATING, updatePair, type RatingState } from './glicko2';

type RatingRow = {
  rating: number;
  rd: number;
  volatility: number;
  games: number;
  wins: number;
  losses: number;
  draws: number;
};

export async function getPlayerRating(db: D1Database, userId: string): Promise<RatingState> {
  const row = await db
    .prepare('SELECT rating, rd, volatility, games, wins, losses, draws FROM player_ratings WHERE user_id = ?')
    .bind(userId)
    .first<RatingRow>();
  if (!row) return { ...DEFAULT_RATING };
  return {
    rating: Number(row.rating),
    rd: Number(row.rd),
    volatility: Number(row.volatility),
    games: Number(row.games),
    wins: Number(row.wins),
    losses: Number(row.losses),
    draws: Number(row.draws),
  };
}

export async function savePlayerRating(db: D1Database, userId: string, state: RatingState): Promise<void> {
  await db
    .prepare(
      'INSERT INTO player_ratings (user_id, rating, rd, volatility, games, wins, losses, draws, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(user_id) DO UPDATE SET rating = excluded.rating, rd = excluded.rd, ' +
        'volatility = excluded.volatility, games = excluded.games, wins = excluded.wins, ' +
        'losses = excluded.losses, draws = excluded.draws, updated_at = excluded.updated_at',
    )
    .bind(
      userId,
      state.rating,
      state.rd,
      state.volatility,
      state.games,
      state.wins,
      state.losses,
      state.draws,
      Date.now(),
    )
    .run();
}

export type RatingChange = { before: number; after: number; delta: number };

/** Apply one rated game to both signed-in players. Returns null if a player is a guest. */
export async function applyRatedGame(
  db: D1Database,
  whiteId: string,
  blackId: string,
  result: '1-0' | '0-1' | '1/2-1/2',
): Promise<{ w: RatingChange; b: RatingChange; whiteAfter: RatingState; blackAfter: RatingState }> {
  const [whiteBefore, blackBefore] = await Promise.all([getPlayerRating(db, whiteId), getPlayerRating(db, blackId)]);
  const next = updatePair(whiteBefore, blackBefore, result);
  await Promise.all([
    savePlayerRating(db, whiteId, next.white),
    savePlayerRating(db, blackId, next.black),
  ]);
  const change = (before: number, after: number): RatingChange => ({
    before: Math.round(before),
    after: Math.round(after),
    delta: Math.round(after - before),
  });
  return {
    w: change(whiteBefore.rating, next.white.rating),
    b: change(blackBefore.rating, next.black.rating),
    whiteAfter: next.white,
    blackAfter: next.black,
  };
}
