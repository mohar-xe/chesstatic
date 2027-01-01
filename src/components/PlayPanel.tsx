import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BoardArea } from './BoardArea';
import { BlindMoveInput } from './BlindMoveInput';
import { BlindToggle } from './BlindToggle';
import { MoveList } from './MoveList';
import { DemoBoard } from './DemoBoard';
import { MultiplayerPanel } from './MultiplayerPanel';
import { EvalBar } from './EvalBar';
import { EvalToggle } from './EvalToggle';
import { MiniPiece } from './pieces';
import { TypedMoveSheet } from './TypedMoveSheet';
import { formatRelativeDate } from './classification';
import type { MoveOption } from '../chess/blind';
import { useChessGame, type BotEngineKind, type GameMode, type PlayerColor } from '../hooks/useChessGame';
import { VoiceMoveButton } from '../voice/VoiceMoveButton';
import type { VoiceMoveSnapshot } from '../voice/session';
import { applyVoiceMoveToGame, botVoiceGate, localVoiceGate } from '../voice/surfaces';
import { useLiveEval } from '../hooks/useLiveEval';
import { importPlayedMoves, type GameImport } from '../chess/game';
import { useEngineStatus } from '../engine/client';
import {
  ensureMaiaModel,
  formatBytes,
  probeMaiaCache,
  useMaiaState,
} from '../bots/maia/client';
import { MAIA_BOTS, botRatingLabel, getMaiaBot } from '../bots/registry';
import type { AppUser } from '../lib/authClient';
import { deleteCloudGame, fetchSavedGames, saveCloudGame, type SavedGame } from '../lib/cloud';
import { snack } from '../lib/toast';
import { ROOM_CODE_RE } from '../lib/multiplayer';
import { FallbackPrompt, ProcessingSourceChip } from '../inference/FallbackPrompt';
import { inferencePromptCopy } from '../inference/policy';

const BOT_LEVELS = [
  { label: 'Beginner', skill: 0 },
  { label: 'Casual', skill: 3 },
  { label: 'Club player', skill: 6 },
  { label: 'Strong', skill: 10 },
  { label: 'Expert', skill: 14 },
  { label: 'Master', skill: 18 },
  { label: 'Full strength', skill: 20 },
];

type Stage = 'menu' | 'bots' | 'local' | 'game' | 'multi';
type LeaveAction = 'home' | 'rematch' | 'bots';

function leaveCopy(action: Exclude<LeaveAction, never>) {
  if (action === 'rematch') {
    return {
      title: 'Start a new game?',
      text: 'Your game is still in progress. Starting a new game will stop the bot and resign the current game.',
      confirm: 'Resign & rematch',
    };
  }
  if (action === 'bots') {
    return {
      title: 'Change opponent?',
      text: 'Your game is still in progress. Changing opponent will stop the bot and resign the current game.',
      confirm: 'Resign & change opponent',
    };
  }
  return {
    title: 'Leave this game?',
    text: 'Your game is still in progress. Leaving will stop the bot and resign the game.',
    confirm: 'Resign & go home',
  };
}

type BotOption = {
  key: string;
  engine: BotEngineKind;
  maiaBotId: string | null;
  name: string;
  title?: string;
  meta: string;
  rating: string;
  description: string;
  icon: string;
  avatar?: string;
};

const BOT_OPTIONS: readonly BotOption[] = [
  ...MAIA_BOTS.map((bot) => ({
    key: `maia:${bot.id}`,
    engine: 'maia' as const,
    maiaBotId: bot.id,
    name: bot.name,
    title: bot.title,
    meta: bot.kind === 'friend' ? 'Friend bot' : 'House bot',
    rating: botRatingLabel(bot),
    description: bot.description,
    icon: 'smart_toy',
    avatar: bot.avatar,
  })),
  {
    key: 'stockfish',
    engine: 'stockfish',
    maiaBotId: null,
    name: 'Stockfish 17.1 Lite',
    meta: 'Engine',
    rating: '7 levels',
    description:
      'The strong open-source engine running in your browser. Pick a strength level in the next step.',
    icon: 'memory',
  },
];

