import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Chess } from 'chess.js';
import { BoardArea } from './BoardArea';
import { BlindMoveInput } from './BlindMoveInput';
import { BlindToggle } from './BlindToggle';
import { MoveList } from './MoveList';
import { MiniPiece } from './pieces';
import { EvalBar } from './EvalBar';
import { EvalToggle } from './EvalToggle';
import { TypedMoveSheet } from './TypedMoveSheet';
import type { MoveOption } from '../chess/blind';
import { importPlayedMoves, type GameImport } from '../chess/game';
import { useMultiplayer } from '../hooks/useMultiplayer';
import { useLiveEval } from '../hooks/useLiveEval';
import { VoiceMoveButton } from '../voice/VoiceMoveButton';
import type { VoiceMoveSnapshot } from '../voice/session';
import {
  canSendMultiplayerMove,
  multiplayerVoiceGate,
  sendMultiplayerVoiceMove,
} from '../voice/surfaces';
import type { AppUser } from '../lib/authClient';
import {
  formatClock,
  getGuestId,
  ROOM_CODE_RE,
  timeControlLabel,
  type Color,
  type OnlineSeat,
  type RoomState,
} from '../lib/multiplayer';
import { snack } from '../lib/toast';

const TIME_CONTROLS = [
  { label: '3+0', initial: 180, increment: 0 },
  { label: '5+0', initial: 300, increment: 0 },
  { label: '10+0', initial: 600, increment: 0 },
  { label: '15+10', initial: 900, increment: 10 },
] as const;

type Props = {
  user: AppUser | null;
  initialRoom: string | null;
  homeRequest?: number;
  onBack: () => void;
  onRequireAuth?: () => void;
  onReview: (run: GameImport, label: string) => void;
  /** Reports whether a live online game is in progress, to lock Game Review. */
  onActiveGameChange?: (active: boolean) => void;
};

type StripProps = {
  side: Color;
  seat: OnlineSeat | null;
  connected: boolean;
  clock: number;
  active: boolean;
  status: string;
};

function OnlineStrip({ side, seat, connected, clock, active, status }: StripProps) {
  return (
    <div className={`strip${active ? ' active' : ''}`}>
      <div className="strip-avatar">
        <MiniPiece color={side} />
      </div>
      <div className="strip-id">
        <div className="strip-name">
          {seat?.name ?? (side === 'w' ? 'White' : 'Black')}
          {seat?.rating != null && <span className="mini-chip">{seat.rating}</span>}
        </div>
        <div className="strip-sub">{connected ? 'Online' : 'Offline'}</div>
      </div>
      {status && <span className="strip-status">{status}</span>}
      <span className={`strip-clock${active ? ' running' : ''}${clock < 20_000 ? ' low' : ''}`}>
        {formatClock(clock)}
      </span>
    </div>
  );
}

function resultHeadline(state: RoomState): string {
  if (!state.result) return 'Game over';
  if (state.result === '1/2-1/2') return 'Draw';
  const winner: Color = state.result === '1-0' ? 'w' : 'b';
  return winner === state.you ? 'You won' : 'You lost';
}

