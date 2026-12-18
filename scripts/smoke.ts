/**
 * Node smoke test: runs the real WASM engine through the same UciEngine +
 * review code the browser uses. Run with: npm run smoke
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Chess } from 'chess.js';
import { UciEngine, type EngineTransport } from '../src/engine/engine';
import type { SearchResult } from '../src/engine/protocol';
import {
  applyUciToFen,
  classifyMove,
  createEngineAnalyzer,
  findKeyMoments,
  materialBalance,
  runReview,
} from '../src/chess/review';
import { SAMPLE_PGN, START_FEN, describePgn, importPgn, runToPgn } from '../src/chess/game';
import { OPENING_LINES, findOpening } from '../src/chess/openings';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const jsPath = path.resolve(here, '../public/engine/stockfish-lite-single.js');
const wasmPath = jsPath.replace(/\.js$/, '.wasm');

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`FAILED: ${message} (expected ${String(expected)}, got ${String(actual)})`);
  }
  console.log('  ok -', message);
}

async function makeNodeTransport(): Promise<EngineTransport> {
  const init = require(jsPath) as () => (opts: unknown) => Promise<unknown>;
  let lineHandler: (line: string) => void = () => {};
  const Stockfish = init();
  // The emscripten factory populates the options object itself with the
  // module (ccall, terminate, ...), so keep a handle on it.
  const moduleOptions = {
    locateFile: (file: string) => (file.endsWith('.wasm') ? wasmPath : jsPath),
    listener: (line: string) => lineHandler(line),
  };
  await Stockfish(moduleOptions);
  const engine = moduleOptions as unknown as StockfishInstance;
  return {
    send(command: string) {
      setImmediate(() => {
        engine.ccall('command', null, ['string'], [command], { async: /^go\b/.test(command) });
      });
    },
    onLine(handler: (line: string) => void) {
      lineHandler = handler;
    },
    terminate() {
      (engine as { terminate?: () => void }).terminate?.();
    },
  };
}

type StockfishInstance = {
  ccall: (name: string, ret: null, types: string[], args: string[], opts?: { async?: boolean }) => void;
};

// ---------------------------------------------------------------- pure checks

console.log('pure checks');
assertEqual(materialBalance(START_FEN), 0, 'start position material is balanced');
assertEqual(materialBalance('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'.replace('pppppppp', 'ppppppp')), 100, 'one missing black pawn = +100');
assertEqual(applyUciToFen(START_FEN, 'e2e4')?.split(' ')[1], 'b', 'applyUciToFen plays a move');
assertEqual(applyUciToFen(START_FEN, 'e2e5'), null, 'applyUciToFen rejects an illegal move');

assertEqual(classifyMove({ playedBest: true, onlyMove: false, cpLoss: 0, winDrop: 0, book: true }), 'book', 'book move');
assertEqual(
  classifyMove({ playedBest: false, onlyMove: false, cpLoss: 400, winDrop: 30, book: true }),
  'blunder',
  'bad “book” move is not labelled book',
);
assertEqual(classifyMove({ playedBest: false, onlyMove: true, cpLoss: 0, winDrop: 0 }), 'forced', 'only legal move is forced');
assertEqual(
  classifyMove({ playedBest: true, onlyMove: false, cpLoss: 10, winDrop: 0, sacrifice: true, moverWinAfter: 70 }),
  'brilliant',
  'sound sacrifice is brilliant',
);
assertEqual(
  classifyMove({ playedBest: true, onlyMove: false, cpLoss: 10, winDrop: 0, sacrifice: true, moverWinAfter: 40 }),
  'best',
  'unsound sacrifice is not brilliant',
);
assertEqual(
  classifyMove({ playedBest: true, onlyMove: false, cpLoss: 0, winDrop: 0, onlyGood: true, moverWinAfter: 70 }),
  'great',
  'only good move is great',
);
assertEqual(
  classifyMove({ playedBest: true, onlyMove: false, cpLoss: 0, winDrop: 0, onlyGood: true, moverWinAfter: 95 }),
  'best',
  'great is capped when already clearly winning',
);
assertEqual(
  classifyMove({ playedBest: true, onlyMove: false, cpLoss: 0, winDrop: 0, onlyGood: true, moverWinAfter: 10 }),
  'best',
  'great is not awarded in a lost position',
);
assertEqual(
  classifyMove({ playedBest: true, onlyMove: false, cpLoss: 45, winDrop: 0, onlyGood: true, moverWinAfter: 70 }),
  'best',
  'great requires an accurate move',
);
assertEqual(classifyMove({ playedBest: false, onlyMove: false, cpLoss: 350, winDrop: 25 }), 'blunder', 'blunder thresholds');
assertEqual(classifyMove({ playedBest: false, onlyMove: false, cpLoss: 130, winDrop: 13 }), 'mistake', 'mistake thresholds');
assertEqual(classifyMove({ playedBest: false, onlyMove: false, cpLoss: 60, winDrop: 6 }), 'inaccuracy', 'inaccuracy thresholds');
assertEqual(classifyMove({ playedBest: false, onlyMove: false, cpLoss: 10, winDrop: 0.5 }), 'excellent', 'small loss is excellent');

// Opening book must be legal chess and the sample game must be recognised.
let illegal = 0;
for (const line of OPENING_LINES) {
  const chess = new Chess();
  for (const san of line.moves) {
    try {
      if (!chess.move(san)) throw new Error('rejected');
    } catch {
      console.error(`ILLEGAL opening line "${line.name}" at ${san}`);
      illegal += 1;
      break;
    }
  }
}
if (illegal > 0) throw new Error(`${illegal} invalid opening line(s)`);
console.log(`  ok - ${OPENING_LINES.length} opening lines replay legally`);

const sampleSans = (() => {
  const chess = new Chess();
  chess.loadPgn(SAMPLE_PGN);
  return chess.history();
})();
const sampleOpening = findOpening(sampleSans);
console.log('sample opening:', sampleOpening);
assertEqual(sampleOpening?.name, 'Philidor Defence', 'sample game named from the book');
assertEqual(sampleOpening?.plies, 5, 'sample game book depth');
assertEqual(findOpening(['a3']), null, 'unknown first move is out of book');

// Cache keys must include depth (Quick vs Deep must not share entries).
{
  let calls = 0;
  const fake = {
    search: async (_fen: string, opts: { depth?: number; multipv?: number }): Promise<SearchResult> => {
      calls += 1;
      if (opts.multipv !== 2) throw new Error('review analyzer should ask for MultiPV 2');
      return {
        bestMove: 'e2e4',
        ponder: null,
        depth: opts.depth ?? 0,
        lines: [
          { multipv: 1, depth: opts.depth ?? 0, score: { type: 'cp', value: 24 }, pv: ['e2e4'] },
          { multipv: 2, depth: opts.depth ?? 0, score: { type: 'cp', value: 12 }, pv: ['d2d4'] },
        ],
      };
    },
  };
  const cache = new Map();
  const at10 = createEngineAnalyzer(fake as never, 10, cache);
  const first = await at10(START_FEN);
  await at10(START_FEN);
  await createEngineAnalyzer(fake as never, 12, cache)(START_FEN);
  assertEqual(calls, 2, 'analyzer cache is keyed by depth + fen');
  assertEqual(first.alt?.move, 'd2d4', 'analyzer records the second engine line');
}

// PGN round-trip through runToPgn / describePgn.
{
  const imported = importPgn(SAMPLE_PGN);
  const pgn = runToPgn(imported, 'Round Trip');
  const again = importPgn(pgn);
  assertEqual(again.moves.length, imported.moves.length, 'runToPgn round-trips the move list');
  assertEqual(describePgn(SAMPLE_PGN), 'Paris Opera, Morphy, Paul vs Duke of Brunswick and Count Isouard, 1858', 'describePgn reads headers');
  assertEqual(describePgn('1. e4 e5'), '', 'describePgn tolerates movetext-only PGN');
}

// ---------------------------------------------------------------- real engine

const transport = await makeNodeTransport();
const engine = new UciEngine(transport);
await engine.ready;
console.log('engine ready');

const start = START_FEN;
const single = await engine.search(start, { depth: 12 });
console.log('start position ->', single.bestMove, single.lines[0]?.score, 'depth', single.depth);

const skill = await engine.search(start, { movetime: 300, skill: 0 });
console.log('skill 0 ->', skill.bestMove);

const imported = importPgn(SAMPLE_PGN);
console.log(`parsed ${imported.moves.length} plies, start=${imported.startFen.slice(0, 20)}…`);

const began = Date.now();
const cache = new Map();
const summary = await runReview(imported, {
  analyze: createEngineAnalyzer(engine, 10, cache),
  onProgress: (_positions, done, total) => {
    if (done % 8 === 0 || done === total) console.log(`  analyzing ${done}/${total}`);
  },
});
if (!summary) throw new Error('review was cancelled');
console.log(`review finished in ${((Date.now() - began) / 1000).toFixed(1)}s`);
console.log('accuracy', summary.accuracy, 'avgCpLoss', summary.avgCpLoss);
console.log('counts', JSON.stringify(summary.counts));
console.log('opening from review:', summary.opening);
for (const move of summary.moves) {
  console.log(
    `${String(move.ply + 1).padStart(2)} ${move.color} ${move.san.padEnd(8)} ${move.classification.padEnd(11)} acc=${move.accuracy.toFixed(0).padStart(3)} cpLoss=${String(Math.round(move.cpLoss)).padStart(4)} best=${move.bestMove}`,
  );
}
const moments = findKeyMoments(summary, 3);
console.log('key moments:', moments.map((m) => `${m.ply + 1}: ${m.title} (${m.classification})`).join(' | '));

if (!summary.opening || summary.opening.name !== 'Philidor Defence') throw new Error('sample review lost its opening');
const bookMoves = summary.counts.w.book + summary.counts.b.book;
if (bookMoves !== 5) throw new Error(`expected 5 book moves, got ${bookMoves}`);
if (summary.moves[0].classification !== 'book') throw new Error('first move should be book');
if (summary.moves[5].classification === 'book') throw new Error('6th ply is out of book');
const altPositions = summary.positions.filter((p) => p.alt && p.alt.move).length;
console.log(`positions with an engine second line: ${altPositions}/${summary.positions.length}`);
if (altPositions < summary.positions.length / 2) throw new Error('MultiPV 2 did not produce second lines');
if (moments.length === 0) throw new Error('expected at least one key moment');
console.log('smoke checks passed');

// cached second run should be instant
const cachedBegan = Date.now();
const second = await runReview(imported, { analyze: createEngineAnalyzer(engine, 10, cache) });
console.log('cached second run ms:', Date.now() - cachedBegan, 'same accuracy:', second?.accuracy.w === summary.accuracy.w);

engine.dispose();
process.exit(0);
