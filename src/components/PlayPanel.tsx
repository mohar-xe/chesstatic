import { useEffect, useRef, useState } from 'react';
import { BoardArea } from './BoardArea';
import { MoveList } from './MoveList';
import { MiniPiece } from './pieces';
import { formatRelativeDate } from './classification';
import { useChessGame, type BotEngineKind, type PlayerColor } from '../hooks/useChessGame';
import { importPlayedMoves, type GameImport } from '../chess/game';
import { useEngineStatus } from '../engine/client';
import {
  ensureMaiaModel,
  formatBytes,
  probeMaiaCache,
  useMaiaState,
} from '../bots/maia/client';
import { MAIA_BOTS, getMaiaBot } from '../bots/registry';
import type { AppUser } from '../lib/authClient';
import { deleteCloudGame, fetchSavedGames, saveCloudGame, type SavedGame } from '../lib/cloud';
import { snack } from '../lib/toast';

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
  user: AppUser | null;
  onRequireAuth: () => void;
  onReview: (run: GameImport, label: string) => void;
};

type StripProps = {
  side: PlayerColor;
  name: string;
  tag: string;
  tagClass?: string;
  sub: string;
  status: string;
  active: boolean;
};

function PlayerStrip({ side, name, tag, tagClass, sub, status, active }: StripProps) {
  return (
    <div className={`strip${active ? ' active' : ''}`}>
      <div className="strip-avatar">
        <MiniPiece color={side} />
      </div>
      <div className="strip-id">
        <div className="strip-name">
          {name}
          {tag && <span className={`tag${tagClass ? ` ${tagClass}` : ''}`}>{tag}</span>}
        </div>
        {sub && <div className="strip-sub">{sub}</div>}
      </div>
      {status && <span className="strip-status">{status}</span>}
    </div>
  );
}

