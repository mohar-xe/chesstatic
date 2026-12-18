import type { Classification } from '../chess/review';
import { CLASSIFICATION_META } from './classification';

type Props = {
  classification: Classification;
  size?: 'sm' | 'md';
  withLabel?: boolean;
};

export function ClassificationBadge({ classification, size = 'sm', withLabel = false }: Props) {
  const meta = CLASSIFICATION_META[classification];
  return (
    <span
      className={`bdg ${classification}${size === 'md' ? ' bdg-md' : ''}`}
      title={`${meta.label} — ${meta.description}`}
    >
      <span className="bdg-sym">{meta.symbol}</span>
      {withLabel && <span className="bdg-label">{meta.label}</span>}
    </span>
  );
}