function findOption(key: string | null): BotOption | null {
  return BOT_OPTIONS.find((option) => option.key === key) ?? null;
}

type Props = {
  user: AppUser | null;
  onRequireAuth: () => void;
  onReview: (run: GameImport, label: string) => void;
  /** Reports whether a live game is in progress, to lock Game Review. */
  onActiveGameChange?: (active: boolean) => void;
  /** Incremented by the topbar brand to request the home screen. */
  homeRequest?: number;
};

type StripProps = {
  side: PlayerColor;
  name: string;
  tag: string;
  tagClass?: string;
  sub: string;
  status: string;
  active: boolean;
  avatar?: string;
  avatarAlt?: string;
};

function PlayerStrip({ side, name, tag, tagClass, sub, status, active, avatar, avatarAlt }: StripProps) {
  return (
    <div className={`strip${active ? ' active' : ''}`}>
      <div className="strip-avatar">
        {avatar ? <img src={avatar} alt={avatarAlt ?? ''} /> : <MiniPiece color={side} />}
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

export function PlayPanel({ user, onRequireAuth, onReview, onActiveGameChange, homeRequest = 0 }: Props) {
  const game = useChessGame();
  const engineStatus = useEngineStatus();
  const [pendingRoom, setPendingRoom] = useState<string | null>(() => {
    const raw = new URLSearchParams(window.location.search).get('room');
    const code = raw?.trim().toUpperCase() ?? '';
    return ROOM_CODE_RE.test(code) ? code : null;
  });
  const [stage, setStage] = useState<Stage>(() => (pendingRoom ? 'multi' : 'menu'));
  const [pendingLeave, setPendingLeave] = useState<LeaveAction | null>(null);
  const [colorPref, setColorPref] = useState<'w' | 'b' | 'random'>('w');
  const [skill, setSkill] = useState(3);
  const [gameMode, setGameMode] = useState<GameMode>('professional');
  const [evalBar, setEvalBar] = useState(false);
  const [blindMode, setBlindMode] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const maia = useMaiaState();
  const [copied, setCopied] = useState(false);
  const [savedGames, setSavedGames] = useState<SavedGame[]>([]);
  const [savingGame, setSavingGame] = useState(false);
  const [multiActive, setMultiActive] = useState(false);
  const [voiceHighlight, setVoiceHighlight] = useState<MoveOption | null>(null);
  const [typedMoveOpen, setTypedMoveOpen] = useState(false);
  const [typedMoveHeard, setTypedMoveHeard] = useState<string | null>(null);
  const [blindFocusRequest, setBlindFocusRequest] = useState(0);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const homeHandledRef = useRef(homeRequest);
  const userId = user?.id ?? null;
  const handleVoiceHighlight = useCallback((move: MoveOption | null) => {
    setVoiceHighlight(move);
  }, []);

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

  const { snapshot, config, gameId, thinking, orientation } = game;
  const liveEvalEnabled =
    stage === 'game' && config.showEval && !config.blind && (!config.botEnabled || config.gameMode === 'friendly');
  const liveEval = useLiveEval(liveEvalEnabled, snapshot.fen, config.botEnabled && thinking);
  const gameOver = snapshot.status !== 'playing';
  const selectedOption = findOption(selectedKey);
  const activeMaiaBot = config.botEnabled && config.botEngine === 'maia' ? getMaiaBot(config.maiaBotId) : null;
  const voiceGameId = `game-${gameId}`;
  const voiceGate = config.botEnabled
    ? botVoiceGate({
        gameOver,
        playerTurn: snapshot.turn === config.playerColor,
        botThinking: thinking,
        botPaused: Boolean(game.botFallback || game.botStalled),
        blind: config.blind,
      })
    : localVoiceGate({ gameOver, blind: config.blind });
  const voiceArrows = useMemo(
    () =>
      voiceHighlight
        ? [{ startSquare: voiceHighlight.from, endSquare: voiceHighlight.to, color: '#ffc857' }]
        : [],
    [voiceHighlight],
  );

  // The topbar brand asks for the home screen. A live game needs confirmation first.
  useEffect(() => {
    if (homeRequest === homeHandledRef.current) return;
    homeHandledRef.current = homeRequest;
    if (stage === 'multi') return;
    if (stage === 'game' && snapshot.status === 'playing') {
      setPendingLeave('home');
      return;
    }
    setTypedMoveOpen(false);
    setTypedMoveHeard(null);
    if (stage === 'game') game.abandon();
    setStage('menu');
  }, [homeRequest, stage, snapshot.status]);

  // Starting a game from a scrolled setup screen must show the board from the top.
  useEffect(() => {
    if (stage === 'game') window.scrollTo({ top: 0 });
  }, [stage]);

  const liveGame = (stage === 'game' && snapshot.status === 'playing') || (stage === 'multi' && multiActive);
  useEffect(() => {
    onActiveGameChange?.(liveGame);
  }, [liveGame, onActiveGameChange]);
  useEffect(() => () => onActiveGameChange?.(false), [onActiveGameChange]);

  useEffect(() => {
    if (!pendingLeave) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPendingLeave(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingLeave]);

  const closeTypedMove = () => {
    setTypedMoveOpen(false);
    setTypedMoveHeard(null);
  };

  const confirmLeave = () => {
    const action = pendingLeave;
    setPendingLeave(null);
    closeTypedMove();
    if (game.snapshot.status === 'playing') game.resign();
    else game.abandon();
    if (action === 'rematch') {
      rematch();
      return;
    }
    if (action === 'bots') {
      openBotPicker();
      return;
    }
    setStage('menu');
  };

  const leaveGame = () => {
    if (snapshot.status !== 'playing') {
      closeTypedMove();
      game.abandon();
      setStage('menu');
      return;
    }
    setPendingLeave('home');
  };

  const requestRematch = () => {
    if (snapshot.status === 'playing') {
      setPendingLeave('rematch');
      return;
    }
    rematch();
  };

  const requestChangeOpponent = () => {
    if (snapshot.status === 'playing') {
      setPendingLeave('bots');
      return;
    }
    openBotPicker();
  };


  const selectBot = (option: BotOption) => {
    setSelectedKey(option.key);
    if (option.engine === 'maia') {
      // Start warming the shared model while the player sets up the game.
      void ensureMaiaModel().catch(() => {
        // The client store records the error and the game falls back to Stockfish.
      });
    }
  };

  const startBotGame = () => {
    if (!selectedOption) return;
    closeTypedMove();
    const playerColor: PlayerColor = colorPref === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : colorPref;
    game.newGame({
      botEnabled: true,
      playerColor,
      botSkill: skill,
      botEngine: selectedOption.engine,
      maiaBotId: selectedOption.maiaBotId,
      gameMode,
      showEval: gameMode === 'friendly' ? evalBar : false,
      blind: blindMode,
    });
    setStage('game');
  };

  const startLocalGame = () => {
    closeTypedMove();
    game.newGame({
      botEnabled: false,
      playerColor: 'w',
      gameMode: 'friendly',
      showEval: evalBar,
      blind: blindMode,
    });
    setStage('game');
  };

  const rematch = () => {
    const playerColor: PlayerColor = config.botEnabled ? config.playerColor : 'w';
    game.newGame({
      botEnabled: config.botEnabled,
      playerColor,
      botSkill: config.botSkill,
      botEngine: config.botEngine,
      maiaBotId: config.maiaBotId,
      gameMode: config.gameMode,
      showEval: config.showEval,
      blind: config.blind,
    });
  };

  const openBotPicker = () => {
    closeTypedMove();
    game.abandon();
    setSelectedKey(
      config.botEnabled
        ? config.botEngine === 'maia'
          ? `maia:${config.maiaBotId}`
          : 'stockfish'
        : null,
    );
    setStage('bots');
  };

  let statusText: string;
  if (gameOver) {
    const outcome = snapshot.result === '1/2-1/2' ? 'Draw' : snapshot.result === '1-0' ? 'White wins' : 'Black wins';
    statusText = `${snapshot.resultReason} — ${outcome} (${snapshot.result})`;
  } else if (config.botEnabled) {
    if (snapshot.turn === config.playerColor) statusText = 'Your move';
    else if (game.botFallback || game.botStalled) statusText = 'Bot turn paused — choose how to continue';
    else if (config.botEngine === 'maia' && maia.status === 'loading' && game.botSource === 'on-device') {
      statusText = 'Preparing bot model…';
    } else statusText = thinking ? 'Bot is thinking…' : 'Bot to move';
  } else {
    statusText = `${snapshot.turn === 'w' ? 'White' : 'Black'} to move`;
  }
  const checkSuffix = !gameOver && snapshot.inCheck ? ' · Check!' : '';
  const stalledCopy = game.botStalled
    ? inferencePromptCopy(game.botStalled.signal, 'bot', { retryAfterMs: game.botStalled.retryAfterMs })
    : null;

  const handleReview = () => {
    if (snapshot.status === 'playing') {
      snack('Finish the game before you analyze it');
      return;
    }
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

  const handleVoiceConfirm = (move: MoveOption, voiceSnapshot: VoiceMoveSnapshot): boolean => {
    if (
      voiceSnapshot.gameId !== voiceGameId ||
      voiceSnapshot.fen !== snapshot.fen ||
      voiceSnapshot.turn !== snapshot.turn ||
      voiceSnapshot.ply !== snapshot.moves.length
    ) {
      return false;
    }
    return applyVoiceMoveToGame(game.tryMove, move);
  };

  const handleVoiceRequestTypeMove = (heard?: string) => {
    if (config.blind) {
      // Blindfold already has the typed BlindMoveInput in the panel; just focus it.
      setBlindFocusRequest((current) => current + 1);
      return;
    }
    setTypedMoveHeard(heard ?? null);
    setTypedMoveOpen(true);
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
          const rating = botRatingLabel(bot);
          return {
            side,
            name: bot.name,
            tag: bot.title ?? bot.tag,
            tagClass: bot.title ? 'gm' : undefined,
            sub: rating,
            avatar: bot.avatar ? `${import.meta.env.BASE_URL || '/'}${bot.avatar}` : undefined,
            avatarAlt: `${bot.name} avatar`,
            status: sideToMove
              ? thinking
                ? maia.status === 'loading' && game.botSource === 'on-device'
                  ? 'waking up…'
                  : 'thinking…'
                : game.botFallback || game.botStalled
                  ? 'paused'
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
          status: sideToMove
            ? thinking
              ? 'thinking…'
              : game.botFallback || game.botStalled
                ? 'paused'
                : 'to move'
            : '',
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

  const maiaProgress = maia.total > 0 ? Math.min(100, (maia.loaded / maia.total) * 100) : 0;
  const setupLoading =
    selectedOption?.engine === 'stockfish' ? engineStatus === 'loading' : maia.status === 'loading';

  if (stage === 'menu') {
    return (
      <div className="play-lobby play-lobby-split">
        <section className="lobby-board" aria-label="Sample game preview">
          <DemoBoard />
        </section>
        <section className="lobby-options" aria-label="Play modes">
          <header className="lobby-head">
            <h1 className="lobby-title">Play</h1>
            <p className="lobby-sub">Choose how you want to play.</p>
          </header>
          <div className="lobby-grid">
            <button type="button" className="card mode-card ripple" onClick={() => setStage('bots')}>
              <span className="mode-icon" aria-hidden="true">
                <span className="msr">smart_toy</span>
              </span>
              <span className="mode-body">
                <span className="mode-name">Play vs Bots</span>
                <span className="mode-desc">Play Stockfish or human-like bots at different ratings.</span>
              </span>
              <span className="msr mode-arrow" aria-hidden="true">
                chevron_right
              </span>
            </button>
            <button type="button" className="card mode-card ripple" onClick={() => setStage('local')}>
              <span className="mode-icon" aria-hidden="true">
                <span className="msr">sports_esports</span>
              </span>
              <span className="mode-body">
                <span className="mode-name">Two players</span>
                <span className="mode-desc">Pass and play with a friend on this device.</span>
              </span>
              <span className="msr mode-arrow" aria-hidden="true">
                chevron_right
              </span>
            </button>
            <button type="button" className="card mode-card ripple" onClick={() => setStage('multi')}>
              <span className="mode-icon" aria-hidden="true">
                <span className="msr">groups</span>
              </span>
              <span className="mode-body">
                <span className="mode-name">Multiplayer</span>
                <span className="mode-desc">Play a friend or a random opponent online in real time.</span>
              </span>
              <span className="msr mode-arrow" aria-hidden="true">
                chevron_right
              </span>
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (stage === 'bots') {
    return (
      <div className="play-lobby">
        <header className="lobby-head lobby-head-row">
          <button
            type="button"
            className="icon-btn ripple"
            onClick={() => setStage('menu')}
            aria-label="Back to play menu"
            title="Back"
          >
            <span className="msr" aria-hidden="true">
              arrow_back
            </span>
          </button>
          <div>
            <h1 className="lobby-title">Choose your opponent</h1>
            <p className="lobby-sub">Pick a bot, then choose your color.</p>
          </div>
        </header>

        <div className="bot-grid">
          {BOT_OPTIONS.map((option) => {
            const selected = selectedKey === option.key;
            return (
              <button
                key={option.key}
                type="button"
                className={`card bot-option ripple${selected ? ' selected' : ''}`}
                onClick={() => selectBot(option)}
                aria-pressed={selected}
              >
                <span className="bot-avatar" aria-hidden="true">
                  {option.avatar ? (
                    <img src={option.avatar.startsWith('http') ? option.avatar : `${import.meta.env.BASE_URL || '/'}${option.avatar}`} alt="" />
                  ) : (
                    <span className="msr">{option.icon}</span>
                  )}
                </span>
                <span className="bot-option-body">
                  <span className="bot-option-name">
                    {option.title && <span className="tag gm">{option.title}</span>}
                    {option.name}
                  </span>
                  <span className="bot-option-meta">{option.meta}</span>
                </span>
                <span className="bot-option-rating">{option.rating}</span>
              </button>
            );
          })}
        </div>

        {selectedOption && (
          <div className="card setup-card">
            <div className="card-head">
              {selectedOption.avatar && (
                <img
                  className="setup-avatar"
                  src={selectedOption.avatar.startsWith('http') ? selectedOption.avatar : `${import.meta.env.BASE_URL || '/'}${selectedOption.avatar}`}
                  alt={`${selectedOption.name} avatar`}
                />
              )}
              <span className="card-title">
                {selectedOption.title && <span className="tag gm">{selectedOption.title}</span>}
                {selectedOption.name}
              </span>
              <div className="spacer" />
              {setupLoading && <span className="spinner" aria-hidden="true" />}
              <span className="mini-chip">{selectedOption.rating}</span>
            </div>
            <p className="bot-desc">{selectedOption.description}</p>

            {selectedOption.engine === 'maia' && (
              <div className="bot-model">
                {maia.status === 'loading' && (
                  <>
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
                  </>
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

            {selectedOption.engine === 'stockfish' && engineStatus === 'loading' && (
              <p className="hint">Loading engine (7 MB, first time only)…</p>
            )}
            {selectedOption.engine === 'stockfish' && engineStatus === 'error' && (
              <p className="hint hint-error">
                Engine failed to load. Check that /engine/stockfish-lite-single.js is reachable.
              </p>
            )}

            <div className="divider" />

            <div className="field-stack">
              <span className="field-label">Game mode</span>
              <div className="segmented segmented-small" role="group" aria-label="Game mode">
                {(
                  [
                    ['professional', 'Professional'],
                    ['friendly', 'Friendly'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={`ripple${gameMode === value ? ' active' : ''}`}
                    onClick={() => setGameMode(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="hint game-mode-hint">
                {gameMode === 'friendly'
                  ? 'Takebacks allowed — undo your move and the bot’s reply.'
                  : 'No takebacks — undo is disabled.'}
              </p>
              {gameMode === 'friendly' && (
                <EvalToggle checked={evalBar} onChange={setEvalBar} />
              )}
            </div>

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

            {selectedOption.engine === 'stockfish' && (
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

            <BlindToggle checked={blindMode} onChange={setBlindMode} />

            <button type="button" className="btn-filled ripple" onClick={startBotGame}>
              <span className="msr" aria-hidden="true">
                sports_esports
              </span>
              Play
            </button>
          </div>
        )}
      </div>
    );
  }

  if (stage === 'local') {
    return (
      <div className="play-lobby">
        <header className="lobby-head lobby-head-row">
          <button
            type="button"
            className="icon-btn ripple"
            onClick={() => setStage('menu')}
            aria-label="Back to play menu"
            title="Back"
          >
            <span className="msr" aria-hidden="true">
              arrow_back
            </span>
          </button>
          <div>
            <h1 className="lobby-title">Two players</h1>
            <p className="lobby-sub">Pass and play with a friend on this device.</p>
          </div>
        </header>

        <div className="card setup-card">
          <p className="bot-desc">
            White moves first. Takebacks are allowed in this casual game.
          </p>
          <EvalToggle checked={evalBar} onChange={setEvalBar} />
          <BlindToggle checked={blindMode} onChange={setBlindMode} />
          <button type="button" className="btn-filled ripple" onClick={startLocalGame}>
            <span className="msr" aria-hidden="true">
              sports_esports
            </span>
            Start game
          </button>
        </div>
      </div>
    );
  }

  if (stage === 'multi') {
    return (
      <MultiplayerPanel
        user={user}
        initialRoom={pendingRoom}
        homeRequest={homeRequest}
        onBack={() => {
          setPendingRoom(null);
          setStage('menu');
        }}
        onRequireAuth={onRequireAuth}
        onReview={onReview}
        onActiveGameChange={setMultiActive}
      />
    );
  }

  return (
    <>
    <div className="play-layout">
      {config.blind ? (
        <section className="board-col blind-col" aria-label="Blindfold mode">
          <div className="stack">
            <PlayerStrip {...stripFor(topSide)} />
            <div className="blind-panel card">
              <div className="blind-head">
                <span className="blind-badge">
                  <span className="msr" aria-hidden="true">
                    visibility_off
                  </span>
                  Blindfold
                </span>
                <span className="muted small">Board hidden — play by move notation</span>
              </div>
              <p className="blind-lastmove">
                {snapshot.moves.length > 0 ? (
                  <>
                    Last move: <b>{snapshot.moves[snapshot.moves.length - 1].san}</b>
                  </>
                ) : (
                  'No moves yet. Start with a move such as e4 or Nf3.'
                )}
              </p>
              <BlindMoveInput
                key={snapshot.fen}
                fen={snapshot.fen}
                active={voiceGate.active}
                onMove={game.tryMove}
                inactiveHint={voiceGate.inactiveHint}
                focusRequest={blindFocusRequest}
              />
              <VoiceMoveButton
                fen={snapshot.fen}
                turn={snapshot.turn}
                ply={snapshot.moves.length}
                active={voiceGate.active}
                surface={voiceGate.surface}
                gameId={voiceGameId}
                onConfirmMove={handleVoiceConfirm}
                onRequestTypeMove={handleVoiceRequestTypeMove}
                inactiveHint={voiceGate.inactiveHint}
                boardVisible={false}
              />
            </div>
            <PlayerStrip {...stripFor(bottomSide)} />
          </div>

          <div className={`status-bar${gameOver ? ' over' : ''}`} role="status">
            <span className={`status-dot ${gameOver ? 'over' : snapshot.turn === 'w' ? 'white' : 'black'}`} />
            <span className="status-text">
              {statusText}
              {checkSuffix}
            </span>
            {config.botEnabled && game.botSource ? <ProcessingSourceChip source={game.botSource} /> : null}
            {thinking && <span className="spinner" aria-hidden="true" />}
          </div>
        </section>
      ) : (
        <section className="board-col" aria-label="Board">
          <div className="stack">
            <PlayerStrip {...stripFor(topSide)} />
            <div className="board-row">
              {liveEvalEnabled && <EvalBar evaluation={liveEval} orientation={orientation} />}
              <div className="board-wrap">
                <BoardArea
                  fen={snapshot.fen}
                  orientation={orientation}
                  interactive
                  lastMove={snapshot.lastMove}
                  lastMoveSan={snapshot.moves[snapshot.moves.length - 1]?.san}
                  lastMovePly={snapshot.moves.length - 1}
                  arrows={voiceArrows}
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
            {config.botEnabled && game.botSource ? <ProcessingSourceChip source={game.botSource} /> : null}
            {thinking && <span className="spinner" aria-hidden="true" />}
          </div>
          <div className="voice-move-bar">
            <VoiceMoveButton
              fen={snapshot.fen}
              turn={snapshot.turn}
              ply={snapshot.moves.length}
              active={voiceGate.active}
              surface={voiceGate.surface}
              gameId={voiceGameId}
              onConfirmMove={handleVoiceConfirm}
              onRequestTypeMove={handleVoiceRequestTypeMove}
              boardVisible
              onHighlightMove={handleVoiceHighlight}
              inactiveHint={voiceGate.inactiveHint}
            />
          </div>
        </section>
      )}

      <aside className="review-col" aria-label="Game controls">
        <div className="card newgame-card">
          <div className="card-head">
            <button
              type="button"
              className="icon-btn ripple compact"
              onClick={leaveGame}
              aria-label="Back to play menu"
              title="Play menu"
            >
              <span className="msr" aria-hidden="true">
                arrow_back
              </span>
            </button>
            <span className="card-title">Game</span>
            <div className="spacer" />
            {config.botEnabled && config.botEngine === 'maia' && maia.status === 'loading' && (
              <span className="spinner" aria-hidden="true" />
            )}
          </div>
          <div className="bot-card">
            <div className="bot-card-head">
              {config.botEnabled ? (
                config.botEngine === 'maia' && activeMaiaBot ? (
                  <>
                    <span className="bot-card-title">
                      {activeMaiaBot.title && <span className="tag gm">{activeMaiaBot.title}</span>}
                      {activeMaiaBot.name}
                    </span>
                    <div className="spacer" />
                    <span className="mini-chip">{botRatingLabel(activeMaiaBot)}</span>
                  </>
                ) : (
                  <>
                    <span className="bot-card-title">Stockfish 17.1 Lite</span>
                    <div className="spacer" />
                    <span className="mini-chip">
                      {BOT_LEVELS.find((entry) => entry.skill === config.botSkill)?.label ?? 'Bot'}
                    </span>
                  </>
                )
              ) : (
                <span className="bot-card-title">Two players on this device</span>
              )}
            </div>
            <p className="bot-meta">
              {config.botEnabled
                ? `You play ${config.playerColor === 'w' ? 'White' : 'Black'}`
                : 'White moves first'}
              {' · '}
              {config.gameMode === 'friendly' ? 'Friendly · takebacks on' : 'Professional'}
              {config.blind ? ' · Blindfold' : ''}
            </p>
            {config.botEnabled && game.botNotice ? (
              <p className="hint bot-server-notice" role="status">
                {game.botNotice}
              </p>
            ) : null}
            {config.botEnabled && game.botStalled && stalledCopy ? (
              <div className="bot-fallback-stalled" role="alert">
                <p className="hint">
                  Bot turn paused: {stalledCopy.title}. No move was played.
                </p>
                <div className="bot-fallback-actions">
                  <button type="button" className="btn-filled ripple" onClick={game.retryBotServer}>
                    Retry server
                  </button>
                  <button type="button" className="btn-tonal ripple" onClick={game.useOnDeviceBot}>
                    Use on-device engine
                  </button>
                </div>
              </div>
            ) : null}
          </div>
          <button type="button" className="btn-filled ripple" onClick={requestRematch}>
            <span className="msr" aria-hidden="true">
              refresh
            </span>
            {config.botEnabled ? 'Rematch' : 'New game'}
          </button>
          {config.botEnabled && (
            <button type="button" className="btn-tonal btn-block ripple change-bot" onClick={requestChangeOpponent}>
              <span className="msr" aria-hidden="true">
                swap_horiz
              </span>
              Change opponent
            </button>
          )}
          {config.botEnabled && config.botEngine === 'stockfish' && engineStatus === 'loading' && (
            <p className="hint">Loading engine (7 MB, first time only)…</p>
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
              disabled={snapshot.moves.length === 0 || config.gameMode !== 'friendly'}
              title={
                config.gameMode === 'friendly' ? 'Take back your last move' : 'Undo is off in Professional mode'
              }
            >
              <span className="msr" aria-hidden="true">
                undo
              </span>
              Undo
            </button>
            {!config.blind && (
              <button type="button" className="btn-tonal ripple" onClick={game.flip}>
                <span className="msr" aria-hidden="true">
                  swap_vert
                </span>
                Flip
              </button>
            )}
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
            disabled={snapshot.status === 'playing' || snapshot.moves.length < 2}
            title={
              snapshot.status === 'playing'
                ? 'Finish the game to analyze it'
                : snapshot.moves.length < 2
                  ? 'Play a few moves first'
                  : undefined
            }
          >
            <span className="msr" aria-hidden="true">
              {snapshot.status === 'playing' ? 'lock' : 'auto_awesome'}
            </span>
            Analyze this game
          </button>
          {snapshot.status === 'playing' && (
            <p className="hint">Game Review unlocks when the game ends.</p>
          )}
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

    {config.botEnabled && game.botFallback && (
      <FallbackPrompt
        open
        operation="bot"
        signal={game.botFallback.signal}
        onUseOnDevice={game.useOnDeviceBot}
        onRetry={game.retryBotServer}
        onDismiss={game.dismissBotFallback}
        onDeviceDownloadLabel={
          config.botEngine === 'maia' ? 'Maia model (~27 MB)' : 'Stockfish engine (~7 MB)'
        }
        retryAfterMs={game.botFallback.retryAfterMs}
      />
    )}

    {!config.blind && typedMoveOpen && (
      <TypedMoveSheet
        fen={snapshot.fen}
        active={voiceGate.active}
        onMove={game.tryMove}
        onClose={closeTypedMove}
        initialQuery={typedMoveHeard ?? undefined}
        inactiveHint={voiceGate.inactiveHint}
      />
    )}

    {pendingLeave && (
      <div
        className="scrim open"
        role="dialog"
        aria-modal="true"
        aria-labelledby="leaveTitle"
        onClick={(event) => {
          if (event.target === event.currentTarget) setPendingLeave(null);
        }}
      >
        <div className="dialog">
          <div className="dialog-head">
            <h2 id="leaveTitle">
              <span className="msr" aria-hidden="true">
                flag
              </span>
              {leaveCopy(pendingLeave).title}
            </h2>
            <button
              type="button"
              className="icon-btn compact ripple"
              onClick={() => setPendingLeave(null)}
              aria-label="Close"
            >
              <span className="msr" aria-hidden="true">
                close
              </span>
            </button>
          </div>
          <p>{leaveCopy(pendingLeave).text}</p>
          <div className="dialog-actions">
            <button type="button" className="btn-text ripple" onClick={() => setPendingLeave(null)}>
              Keep playing
            </button>
            <div className="spacer" />
            <button type="button" className="btn-tonal danger ripple" onClick={confirmLeave}>
              <span className="msr" aria-hidden="true">
                flag
              </span>
              {leaveCopy(pendingLeave).confirm}
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  );
}
