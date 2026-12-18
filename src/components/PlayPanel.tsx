import { useEffect, useRef, useState } from 'react';
import { BoardArea } from './BoardArea';
import { MoveList } from './MoveList';
import { useChessGame, type PlayerColor } from '../hooks/useChessGame';
import { importPlayedMoves, type GameImport } from '../chess/game';
import { useEngineStatus } from '../engine/client';

const BOT_LEVELS = [
  { label: 'Beginner', skill: 0 },
  { label: 'Casual', skill: 3 },
  { label: 'Club player', skill: 6 },
  { label: 'Strong', skill: 10 },
  { label: 'Expert', skill: 14 },
  { label: 'Master', skill: 18 },
  { label: 'Full strength', skill: 20 },
];

type Props = {
  onReview: (run: GameImport, label: string) => void;
};

export function PlayPanel({ onReview }: Props) {
  const game = useChessGame();
  const engineStatus = useEngineStatus();
  const [botEnabled, setBotEnabled] = useState(true);
  const [colorPref, setColorPref] = useState<'w' | 'b' | 'random'>('w');
  const [skill, setSkill] = useState(3);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    };
  }, []);

  const { snapshot, config, thinking, orientation } = game;
  const gameOver = snapshot.status !== 'playing';

  const startGame = () => {
    const playerColor: PlayerColor = colorPref === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : colorPref;
    game.newGame({ botEnabled, playerColor, botSkill: skill });
  };

  let statusText: string;
  if (gameOver) {
    const outcome = snapshot.result === '1/2-1/2' ? 'Draw' : snapshot.result === '1-0' ? 'White wins' : 'Black wins';
    statusText = `${snapshot.resultReason} — ${outcome} (${snapshot.result})`;
  } else if (config.botEnabled) {
    if (snapshot.turn === config.playerColor) statusText = 'Your move';
    else statusText = thinking ? 'Engine is thinking…' : 'Engine to move';
  } else {
    statusText = `${snapshot.turn === 'w' ? 'White' : 'Black'} to move`;
  }
  const checkSuffix = !gameOver && snapshot.inCheck ? ' · Check!' : '';

  const handleReview = () => {
    onReview(importPlayedMoves(snapshot.moves), 'Your game');
  };

  const handleCopyPgn = async () => {
    try {
      await navigator.clipboard.writeText(game.getPgn());
      setCopied(true);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can be unavailable on insecure origins; ignore quietly.
    }
  };

  return (
    <div className="play-layout">
      <section className="board-column">
        <div className="board-row">
          <div className="board-wrap">
            <BoardArea
              fen={snapshot.fen}
              orientation={orientation}
              interactive
              lastMove={snapshot.lastMove}
              onMove={game.tryMove}
            />
          </div>
        </div>
        <div className="status-line">
          <span className={`status-dot ${gameOver ? 'over' : snapshot.turn === 'w' ? 'white' : 'black'}`} />
          <span className="status-text">
            {statusText}
            {checkSuffix}
          </span>
          {thinking && <span className="spinner" aria-hidden="true" />}
        </div>
      </section>

      <aside className="side-column">
        <div className="card">
          <h2 className="card-title">New game</h2>
          <div className="seg" role="group" aria-label="Opponent">
            <button type="button" className={botEnabled ? 'active' : ''} onClick={() => setBotEnabled(true)}>
              Play vs bot
            </button>
            <button type="button" className={!botEnabled ? 'active' : ''} onClick={() => setBotEnabled(false)}>
              Two players
            </button>
          </div>
          {botEnabled && (
            <>
              <div className="field">
                <span className="field-label">Your color</span>
                <div className="seg seg-small" role="group" aria-label="Your color">
                  {(
                    [
                      ['w', 'White'],
                      ['random', 'Random'],
                      ['b', 'Black'],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      className={colorPref === value ? 'active' : ''}
                      onClick={() => setColorPref(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <label className="field">
                <span className="field-label">Engine strength</span>
                <select value={skill} onChange={(event) => setSkill(Number(event.target.value))}>
                  {BOT_LEVELS.map((level) => (
                    <option key={level.skill} value={level.skill}>
                      {level.label}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <button type="button" className="btn btn-primary btn-block" onClick={startGame}>
            New game
          </button>
          {botEnabled && engineStatus === 'loading' && (
            <p className="hint">Loading engine (7 MB, first time only)…</p>
          )}
          {botEnabled && engineStatus === 'error' && (
            <p className="hint hint-error">Engine failed to load. Check that /engine/stockfish-lite-single.js is reachable.</p>
          )}
        </div>

        <div className="card">
          <div className="card-header-row">
            <h2 className="card-title">Moves</h2>
            <span className="muted small">{snapshot.moves.length} plies</span>
          </div>
          <MoveList moves={snapshot.moves.map((move) => ({ san: move.san }))} emptyMessage="Make a move to get started." />
          <div className="button-row">
            <button type="button" className="btn" onClick={game.undo} disabled={snapshot.moves.length === 0}>
              Undo
            </button>
            <button type="button" className="btn" onClick={game.flip}>
              Flip
            </button>
            <button type="button" className="btn" onClick={handleCopyPgn} disabled={snapshot.moves.length === 0}>
              {copied ? 'Copied ✓' : 'Copy PGN'}
            </button>
            <button type="button" className="btn btn-danger" onClick={game.resign} disabled={gameOver}>
              Resign
            </button>
          </div>
          <button
            type="button"
            className="btn btn-accent btn-block"
            onClick={handleReview}
            disabled={snapshot.moves.length < 2}
            title={snapshot.moves.length < 2 ? 'Play a few moves first' : undefined}
          >
            Analyze this game
          </button>
        </div>
      </aside>
    </div>
  );
}
