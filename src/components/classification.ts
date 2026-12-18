import type { Classification } from '../chess/review';

export type ClassificationMeta = {
  label: string;
  symbol: string;
  color: string;
  description: string;
};

export const CLASSIFICATION_META: Record<Classification, ClassificationMeta> = {
  brilliant: {
    label: 'Brilliant',
    symbol: '!!',
    color: '#2dd4bf',
    description: 'A sound and stunning sacrifice.',
  },
  great: {
    label: 'Great',
    symbol: '!',
    color: '#60a5fa',
    description: 'A strong move that is clearly the only good option.',
  },
  best: {
    label: 'Best',
    symbol: '★',
    color: '#34d399',
    description: 'The engine’s top choice.',
  },
  excellent: {
    label: 'Excellent',
    symbol: '✓',
    color: '#a3e635',
    description: 'A very good move with almost no loss.',
  },
  good: {
    label: 'Good',
    symbol: '✓',
    color: '#cbd5e1',
    description: 'A reasonable move, though not the best.',
  },
  inaccuracy: {
    label: 'Inaccuracy',
    symbol: '?!',
    color: '#fbbf24',
    description: 'A small slip that gives away some of the advantage.',
  },
  mistake: {
    label: 'Mistake',
    symbol: '?',
    color: '#fb923c',
    description: 'A serious error that changes the evaluation.',
  },
  blunder: {
    label: 'Blunder',
    symbol: '??',
    color: '#f87171',
    description: 'A game-changing error.',
  },
  forced: {
    label: 'Forced',
    symbol: '→',
    color: '#94a3b8',
    description: 'The only legal move.',
  },
  book: {
    label: 'Book',
    symbol: '▤',
    color: '#c084fc',
    description: 'A known opening move.',
  },
};

/** Order used when rendering the per-player summary rows. */
export const CLASSIFICATION_ORDER: Classification[] = [
  'brilliant',
  'great',
  'best',
  'excellent',
  'good',
  'inaccuracy',
  'mistake',
  'blunder',
  'forced',
  'book',
];

export function formatRelativeDate(timestamp: number): string {
  const diff = Date.now() - timestamp;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d ago`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function accuracyColor(accuracy: number): string {
  if (accuracy >= 90) return '#34d399';
  if (accuracy >= 78) return '#a3e635';
  if (accuracy >= 62) return '#fbbf24';
  return '#f87171';
}
