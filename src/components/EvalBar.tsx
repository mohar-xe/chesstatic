import { evalLabel, winProbabilityWhite, type WhiteEval } from '../chess/review';

type Props = {
  evaluation: WhiteEval | null;
  orientation: 'white' | 'black';
};

/** Vertical advantage bar. White's share is anchored to White's side of the board. */
export function EvalBar({ evaluation, orientation }: Props) {
  const whitePct = evaluation ? winProbabilityWhite(evaluation) : 50;
  const whiteAtBottom = orientation === 'white';
  const label = evalLabel(evaluation);
  const whiteAhead = evaluation ? (evaluation.mate !== null ? evaluation.mate > 0 : evaluation.cp >= 0) : true;
  const labelAtTop = whiteAhead !== whiteAtBottom;

  return (
    <div className="evalbar" role="img" aria-label={`Evaluation ${label}`}>
      <div className="evalbar-track">
        <div
          className="evalbar-white"
          style={{
            height: `${whitePct}%`,
            top: whiteAtBottom ? 'auto' : 0,
            bottom: whiteAtBottom ? 0 : 'auto',
          }}
        />
        <div className="evalbar-mid" />
      </div>
      <span className={`evalbar-label ${labelAtTop ? 'at-top' : 'at-bottom'} ${whiteAhead ? 'white-ahead' : 'black-ahead'}`}>
        {label}
      </span>
    </div>
  );
}