export function MultiplayerPanel({ user, initialRoom, homeRequest = 0, onBack, onRequireAuth, onReview, onActiveGameChange }: Props) {
  const mp = useMultiplayer(user);
  const { enterRoom } = mp;
  const [tcIndex, setTcIndex] = useState(1);
  const [ratedPref, setRatedPref] = useState(true);
  const [joinCode, setJoinCode] = useState('');
  const [creating, setCreating] = useState(false);
  const [chatText, setChatText] = useState('');
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [myRating, setMyRating] = useState<number | null>(null);
  const [evalBar, setEvalBar] = useState(false);
  const [blindMode, setBlindMode] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [voiceHighlight, setVoiceHighlight] = useState<MoveOption | null>(null);
  const [typedMoveOpen, setTypedMoveOpen] = useState(false);
  const [typedMoveHeard, setTypedMoveHeard] = useState<string | null>(null);
  const [blindFocusRequest, setBlindFocusRequest] = useState(0);
  const chatListRef = useRef<HTMLDivElement | null>(null);
  const exitTimer = useRef<number | null>(null);
  const initialHandled = useRef(false);
  const homeHandled = useRef(homeRequest);
  const handleVoiceHighlight = useCallback((move: MoveOption | null) => {
    setVoiceHighlight(move);
  }, []);

  const tc = TIME_CONTROLS[tcIndex]!;
  const canRate = Boolean(user);
  const effectiveRated = canRate && ratedPref;
  const roomCode = mp.roomCode;
  const received = mp.state;
  const state = received?.state ?? null;
  const myColor: Color = state?.you ?? 'w';
  // Evaluation bar is only available in casual games and only if chosen before the match.
  const liveEvalEnabled =
    !blindMode && evalBar && Boolean(state && !state.rated && state.status === 'playing');
  const liveEval = useLiveEval(liveEvalEnabled, state?.fen ?? '', false);
  const voiceArrows = useMemo(
    () =>
      voiceHighlight
        ? [{ startSquare: voiceHighlight.from, endSquare: voiceHighlight.to, color: '#ffc857' }]
        : [],
    [voiceHighlight],
  );

  // Join a room shared by link (/play?room=CODE) or passed in by the parent.
  useEffect(() => {
    if (initialHandled.current) return;
    initialHandled.current = true;
    if (initialRoom) enterRoom(initialRoom);
  }, [initialRoom, enterRoom]);

  // Keep ?room=CODE in the URL while in a room so refresh and sharing work.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (roomCode) url.searchParams.set('room', roomCode);
    else url.searchParams.delete('room');
    window.history.replaceState(null, '', url.toString());
  }, [roomCode]);

  useEffect(() => {
    if (!user) {
      setMyRating(null);
      return;
    }
    let cancelled = false;
    void fetch('/api/multiplayer/rating', { credentials: 'same-origin' })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { rating?: { rating?: number } } | null) => {
        if (!cancelled && typeof data?.rating?.rating === 'number') {
          setMyRating(Math.round(data.rating.rating));
        }
      })
      .catch(() => {
        // Rating chip is optional.
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  // Local 200ms tick for smooth clocks.
  useEffect(() => {
    if (!received) return;
    setNow(Date.now());
    if (received.state.status !== 'playing') return;
    const id = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(id);
  }, [received]);

  useEffect(() => {
    const list = chatListRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [mp.chats.length]);

  // Entering a queue or room replaces the lobby with a new view; start it at the top.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [roomCode, mp.queueTarget]);

  const liveGame = Boolean(roomCode && state?.status === 'playing');
  useEffect(() => {
    onActiveGameChange?.(liveGame);
  }, [liveGame, onActiveGameChange]);
  useEffect(() => () => onActiveGameChange?.(false), [onActiveGameChange]);

  useEffect(
    () => () => {
      if (exitTimer.current !== null) window.clearTimeout(exitTimer.current);
    },
    [],
  );

  const clearRoomQuery = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    window.history.replaceState(null, '', url.toString());
  };

  const closeTypedMove = () => {
    setTypedMoveOpen(false);
    setTypedMoveHeard(null);
  };

  const exitToMenu = () => {
    closeTypedMove();
    mp.leave();
    clearRoomQuery();
    onBack();
  };

  const requestBack = () => {
    if (state?.status === 'playing' && mp.roomCode) {
      setConfirmLeave(true);
      return;
    }
    exitToMenu();
  };

  // The topbar brand asks for home; confirm if a game is live.
  useEffect(() => {
    if (homeRequest === homeHandled.current) return;
    homeHandled.current = homeRequest;
    if (state?.status === 'playing' && mp.roomCode) setConfirmLeave(true);
    else exitToMenu();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [homeRequest]);

  const confirmExit = () => {
    setConfirmLeave(false);
    if (state?.status === 'playing' && mp.roomCode) {
      mp.resign();
      exitTimer.current = window.setTimeout(() => exitToMenu(), 220);
      return;
    }
    exitToMenu();
  };

  const copyText = async (text: string, message: string) => {
    try {
      await navigator.clipboard.writeText(text);
      snack(message);
    } catch {
      snack('Clipboard unavailable in this browser');
    }
  };

  const startQuickMatch = () => {
    mp.startQueue(tc.initial, tc.increment, effectiveRated);
  };

  const createRoom = async () => {
    if (creating) return;
    setCreating(true);
    mp.clearError();
    try {
      const response = await fetch('/api/multiplayer/rooms', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initial: tc.initial,
          increment: tc.increment,
          rated: effectiveRated,
          guestId: getGuestId(),
          guestName: user?.name ?? 'Guest',
        }),
      });
      const data = (await response.json().catch(() => null)) as { code?: string; error?: string } | null;
      if (!response.ok || !data?.code) {
        throw new Error(data?.error || `Could not create room (${response.status})`);
      }
      enterRoom(data.code);
    } catch (error) {
      mp.clearError();
      snack(error instanceof Error ? error.message : 'Could not create room');
    } finally {
      setCreating(false);
    }
  };

  const submitJoin = (event: FormEvent) => {
    event.preventDefault();
    enterRoom(joinCode);
  };

  const submitChat = (event: FormEvent) => {
    event.preventDefault();
    const text = chatText.trim();
    if (!text) return;
    mp.chat(text);
    setChatText('');
  };

  const mySeat = state ? (myColor === 'w' ? state.white : state.black) : null;
  const oppSeat = state ? (myColor === 'w' ? state.black : state.white) : null;
  const oppColor: Color = myColor === 'w' ? 'b' : 'w';
  const playing = state?.status === 'playing';
  const finished = state?.status === 'finished';
  const myTurn = Boolean(playing && state?.turn === myColor);
  const orientation = myColor === 'w' ? 'white' : 'black';
  const voiceGate = multiplayerVoiceGate({
    phase: state?.status ?? null,
    myTurn,
    connected: mp.connection === 'online',
    blind: blindMode,
  });

  const game = useMemo(() => {
    if (!state) return null;
    const liveClock = (side: Color): number => {
      const elapsed =
        received && state.status === 'playing' && state.turn === side
          ? Math.max(0, now - received.receivedAt)
          : 0;
      return Math.max(0, state.clock[side] - elapsed);
    };
    const pgn = (() => {
      try {
        const chess = new Chess();
        for (const move of state.moves) {
          chess.move({ from: move.from, to: move.to, promotion: move.promotion || undefined });
        }
        chess.setHeader('Event', 'Chesstatic online game');
        chess.setHeader('White', state.white?.name ?? 'White');
        chess.setHeader('Black', state.black?.name ?? 'Black');
        if (state.result) chess.setHeader('Result', state.result);
        return chess.pgn();
      } catch {
        return state.moves.map((move) => move.san).join(' ');
      }
    })();
    return { liveClock, pgn };
  }, [state, received, now]);

  // ---- Lobby (not in a room or queue) ----
  if (!roomCode && !mp.queueTarget) {
    return (
      <div className="play-lobby">
        <header className="lobby-head lobby-head-row">
          <button type="button" className="icon-btn ripple" onClick={onBack} aria-label="Back to play menu" title="Back">
            <span className="msr" aria-hidden="true">
              arrow_back
            </span>
          </button>
          <div>
            <h1 className="lobby-title">Multiplayer</h1>
            <p className="lobby-sub">Play a friend online in real time. Clocks run on the server and every move is saved.</p>
          </div>
          <div className="spacer" />
          {user && myRating !== null && <span className="mini-chip">Rating {myRating}</span>}
        </header>

        {mp.error && (
          <p className="error-text mp-error" role="alert">
            {mp.error}
          </p>
        )}

        <div className="lobby-grid">
          <div className="card mp-card">
            <div className="card-head">
              <span className="card-title">
                <span className="msr" aria-hidden="true">
                  timer
                </span>
                Time control
              </span>
            </div>
            <div className="segmented segmented-small" role="group" aria-label="Time control">
              {TIME_CONTROLS.map((option, index) => (
                <button
                  key={option.label}
                  type="button"
                  className={`ripple${index === tcIndex ? ' active' : ''}`}
                  onClick={() => setTcIndex(index)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <p className="hint">
              {tc.initial / 60} minutes{tc.increment > 0 ? ` plus ${tc.increment} seconds per move` : ', no increment'}.
            </p>

            <div className="field-stack mp-field">
              <span className="field-label">Game type</span>
              <div className="segmented segmented-small" role="group" aria-label="Game type">
                <button
                  type="button"
                  className={`ripple${effectiveRated ? ' active' : ''}`}
                  onClick={() => setRatedPref(true)}
                  disabled={!canRate}
                  aria-pressed={effectiveRated}
                >
                  Rated
                </button>
                <button
                  type="button"
                  className={`ripple${!effectiveRated ? ' active' : ''}`}
                  onClick={() => setRatedPref(false)}
                  aria-pressed={!effectiveRated}
                >
                  Casual
                </button>
              </div>
              <p className="hint game-mode-hint">
                {!canRate
                  ? 'Sign in to play rated games. Guests play casual games.'
                  : effectiveRated
                    ? 'Rated games change both players’ Glicko-2 ratings.'
                    : 'Casual games do not change ratings.'}
              </p>
              {!canRate && onRequireAuth && (
                <button
                  type="button"
                  className="btn-text ripple mp-signin"
                  onClick={onRequireAuth}
                >
                  Sign in
                </button>
              )}
            </div>

            {!effectiveRated && <EvalToggle checked={evalBar} onChange={setEvalBar} />}
            <BlindToggle checked={blindMode} onChange={setBlindMode} />

            <div className="play-actions mp-actions">
              <button type="button" className="btn-filled ripple" onClick={startQuickMatch}>
                <span className="msr" aria-hidden="true">
                  bolt
                </span>
                Quick match
              </button>
              <button type="button" className="btn-tonal ripple" onClick={() => void createRoom()} disabled={creating}>
                <span className="msr" aria-hidden="true">
                  add_link
                </span>
                {creating ? 'Creating…' : 'Private room'}
              </button>
            </div>
          </div>

          <div className="card mp-card">
            <div className="card-head">
              <span className="card-title">
                <span className="msr" aria-hidden="true">
                  meeting_room
                </span>
                Join with a room code
              </span>
            </div>
            <form className="join-form" onSubmit={submitJoin}>
              <input
                type="text"
                value={joinCode}
                onChange={(event) =>
                  setJoinCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))
                }
                placeholder="Room code"
                aria-label="Room code"
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                maxLength={6}
              />
              <button type="submit" className="btn-tonal ripple" disabled={!ROOM_CODE_RE.test(joinCode)}>
                <span className="msr" aria-hidden="true">
                  login
                </span>
                Join
              </button>
            </form>
            <p className="hint">Ask a friend to create a private room and send you its 6-character code or link.</p>
          </div>
        </div>
      </div>
    );
  }

  // ---- Quick-match queue ----
  if (mp.queueTarget) {
    const target = mp.queueTarget;
    return (
      <div className="play-lobby">
        <header className="lobby-head lobby-head-row">
          <button type="button" className="icon-btn ripple" onClick={() => mp.leave()} aria-label="Cancel matchmaking" title="Cancel">
            <span className="msr" aria-hidden="true">
              arrow_back
            </span>
          </button>
          <div>
            <h1 className="lobby-title">Quick match</h1>
            <p className="lobby-sub">We will pair you with the next player in the queue.</p>
          </div>
        </header>
        <div className="card setup-card mp-wait">
          <span className="spinner" aria-hidden="true" />
          <h2 className="card-title">Looking for an opponent…</h2>
          <p className="muted">
            {timeControlLabel(target.initial * 1000, target.increment * 1000)} · {target.rated ? 'Rated' : 'Casual'}
          </p>
          {mp.queue && mp.queue.position > 0 && <p className="hint">Players in queue: {mp.queue.position}</p>}
          {mp.connection === 'reconnecting' && <p className="hint">Reconnecting…</p>}
          {mp.error && (
            <p className="error-text" role="alert">
              {mp.error}
            </p>
          )}
          <button type="button" className="btn-tonal ripple" onClick={() => mp.leave()}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  // ---- In a room but no state yet ----
  if (!state || !received || !game) {
    return (
      <div className="play-lobby">
        <header className="lobby-head lobby-head-row">
          <button
            type="button"
            className="icon-btn ripple"
            onClick={() => mp.leave()}
            aria-label="Cancel joining room"
            title="Cancel"
          >
            <span className="msr" aria-hidden="true">
              arrow_back
            </span>
          </button>
          <div>
            <h1 className="lobby-title">Room {roomCode}</h1>
            <p className="lobby-sub">Connecting to the game room…</p>
          </div>
        </header>
        <div className="card setup-card mp-wait">
          {mp.connection !== 'reconnecting' && <span className="spinner" aria-hidden="true" />}
          <p className="muted">
            {mp.connection === 'reconnecting' ? 'Connection lost. Reconnecting…' : 'Joining room…'}
          </p>
          {mp.error && (
            <p className="error-text" role="alert">
              {mp.error}
            </p>
          )}
          <button type="button" className="btn-tonal ripple" onClick={() => mp.leave()}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  // ---- Waiting for an opponent in a private room ----
  if (state.status === 'waiting') {
    const link = `${window.location.origin}${window.location.pathname}?room=${state.code}`;
    return (
      <div className="play-lobby">
        <header className="lobby-head lobby-head-row">
          <button type="button" className="icon-btn ripple" onClick={() => mp.leave()} aria-label="Leave room" title="Leave room">
            <span className="msr" aria-hidden="true">
              arrow_back
            </span>
          </button>
          <div>
            <h1 className="lobby-title">Room {state.code}</h1>
            <p className="lobby-sub">
              {timeControlLabel(state.initialMs, state.incrementMs)} · {state.rated ? 'Rated' : 'Casual'}
            </p>
          </div>
        </header>
        <div className="card setup-card mp-wait">
          <span className="msr mp-wait-icon" aria-hidden="true">
            hourglass_top
          </span>
          <h2 className="card-title">Waiting for your opponent…</h2>
          <p className="muted">You play {state.you === 'w' ? 'White' : 'Black'}. Send the code or link to a friend.</p>
          {!state.rated && <EvalToggle checked={evalBar} onChange={setEvalBar} />}
          <BlindToggle checked={blindMode} onChange={setBlindMode} />
          <div className="room-code-row">
            <span className="room-code">{state.code}</span>
            <button type="button" className="btn-tonal ripple" onClick={() => void copyText(state.code, 'Room code copied')}>
              <span className="msr" aria-hidden="true">
                content_copy
              </span>
              Copy code
            </button>
          </div>
          <button type="button" className="btn-tonal btn-block ripple" onClick={() => void copyText(link, 'Room link copied')}>
            <span className="msr" aria-hidden="true">
              link
            </span>
            Copy invite link
          </button>
          {mp.connection === 'reconnecting' && <p className="hint">Reconnecting…</p>}
          <button type="button" className="btn-text ripple" onClick={() => mp.leave()}>
            Cancel room
          </button>
        </div>
      </div>
    );
  }

  // ---- Playing or finished ----
  const lastMove = state.lastMove;
  const lastMoveSan = state.moves[state.moves.length - 1]?.san;
  const myChange = state.ratingChanges ? state.ratingChanges[myColor] : null;
  const opponentOffered = playing && state.drawOfferBy === oppColor;
  const iOffered = playing && state.drawOfferBy === myColor;
  const myRematch = state.rematchVotes[myColor];
  const oppRematch = state.rematchVotes[oppColor];
  const myClock = game.liveClock(myColor);
  const oppClock = game.liveClock(oppColor);
  const roomLink = `${window.location.origin}${window.location.pathname}?room=${state.code}`;

  let statusText: string;
  if (finished) {
    statusText = `${state.resultReason ?? 'Game over'} — ${resultHeadline(state)} (${state.result ?? ''})`;
  } else if (myTurn) {
    statusText = 'Your move';
  } else {
    statusText = oppSeat && !state.connected[oppColor] ? 'Opponent disconnected — waiting for them' : 'Opponent to move';
  }

  const voiceGuard = {
    connection: mp.connection,
    status: state.status,
    turn: state.turn,
    myColor,
    fen: state.fen,
    ply: state.moves.length,
    roomCode: state.code,
  };

  const handleBoardMove = (from: string, to: string, promotion?: string): boolean => {
    if (!myTurn) return false;
    return mp.move(from, to, promotion);
  };

  const handleVoiceConfirm = (move: MoveOption, snapshot: VoiceMoveSnapshot): boolean =>
    sendMultiplayerVoiceMove({ guard: voiceGuard, snapshot, move, send: mp.move });

  const handleTypedMove = (from: string, to: string, promotion?: string): boolean => {
    if (!canSendMultiplayerMove(voiceGuard)) return false;
    return mp.move(from, to, promotion);
  };

  const handleVoiceRequestTypeMove = (heard?: string) => {
    if (blindMode) {
      // Blindfold keeps its typed BlindMoveInput visible; just focus it.
      setBlindFocusRequest((current) => current + 1);
      return;
    }
    setTypedMoveHeard(heard ?? null);
    setTypedMoveOpen(true);
  };

  const handleReview = () => {
    if (!state || state.moves.length === 0) return;
    if (state.status === 'playing') {
      snack('Finish the game before you analyze it');
      return;
    }
    onReview(importPlayedMoves(state.moves), `Online game vs ${oppSeat?.name ?? 'opponent'}`);
  };

  return (
    <>
      <div className="play-layout">
        <section className="board-col" aria-label="Board">
          <div className="stack">
            <OnlineStrip
              side={oppColor}
              seat={oppSeat}
              connected={Boolean(state.connected[oppColor])}
              clock={oppClock}
              active={!finished && state.turn === oppColor}
              status={!finished && state.turn === oppColor ? 'to move' : ''}
            />
            <div className="board-row">
              {blindMode ? (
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
                    {state.moves.length > 0 ? (
                      <>
                        Last move: <b>{lastMoveSan ?? state.moves[state.moves.length - 1]?.san}</b>
                      </>
                    ) : (
                      'No moves yet. Start with a move such as e4 or Nf3.'
                    )}
                  </p>
                  <BlindMoveInput
                    key={state.fen}
                    fen={state.fen}
                    active={myTurn}
                    onMove={handleBoardMove}
                    inactiveHint={finished ? 'Game over.' : 'Waiting for your opponent…'}
                    focusRequest={blindFocusRequest}
                  />
                  <VoiceMoveButton
                    fen={state.fen}
                    turn={state.turn}
                    ply={state.moves.length}
                    active={voiceGate.active}
                    surface={voiceGate.surface}
                    gameId={state.code}
                    onConfirmMove={handleVoiceConfirm}
                    onRequestTypeMove={handleVoiceRequestTypeMove}
                    inactiveHint={voiceGate.inactiveHint}
                    boardVisible={false}
                  />
                </div>
              ) : (
                <>
                  {liveEvalEnabled && <EvalBar evaluation={liveEval} orientation={orientation} />}
                  <div className="board-wrap">
                    <BoardArea
                      fen={state.fen}
                      orientation={orientation}
                      interactive={myTurn}
                      movableColor={myColor}
                      lastMove={lastMove}
                      lastMoveSan={lastMoveSan}
                      lastMovePly={state.moves.length - 1}
                      arrows={voiceArrows}
                      onMove={handleBoardMove}
                      onReviewFinish={handleReview}
                    />
                  </div>
                </>
              )}
            </div>
            <OnlineStrip
              side={myColor}
              seat={mySeat}
              connected={Boolean(state.connected[myColor])}
              clock={myClock}
              active={!finished && state.turn === myColor}
              status={!finished && state.turn === myColor ? 'your move' : ''}
            />
          </div>

          <div className={`status-bar${finished ? ' over' : ''}`} role="status">
            <span className={`status-dot ${finished ? 'over' : state.turn === 'w' ? 'white' : 'black'}`} />
            <span className="status-text">{statusText}</span>
            {mp.connection === 'reconnecting' && <span className="strip-status">Reconnecting…</span>}
            {finished && state.result && <span className="mini-chip">{state.result}</span>}
          </div>
          {!blindMode && (
            <div className="voice-move-bar">
              <VoiceMoveButton
                fen={state.fen}
                turn={state.turn}
                ply={state.moves.length}
                active={voiceGate.active}
                surface={voiceGate.surface}
                gameId={state.code}
                onConfirmMove={handleVoiceConfirm}
                onRequestTypeMove={handleVoiceRequestTypeMove}
                boardVisible
                onHighlightMove={handleVoiceHighlight}
                inactiveHint={voiceGate.inactiveHint}
              />
            </div>
          )}

          {opponentOffered && (
            <div className="card draw-offer" role="alert">
              <p>
                <b>{oppSeat?.name ?? 'Opponent'}</b> offers a draw.
              </p>
              <div className="draw-actions">
                <button type="button" className="btn-filled ripple" onClick={mp.acceptDraw}>
                  Accept draw
                </button>
                <button type="button" className="btn-tonal ripple" onClick={mp.declineDraw}>
                  Decline
                </button>
              </div>
            </div>
          )}
        </section>

        <aside className="review-col" aria-label="Game controls">
          <div className="card newgame-card">
            <div className="card-head">
              <button
                type="button"
                className="icon-btn ripple compact"
                onClick={requestBack}
                aria-label="Leave game"
                title="Leave game"
              >
                <span className="msr" aria-hidden="true">
                  arrow_back
                </span>
              </button>
              <span className="card-title">Online game</span>
              <div className="spacer" />
              <span className="mini-chip">{state.rated ? 'Rated' : 'Casual'}</span>
            </div>

            <div className="bot-card">
              <div className="bot-card-head">
                <span className="bot-card-title">
                  {mySeat?.name ?? 'You'} vs {oppSeat?.name ?? 'Opponent'}
                </span>
              </div>
              <p className="bot-meta">
                {timeControlLabel(state.initialMs, state.incrementMs)} · You play {myColor === 'w' ? 'White' : 'Black'}
                {' · '}
                Room {state.code}
                {blindMode ? ' · Blindfold' : ''}
              </p>
            </div>

            {finished && (
              <div className="mp-finish">
                <p className="mp-result-line">
                  <b>{resultHeadline(state)}</b>
                  {state.resultReason ? ` · ${state.resultReason}` : ''}
                </p>
                {myChange && (
                  <p className="rating-delta">
                    Rating {myChange.before} → {myChange.after} ({myChange.delta >= 0 ? '+' : ''}
                    {myChange.delta})
                  </p>
                )}
                <button type="button" className="btn-filled ripple" onClick={mp.rematch} disabled={myRematch}>
                  <span className="msr" aria-hidden="true">
                    refresh
                  </span>
                  {myRematch ? (oppRematch ? 'Starting…' : 'Rematch requested') : 'Rematch'}
                </button>
                {oppRematch && !myRematch && <p className="hint">Opponent wants a rematch.</p>}
                <button
                  type="button"
                  className="btn-tonal btn-block ripple"
                  onClick={() => {
                    closeTypedMove();
                    mp.leave();
                  }}
                >
                  <span className="msr" aria-hidden="true">
                    groups
                  </span>
                  Find new opponent
                </button>
              </div>
            )}

            {playing && (
              <div className="play-actions">
                <button
                  type="button"
                  className="btn-tonal ripple"
                  onClick={mp.offerDraw}
                  disabled={iOffered}
                  title={iOffered ? 'Waiting for your opponent' : 'Offer a draw'}
                >
                  <span className="msr" aria-hidden="true">
                    handshake
                  </span>
                  {iOffered ? 'Draw offered' : 'Offer draw'}
                </button>
                <button type="button" className="btn-tonal danger ripple" onClick={mp.resign}>
                  <span className="msr" aria-hidden="true">
                    flag
                  </span>
                  Resign
                </button>
              </div>
            )}

            <div className="play-actions">
              <button
                type="button"
                className="btn-tonal ripple"
                onClick={() => void copyText(roomLink, 'Room link copied')}
              >
                <span className="msr" aria-hidden="true">
                  link
                </span>
                Copy link
              </button>
              <button
                type="button"
                className="btn-tonal ripple"
                onClick={() => void copyText(game.pgn, 'PGN copied to clipboard')}
                disabled={state.moves.length === 0}
              >
                <span className="msr" aria-hidden="true">
                  content_copy
                </span>
                PGN
              </button>
            </div>
          </div>

          <div className="card moves-card">
            <div className="card-head">
              <span className="card-title">Moves</span>
              <div className="spacer" />
              <span className="mini-chip">
                <span className="msr" aria-hidden="true">
                  list
                </span>
                {state.moves.length} plies
              </span>
            </div>
            <MoveList
              moves={state.moves.map((move) => ({ san: move.san }))}
              emptyMessage="White moves first."
            />
            <button
              type="button"
              className="btn-filled ripple"
              onClick={handleReview}
              disabled={playing || state.moves.length < 2}
              title={
                playing
                  ? 'Finish the game to analyze it'
                  : state.moves.length < 2
                    ? 'Play a few moves first'
                    : undefined
              }
            >
              <span className="msr" aria-hidden="true">
                {playing ? 'lock' : 'auto_awesome'}
              </span>
              Analyze this game
            </button>
            {playing && <p className="hint">Game Review unlocks when the game ends.</p>}
          </div>

          <div className="card chat-card">
            <div className="card-head">
              <span className="card-title">
                <span className="msr" aria-hidden="true">
                  chat
                </span>
                Chat
              </span>
              <div className="spacer" />
              <span className="mini-chip">Room {state.code}</span>
            </div>
            <div className="chat-list" ref={chatListRef} aria-live="polite">
              {mp.chats.length === 0 ? (
                <p className="muted small">Say hello to your opponent.</p>
              ) : (
                mp.chats.map((message, index) => (
                  <p
                    key={`${message.at}-${index}`}
                    className={`chat-msg${message.color === myColor ? ' mine' : ''}`}
                  >
                    <b>{message.name}</b>
                    {message.text}
                  </p>
                ))
              )}
            </div>
            <form className="chat-form" onSubmit={submitChat}>
              <input
                type="text"
                value={chatText}
                onChange={(event) => setChatText(event.target.value)}
                maxLength={300}
                placeholder="Message your opponent…"
                aria-label="Chat message"
                autoComplete="off"
              />
              <button type="submit" className="icon-btn ripple" aria-label="Send message" disabled={!chatText.trim()}>
                <span className="msr" aria-hidden="true">
                  send
                </span>
              </button>
            </form>
          </div>
        </aside>
      </div>

      {!blindMode && typedMoveOpen && (
        <TypedMoveSheet
          fen={state.fen}
          active={voiceGate.active}
          onMove={handleTypedMove}
          onClose={closeTypedMove}
          initialQuery={typedMoveHeard ?? undefined}
          inactiveHint={voiceGate.inactiveHint}
        />
      )}

      {confirmLeave && (
        <div
          className="scrim open"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mpLeaveTitle"
          onClick={(event) => {
            if (event.target === event.currentTarget) setConfirmLeave(false);
          }}
        >
          <div className="dialog">
            <div className="dialog-head">
              <h2 id="mpLeaveTitle">
                <span className="msr" aria-hidden="true">
                  flag
                </span>
                Leave this game?
              </h2>
              <button
                type="button"
                className="icon-btn compact ripple"
                onClick={() => setConfirmLeave(false)}
                aria-label="Close"
              >
                <span className="msr" aria-hidden="true">
                  close
                </span>
              </button>
            </div>
            <p>Your game is still in progress. Leaving will resign the game and cost you rating if it is rated.</p>
            <div className="dialog-actions">
              <button type="button" className="btn-text ripple" onClick={() => setConfirmLeave(false)}>
                Keep playing
              </button>
              <div className="spacer" />
              <button type="button" className="btn-tonal danger ripple" onClick={confirmExit}>
                <span className="msr" aria-hidden="true">
                  flag
                </span>
                Resign &amp; leave
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
