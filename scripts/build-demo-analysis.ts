/**
 * Precompute the Game Review analysis for the sample Morphy game used on the
 * Play lobby board. The result is written to public/demo/opera-analysis.json so
 * the browser can show move badges without running the engine.
 *
 * Run with: npm run demo:analysis
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UciEngine, type EngineTransport } from '../src/engine/engine';
import { createEngineAnalyzer, runReview } from '../src/chess/review';
import { SAMPLE_PGN, importPgn } from '../src/chess/game';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const jsPath = path.resolve(here, '../public/engine/stockfish-lite-single.js');
const wasmPath = jsPath.replace(/\.js$/, '.wasm');

const DEPTH = 12;

type StockfishInstance = {
  ccall: (name: string, ret: null, types: string[], args: string[], opts?: { async?: boolean }) => void;
};

async function makeNodeTransport(): Promise<EngineTransport> {
  const init = require(jsPath) as () => (opts: unknown) => Promise<unknown>;
  let lineHandler: (line: string) => void = () => {};
  const Stockfish = init();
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

const transport = await makeNodeTransport();
const engine = new UciEngine(transport);
await engine.ready;

const imported = importPgn(SAMPLE_PGN);
const cache = new Map();
const began = Date.now();
const summary = await runReview(imported, {
  analyze: createEngineAnalyzer(engine, DEPTH, cache),
  onProgress: (_positions, done, total) => {
    if (done % 8 === 0 || done === total) console.log(`  analyzing ${done}/${total}`);
  },
});
if (!summary) throw new Error('review was cancelled');

const payload = {
  id: 'morphy-opera-1858',
  label: 'Morphy — Opera Game, Paris 1858',
  depth: DEPTH,
  opening: summary.opening?.name ?? null,
  accuracy: {
    w: Number(summary.accuracy.w.toFixed(1)),
    b: Number(summary.accuracy.b.toFixed(1)),
  },
  moves: summary.moves.map((move) => ({
    ply: move.ply,
    san: move.san,
    from: move.from,
    to: move.to,
    classification: move.classification,
  })),
};

const outDir = path.resolve(here, '../public/demo');
await mkdir(outDir, { recursive: true });
const outPath = path.join(outDir, 'opera-analysis.json');
await writeFile(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
console.log(`wrote ${outPath} in ${((Date.now() - began) / 1000).toFixed(1)}s`);

engine.dispose();
process.exit(0);
