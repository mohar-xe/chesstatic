import type { ReviewHistoryEntry } from './reviewHistory';
import type { AppUser } from './authClient';

export type SavedGame = {
  id: string;
  pgn: string;
  label: string;
  date: number;
  plies: number;
  opening: string | null;
  result: string | null;
};

export type ProfileStats = {
  reviews: number;
  savedGames: number;
  rating: number;
  ratingGames: number;
  wins: number;
  losses: number;
  draws: number;
};

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    // 204s and non-JSON errors leave payload null.
  }

  if (!response.ok) {
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
    const message =
      (typeof record?.message === 'string' && record.message) ||
      (typeof record?.error === 'string' && record.error) ||
      `Request failed (${response.status})`;
    throw new Error(message);
  }

  return payload as T;
}

export async function fetchCloudReviews(): Promise<ReviewHistoryEntry[]> {
  const data = await request<{ reviews: ReviewHistoryEntry[] }>('/api/reviews');
  return data.reviews;
}

export async function saveCloudReview(input: Omit<ReviewHistoryEntry, 'id'>): Promise<ReviewHistoryEntry> {
  const data = await request<{ review: ReviewHistoryEntry }>('/api/reviews', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.review;
}

export async function deleteCloudReview(id: string): Promise<void> {
  await request<{ ok: boolean }>(`/api/reviews/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function clearCloudReviews(): Promise<void> {
  await request<{ ok: boolean }>('/api/reviews', { method: 'DELETE' });
}

export async function fetchSavedGames(): Promise<SavedGame[]> {
  const data = await request<{ games: SavedGame[] }>('/api/games');
  return data.games;
}

export async function saveCloudGame(input: Omit<SavedGame, 'id'>): Promise<SavedGame> {
  const data = await request<{ game: SavedGame }>('/api/games', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.game;
}

export async function deleteCloudGame(id: string): Promise<void> {
  await request<{ ok: boolean }>(`/api/games/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function fetchProfile(): Promise<{ user: AppUser; stats: ProfileStats }> {
  return request<{ user: AppUser; stats: ProfileStats }>('/api/profile');
}
