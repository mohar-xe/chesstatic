/**
 * Node smoke test: runs the real WASM engine through the same UciEngine +
 * review code the browser uses. Run with: npm run smoke
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UciEngine, type EngineTransport } from '../src/engine/engine';
import { createEngineAnalyzer, runReview } from '../src/chess/review';
import { SAMPLE_PGN, importPgn } from '../src/chess/game';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const jsPath = path.resolve(here, '../public/engine/stockfish-lite-single.js');
const wasmPath = jsPath.replace(/\.js$/, '.wasm');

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

const transport = await makeNodeTransport();
const engine = new UciEngine(transport);
await engine.ready;
console.log('engine ready');

const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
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
for (const move of summary.moves) {
  console.log(
    `${String(move.ply + 1).padStart(2)} ${move.color} ${move.san.padEnd(8)} ${move.classification.padEnd(11)} acc=${move.accuracy.toFixed(0).padStart(3)} cpLoss=${String(Math.round(move.cpLoss)).padStart(4)} best=${move.bestMove}`,
  );
}

// cached second run should be instant
const cachedBegan = Date.now();
const second = await runReview(imported, { analyze: createEngineAnalyzer(engine, 10, cache) });
console.log('cached second run ms:', Date.now() - cachedBegan, 'same accuracy:', second?.accuracy.w === summary.accuracy.w);

engine.dispose();
process.exit(0);
