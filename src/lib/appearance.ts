/** Accent colour presets for the Settings dialog. Icy blue is the default. */

export type Accent = 'ice' | 'olive' | 'rose' | 'amber' | 'violet';

export type AccentOption = {
  id: Accent;
  label: string;
  /** CSS background used for the swatch in Settings. */
  swatch: string;
};

export const DEFAULT_ACCENT: Accent = 'ice';
export const ACCENT_STORAGE_KEY = 'chesstatic-accent';

export const ACCENTS: readonly AccentOption[] = [
  { id: 'ice', label: 'Icy blue', swatch: 'linear-gradient(135deg, #cbe7fa, #1d6b96)' },
  { id: 'olive', label: 'Olive green', swatch: 'linear-gradient(135deg, #cdeda3, #4c662b)' },
  { id: 'rose', label: 'Rose', swatch: 'linear-gradient(135deg, #ffd8e7, #9c3d6f)' },
  { id: 'amber', label: 'Amber', swatch: 'linear-gradient(135deg, #ffe2a8, #7d5a00)' },
  { id: 'violet', label: 'Violet', swatch: 'linear-gradient(135deg, #e5ddff, #5d49c4)' },
];

export function isAccent(value: unknown): value is Accent {
  return ACCENTS.some((option) => option.id === value);
}
