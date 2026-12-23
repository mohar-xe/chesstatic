/**
 * Glicko-2 (Mark Glickman, 2012) for one opponent per rating period.
 * Ratings are stored on the 1500 scale; calculation uses the internal scale
 * (mu = (r - 1500) / 173.7178, phi = RD / 173.7178).
 */

export type RatingState = {
  rating: number;
  rd: number;
  volatility: number;
  games: number;
  wins: number;
  losses: number;
  draws: number;
};

export const DEFAULT_RATING: RatingState = {
  rating: 1500,
  rd: 350,
  volatility: 0.06,
  games: 0,
  wins: 0,
  losses: 0,
  draws: 0,
};

const SCALE = 173.7178;
const TAU = 0.5;
const EPSILON = 1e-6;

function g(phi: number): number {
  return 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
}

function expectedScore(mu: number, muJ: number, phiJ: number): number {
  return 1 / (1 + Math.exp(-g(phiJ) * (mu - muJ)));
}

/** Illinois algorithm from the Glicko-2 paper to find the new volatility. */
function newVolatility(sigma: number, phi: number, v: number, delta: number): number {
  const a = Math.log(sigma * sigma);
  const phi2 = phi * phi;
  const delta2 = delta * delta;
  const tau2 = TAU * TAU;

  const f = (x: number): number => {
    const ex = Math.exp(x);
    const denom = phi2 + v + ex;
    return (ex * (delta2 - phi2 - v - ex)) / (2 * denom * denom) - (x - a) / tau2;
  };

  let A = a;
  let B: number;
  if (delta2 > phi2 + v) {
    B = Math.log(delta2 - phi2 - v);
  } else {
    let k = 1;
    while (f(a - k * TAU) < 0 && k < 1000) k += 1;
    B = a - k * TAU;
  }

  let fA = f(A);
  let fB = f(B);
  let guard = 0;
  while (Math.abs(B - A) > EPSILON && guard < 1000) {
    guard += 1;
    const C = A + ((A - B) * fA) / (fB - fA);
    const fC = f(C);
    if (fC * fB <= 0) {
      A = B;
      fA = fB;
    } else {
      fA /= 2;
    }
    B = C;
    fB = fC;
  }

  return Math.exp(A / 2);
}

/** Update one player's rating from a single game result. `score` is 1, 0.5, or 0. */
export function updateRating(player: RatingState, opponent: RatingState, score: number): RatingState {
  const mu = (player.rating - 1500) / SCALE;
  const phi = player.rd / SCALE;
  const muJ = (opponent.rating - 1500) / SCALE;
  const phiJ = opponent.rd / SCALE;

  const gPhiJ = g(phiJ);
  const e = expectedScore(mu, muJ, phiJ);
  const v = 1 / (gPhiJ * gPhiJ * e * (1 - e));
  const delta = v * gPhiJ * (score - e);

  const sigma = newVolatility(player.volatility, phi, v, delta);

  const phiStar = Math.sqrt(phi * phi + sigma * sigma);
  const phiNew = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const muNew = mu + phiNew * phiNew * gPhiJ * (score - e);

  const rating = muNew * SCALE + 1500;
  const rd = phiNew * SCALE;

  return {
    rating: Math.round(rating * 100) / 100,
    rd: Math.max(30, Math.round(rd * 100) / 100),
    volatility: sigma,
    games: player.games + 1,
    wins: player.wins + (score === 1 ? 1 : 0),
    losses: player.losses + (score === 0 ? 1 : 0),
    draws: player.draws + (score === 0.5 ? 1 : 0),
  };
}

/** Update both players at the same time from pre-game values. */
export function updatePair(
  white: RatingState,
  black: RatingState,
  result: '1-0' | '0-1' | '1/2-1/2',
): { white: RatingState; black: RatingState } {
  const scoreWhite = result === '1-0' ? 1 : result === '0-1' ? 0 : 0.5;
  return {
    white: updateRating(white, black, scoreWhite),
    black: updateRating(black, white, 1 - scoreWhite),
  };
}

export function displayRating(rating: number): number {
  return Math.round(rating);
}
