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
      className={`cls-badge cls-badge-${size}`}
      style={{
        color: meta.color,
        backgroundColor: `${meta.color}1f`,
        borderColor: `${meta.color}55`,
      }}
      title={`${meta.label} — ${meta.description}`}
    >
      <span className="cls-badge-symbol">{meta.symbol}</span>
      {withLabel && <span className="cls-badge-label">{meta.label}</span>}
    </span>
  );
}
