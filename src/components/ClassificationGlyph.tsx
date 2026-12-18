import type { Classification } from '../chess/review';

type Props = {
  classification: Classification;
};

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2.6,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

function glyph(classification: Classification) {
  switch (classification) {
    case 'brilliant':
      return (
        <path
          fill="currentColor"
          d="M19 9l1.25-2.75L23 5l-2.75-1.25L19 1l-1.25 2.75L15 5l2.75 1.25L19 9zm-7.5.5L9 4 6.5 9.5 1 12l5.5 2.5L9 20l2.5-5.5L17 12l-5.5-2.5zM19 15l-1.25 2.75L15 19l2.75 1.25L19 23l1.25-2.75L23 19l-2.75-1.25L19 15z"
        />
      );
    case 'great':
      return (
        <path
          fill="currentColor"
          d="M11 21h-1l1-7H7.5c-.58 0-.57-.32-.38-.66.19-.34.05-.08.07-.12C8.48 10.94 10.42 7.54 13 3h1l-1 7h3.5c.49 0 .56.33.47.51l-.07.15C12.96 17.55 11 21 11 21z"
        />
      );
    case 'best':
      return (
        <path
          fill="currentColor"
          d="M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"
        />
      );
    case 'excellent':
      return (
        <>
          <path {...stroke} strokeWidth={2.4} d="M2.8 12.6l4.1 4.1 5.9-6.4" />
          <path {...stroke} strokeWidth={2.4} d="M9.7 12.6l4.1 4.1 7.4-8.3" />
        </>
      );
    case 'good':
      return <path {...stroke} d="M4.5 12.7l4.8 4.8 10.2-11" />;
    case 'book':
      return (
        <>
          <path
            fill="currentColor"
            d="M2.6 5.3c3.1-.9 6.2-.6 8.9 1.2v12.4c-2.7-1.8-5.8-2.1-8.9-1.2V5.3z"
          />
          <path
            fill="currentColor"
            d="M21.4 5.3c-3.1-.9-6.2-.6-8.9 1.2v12.4c2.7-1.8 5.8-2.1 8.9-1.2V5.3z"
          />
        </>
      );
    case 'inaccuracy':
      return (
        <text
          x="12"
          y="12.3"
          textAnchor="middle"
          dominantBaseline="central"
          fill="currentColor"
          fontFamily='"Roboto Flex", system-ui, sans-serif'
          fontSize="13"
          fontWeight="800"
          letterSpacing="-0.8"
        >
          ?!
        </text>
      );
    case 'mistake':
      return (
        <text
          x="12"
          y="12.2"
          textAnchor="middle"
          dominantBaseline="central"
          fill="currentColor"
          fontFamily='"Roboto Flex", system-ui, sans-serif'
          fontSize="16"
          fontWeight="800"
        >
          ?
        </text>
      );
    case 'blunder':
      return (
        <text
          x="12"
          y="12.2"
          textAnchor="middle"
          dominantBaseline="central"
          fill="currentColor"
          fontFamily='"Roboto Flex", system-ui, sans-serif'
          fontSize="12.5"
          fontWeight="800"
          letterSpacing="-1"
        >
          ??
        </text>
      );
    case 'forced':
      return (
        <>
          <path {...stroke} d="M4 12h15" />
          <path {...stroke} d="M13.2 6.4 18.8 12l-5.6 5.6" />
        </>
      );
  }
}

/** Crisp, centred classification glyph used by all review badges. */
export function ClassificationGlyph({ classification }: Props) {
  return (
    <svg className="cls-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {glyph(classification)}
    </svg>
  );
}