export function PlayPanel({ user, onRequireAuth, onReview }: Props) {
  const game = useChessGame();
  const engineStatus = useEngineStatus();
  const [botEnabled, setBotEnabled] = useState(true);
  const [colorPref, setColorPref] = useState<'w' | 'b' | 'random'>('w');
  const [skill, setSkill] = useState(3);
  const [botEngine, setBotEngine] = useState<BotEngineKind>('stockfish');
  const [maiaBotId, setMaiaBotId] = useState<string>(MAIA_BOTS[0]!.id);
  const maia = useMaiaState();
  const selectedMaiaBot = getMaiaBot(maiaBotId);
  const [copied, setCopied] = useState(false);
  const [savedGames, setSavedGames] = useState<SavedGame[]>([]);
  const [savingGame, setSavingGame] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const userId = user?.id ?? null;

  useEffect(() => {
    void probeMaiaCache();
    return () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!userId) {
      setSavedGames([]);
      return;
    }
    let cancelled = false;
    void fetchSavedGames()
      .then((games) => {
        if (!cancelled) setSavedGames(games);
      })
      .catch(() => {
        if (!cancelled) setSavedGames([]);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const { snapshot, config, thinking, orientation } = game;
  const gameOver = snapshot.status !== 'playing';

  const startGame = () => {
    const playerColor: PlayerColor = colorPref === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : colorPref;
    game.newGame({ botEnabled, playerColor, botSkill: skill, botEngine, maiaBotId });
  };

  const handleBotChange = (value: string) => {
    if (value === 'stockfish') {
      setBotEngine('stockfish');
      return;
    }
    const id = value.startsWith('maia:') ? value.slice('maia:'.length) : value;
    setBotEngine('maia');
    setMaiaBotId(id);
    // Start warming the shared model while the player sets up the game.
    void ensureMaiaModel().catch(() => {
      // The client store records the error and the game falls back to Stockfish.
    });
  };

  let statusText: string;
  if (gameOver) {
    const outcome = snapshot.result === '1/2-1/2' ? 'Draw' : snapshot.result === '1-0' ? 'White wins' : 'Black wins';
    statusText = `${snapshot.resultReason} — ${outcome} (${snapshot.result})`;
  } else if (config.botEnabled) {
    if (snapshot.turn === config.playerColor) statusText = 'Your move';
    else if (config.botEngine === 'maia' && maia.status === 'loading') statusText = 'Preparing bot model…';
    else statusText = thinking ? 'Bot is thinking…' : 'Bot to move';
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
      snack('PGN copied to clipboard');
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can be unavailable on insecure origins; ignore quietly.
      snack('Clipboard unavailable in this browser');
    }
  };

  const handleSaveGame = async () => {
    if (!user) {
      onRequireAuth();
      snack('Sign in to save games to your account');
      return;
    }
    if (snapshot.moves.length === 0 || savingGame) return;
    setSavingGame(true);
    try {
      const level = BOT_LEVELS.find((entry) => entry.skill === config.botSkill)?.label ?? 'Stockfish';
      const opponent = config.botEnabled
        ? config.botEngine === 'maia'
          ? getMaiaBot(config.maiaBotId).name
          : `Stockfish (${level})`
        : null;
      const saved = await saveCloudGame({
        pgn: game.getPgn(),
        label: opponent ? `Game vs ${opponent}` : 'Two-player game',
        date: Date.now(),
        plies: snapshot.moves.length,
        opening: null,
        result: snapshot.result,
      });
      setSavedGames((current) => [
        saved,
        ...current.filter((entry) => entry.pgn.trim() !== saved.pgn.trim()),
      ]);
      snack('Game saved to your account');
    } catch (err) {
      snack(err instanceof Error ? `Could not save game: ${err.message}` : 'Could not save game');
    } finally {
      setSavingGame(false);
    }
  };

  const handleLoadGame = (entry: SavedGame) => {
    if (game.loadPgn(entry.pgn)) {
      snack(`Loaded “${entry.label}”`);
      window.scrollTo({ top: 0 });
    } else {
      snack('Could not load that PGN');
    }
  };

  const handleDeleteGame = async (id: string) => {
    const previous = savedGames;
    setSavedGames((current) => current.filter((entry) => entry.id !== id));
    try {
      await deleteCloudGame(id);
    } catch (err) {
      setSavedGames(previous);
      snack(err instanceof Error ? `Could not delete game: ${err.message}` : 'Could not delete game');
    }
  };

  const topSide: PlayerColor = orientation === 'white' ? 'b' : 'w';
  const bottomSide: PlayerColor = orientation === 'white' ? 'w' : 'b';
  const botSide: PlayerColor | null = config.botEnabled ? (config.playerColor === 'w' ? 'b' : 'w') : null;

  const stripFor = (side: PlayerColor): StripProps => {
    const sideToMove = !gameOver && snapshot.turn === side;
    if (config.botEnabled) {
      if (side === botSide) {
        if (config.botEngine === 'maia') {
          const bot = getMaiaBot(config.maiaBotId);
          const sub = bot.games ? `~${bot.rating} Elo · ${bot.games} games` : `~${bot.rating} Elo`;
          return {
            side,
            name: bot.name,
            tag: bot.tag,
            sub,
            status: sideToMove
              ? thinking
                ? maia.status === 'loading'
                  ? 'waking up…'
                  : 'thinking…'
                : 'to move'
              : '',
            active: sideToMove,
          };
        }
        const level = BOT_LEVELS.find((entry) => entry.skill === config.botSkill)?.label ?? 'Bot';
        return {
          side,
          name: 'Stockfish',
          tag: 'Engine',
          sub: level,
          status: sideToMove ? (thinking ? 'thinking…' : 'to move') : '',
          active: sideToMove,
        };
      }
      return {
        side,
        name: 'You',
        tag: 'You',
        tagClass: 'you',
        sub: `Playing ${side === 'w' ? 'White' : 'Black'}`,
        status: sideToMove ? 'your move' : '',
        active: sideToMove,
      };
    }
    return {
      side,
      name: side === 'w' ? 'White' : 'Black',
      tag: '',
      sub: sideToMove ? '' : 'waiting',
      status: sideToMove ? 'to move' : '',
      active: sideToMove,
    };
  };

  const selectedLoading =
    botEnabled &&
    (botEngine === 'stockfish' ? engineStatus === 'loading' : maia.status === 'loading');
  const maiaProgress = maia.total > 0 ? Math.min(100, (maia.loaded / maia.total) * 100) : 0;

  return (
    <div className="play-layout">
      <section className="board-col" aria-label="Board">
        <div className="stack">
          <PlayerStrip {...stripFor(topSide)} />
          <div className="board-row">
            <div className="board-wrap">
              <BoardArea
                fen={snapshot.fen}
                orientation={orientation}
                interactive
                lastMove={snapshot.lastMove}
                lastMoveSan={snapshot.moves[snapshot.moves.length - 1]?.san}
                lastMovePly={snapshot.moves.length - 1}
                onMove={game.tryMove}
                onReviewFinish={handleReview}
              />
            </div>
          </div>
          <PlayerStrip {...stripFor(bottomSide)} />
        </div>

        <div className={`status-bar${gameOver ? ' over' : ''}`} role="status">
          <span className={`status-dot ${gameOver ? 'over' : snapshot.turn === 'w' ? 'white' : 'black'}`} />
          <span className="status-text">
            {statusText}
            {checkSuffix}
          </span>
          {thinking && <span className="spinner" aria-hidden="true" />}
        </div>
      </section>

      <aside className="review-col" aria-label="Game controls">
        <div className="card newgame-card">
          <div className="card-head">
            <span className="card-title">New game</span>
            <div className="spacer" />
            {selectedLoading && <span className="spinner" aria-hidden="true" />}
          </div>
          <div className="segmented" role="group" aria-label="Opponent">
            <button type="button" className={`ripple${botEnabled ? ' active' : ''}`} onClick={() => setBotEnabled(true)}>
              Play vs bot
            </button>
            <button
              type="button"
              className={`ripple${!botEnabled ? ' active' : ''}`}
              onClick={() => setBotEnabled(false)}
            >
              Two players
            </button>
          </div>
          {botEnabled && (
            <>
              <label className="field-stack">
                <span className="field-label">Opponent</span>
                <select
                  value={botEngine === 'maia' ? `maia:${maiaBotId}` : 'stockfish'}
                  onChange={(event) => handleBotChange(event.target.value)}
                >
                  <option value="stockfish">Stockfish 17.1 Lite</option>
                  <optgroup label="Human-like Maia bots">
                    {MAIA_BOTS.map((bot) => (
                      <option key={bot.id} value={`maia:${bot.id}`}>
                        {bot.name} · ~{bot.rating} Elo
                      </option>
                    ))}
                  </optgroup>
                </select>
              </label>
              {botEngine === 'maia' && (
                <div className="bot-card">
                  <div className="bot-card-head">
                    <span className="msr" aria-hidden="true">
                      smart_toy
                    </span>
                    <span className="bot-card-title">{selectedMaiaBot.name}</span>
                    <div className="spacer" />
                    <span className="mini-chip">{selectedMaiaBot.tag}</span>
                    <span className="mini-chip">~{selectedMaiaBot.rating} Elo</span>
                  </div>
                  <p className="bot-desc">{selectedMaiaBot.description}</p>
                  {selectedMaiaBot.games ? (
                    <p className="bot-meta">
                      {selectedMaiaBot.games} rated Chess.com games used to fit the adapter
                    </p>
                  ) : null}
                  {maia.status === 'loading' && (
                    <div className="bot-model">
                      <div
                        className="model-progress"
                        role="progressbar"
                        aria-label="Maia model download"
                        aria-valuemin={0}
                        aria-valuemax={maia.total || 1}
                        aria-valuenow={maia.loaded}
                      >
                        <span style={{ width: `${maiaProgress}%` }} />
                      </div>
                      <span className="bot-status">
                        Downloading model
                        {maia.total > 0
                          ? ` · ${formatBytes(maia.loaded)} / ${formatBytes(maia.total)}`
                          : '…'}
                      </span>
                    </div>
                  )}
                  {maia.status === 'ready' && (
                    <p className="bot-status bot-status-ok">Model ready · runs locally in your browser</p>
                  )}
                  {maia.status === 'error' && (
                    <p className="bot-status bot-status-error">
                      Couldn’t load the model{maia.error ? ` (${maia.error})` : ''}. Moves fall back to
                      Stockfish.
                    </p>
                  )}
                  {maia.status === 'idle' && (
                    <p className="bot-status">
                      {maia.cached
                        ? 'Model cached on this device.'
                        : 'Model downloads now (~27 MB), once per browser.'}
                    </p>
                  )}
                </div>
              )}
              <div className="field-stack">
                <span className="field-label">Your color</span>
                <div className="segmented segmented-small" role="group" aria-label="Your color">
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
                      className={`ripple${colorPref === value ? ' active' : ''}`}
                      onClick={() => setColorPref(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {botEngine === 'stockfish' && (
                <label className="field-stack">
                  <span className="field-label">Engine strength</span>
                  <select value={skill} onChange={(event) => setSkill(Number(event.target.value))}>
                    {BOT_LEVELS.map((level) => (
                      <option key={level.skill} value={level.skill}>
                        {level.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
          <button type="button" className="btn-filled ripple" onClick={startGame}>
            <span className="msr" aria-hidden="true">
              refresh
            </span>
            New game
          </button>
          {botEnabled && botEngine === 'stockfish' && engineStatus === 'loading' && (
            <p className="hint">Loading engine (7 MB, first time only)…</p>
          )}
          {botEnabled && botEngine === 'stockfish' && engineStatus === 'error' && (
            <p className="hint hint-error">
              Engine failed to load. Check that /engine/stockfish-lite-single.js is reachable.
            </p>
          )}
        </div>

        <div className="card moves-card">
          <div className="card-head">
            <span className="card-title">Moves</span>
            <div className="spacer" />
            <button
              type="button"
              className="icon-btn ripple compact"
              onClick={() => void handleSaveGame()}
              disabled={snapshot.moves.length === 0 || savingGame}
              aria-label={user ? 'Save game' : 'Sign in to save game'}
              title={user ? 'Save game to your account' : 'Sign in to save games'}
            >
              <span className="msr" aria-hidden="true">
                {savingGame ? 'sync' : user ? 'bookmark_add' : 'lock'}
              </span>
            </button>
            <span className="mini-chip">
              <span className="msr" aria-hidden="true">
                list
              </span>
              {snapshot.moves.length} plies
            </span>
          </div>
          <MoveList moves={snapshot.moves.map((move) => ({ san: move.san }))} emptyMessage="Make a move to get started." />
          <div className="play-actions">
            <button
              type="button"
              className="btn-tonal ripple"
              onClick={game.undo}
              disabled={snapshot.moves.length === 0}
            >
              <span className="msr" aria-hidden="true">
                undo
              </span>
              Undo
            </button>
            <button type="button" className="btn-tonal ripple" onClick={game.flip}>
              <span className="msr" aria-hidden="true">
                swap_vert
              </span>
              Flip
            </button>
            <button
              type="button"
              className="btn-tonal ripple"
              onClick={handleCopyPgn}
              disabled={snapshot.moves.length === 0}
            >
              <span className="msr" aria-hidden="true">
                content_copy
              </span>
              {copied ? 'Copied' : 'PGN'}
            </button>
            <button
              type="button"
              className="btn-tonal danger ripple"
              onClick={game.resign}
              disabled={gameOver}
            >
              <span className="msr" aria-hidden="true">
                flag
              </span>
              Resign
            </button>
          </div>
          <button
            type="button"
            className="btn-filled ripple"
            onClick={handleReview}
            disabled={snapshot.moves.length < 2}
            title={snapshot.moves.length < 2 ? 'Play a few moves first' : undefined}
          >
            <span className="msr" aria-hidden="true">
              auto_awesome
            </span>
            Analyze this game
          </button>
        </div>

        {user && (
          <div className="card saved-games-card">
            <div className="card-head">
              <span className="card-title">Saved games</span>
              <div className="spacer" />
              <span className="mini-chip" title="Synced to your account">
                <span className="msr" aria-hidden="true">
                  cloud_done
                </span>
                {savedGames.length}
              </span>
            </div>
            {savedGames.length === 0 ? (
              <p className="muted small">
                No saved games yet. Play a few moves and press the bookmark button to keep a game in your account.
              </p>
            ) : (
              <ul className="history-list">
                {savedGames.map((entry) => (
                  <li className="history-item" key={entry.id}>
                    <button
                      type="button"
                      className="history-main ripple"
                      onClick={() => handleLoadGame(entry)}
                      title="Load game on the board"
                    >
                      <span className="history-label">{entry.label}</span>
                      <span className="history-meta">
                        {entry.result ? `${entry.result} · ` : ''}
                        {entry.plies} plies · {formatRelativeDate(entry.date)}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="history-remove ripple"
                      aria-label={`Delete ${entry.label}`}
                      onClick={() => void handleDeleteGame(entry.id)}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
