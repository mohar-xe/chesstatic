import type { Classification } from '../chess/review';

export type ClassificationMeta = {
  label: string;
  symbol: string;
  /** Hex fallback used for board arrows (SVG attributes can't rely on CSS classes). */
  color: string;
  description: string;
};

export const CLASSIFICATION_META: Record<Classification, ClassificationMeta> = {
  brilliant: {
    label: 'Brilliant',
    symbol: '!!',
    color: '#5eead4',
    description: 'A sound and stunning sacrifice.',
  },
  great: {
    label: 'Great',
    symbol: '!',
    color: '#a9c7ff',
    description: 'A strong move that is clearly the only good option.',
  },
  best: {
    label: 'Best',
    symbol: '★',
    color: '#8fd8c0',
    description: 'The engine’s top choice.',
  },
  excellent: {
    label: 'Excellent',
    symbol: '✓',
    color: '#c7e59a',
    description: 'A very good move with almost no loss.',
  },
  good: {
    label: 'Good',
    symbol: '✓',
    color: '#b1d18a',
    description: 'A reasonable move, though not the best.',
  },
  inaccuracy: {
    label: 'Inaccuracy',
    symbol: '?!',
    color: '#e6c64c',
    description: 'A small slip that gives away some of the advantage.',
  },
  mistake: {
    label: 'Mistake',
    symbol: '?',
    color: '#f2a66b',
    description: 'A serious error that changes the evaluation.',
  },
  blunder: {
    label: 'Blunder',
    symbol: '??',
    color: '#ff9e9e',
    description: 'A game-changing error.',
  },
  forced: {
    label: 'Forced',
    symbol: '→',
    color: '#a9ac9f',
    description: 'The only legal move.',
  },
  book: {
    label: 'Book',
    symbol: '▣',
    color: '#d3bfa0',
    description: 'A known opening move.',
  },
};

/** Order used when rendering the per-player breakdown. */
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
  if (accuracy >= 90) return 'var(--c-best)';
  if (accuracy >= 78) return 'var(--c-good)';
  if (accuracy >= 62) return 'var(--c-inacc)';
  return 'var(--c-blunder)';
}
