import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Chess } from 'chess.js';
import { UciEngine, type EngineTransport } from '../src/engine/engine';
import { SAMPLE_PGN } from '../src/chess/game';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const jsPath = path.resolve(here, '../public/engine/stockfish-lite-single.js');
const wasmPath = jsPath.replace(/\.js$/, '.wasm');

async function makeNodeTransport(): Promise<EngineTransport> {
  const init = require(jsPath) as () => (opts: unknown) => Promise<unknown>;
  let lineHandler: (line: string) => void = () => {};
  const Stockfish = init();
  const moduleOptions = {
    locateFile: (file: string) => (file.endsWith('.wasm') ? wasmPath : jsPath),
    listener: (line: string) => lineHandler(line),
  };
  await Stockfish(moduleOptions);
  return {
    send(command: string) {
      setImmediate(() => {
        (
          moduleOptions as unknown as { ccall: (n: string, r: null, t: string[], a: string[], o?: { async?: boolean }) => void }
        ).ccall('command', null, ['string'], [command], { async: /^go\b/.test(command) });
      });
    },
    onLine(handler: (line: string) => void) {
      lineHandler = handler;
    },
    terminate() {},
  };
}

const chess = new Chess();
chess.loadPgn(SAMPLE_PGN);
const fens = [chess.history({ verbose: true })[0].before, ...chess.history({ verbose: true }).map((m) => m.after)];
const sans = chess.history();
const transport = await makeNodeTransport();
const engine = new UciEngine(transport);
await engine.ready;
for (let ply = 27; ply <= 33; ply++) {
  const res = await engine.search(fens[ply], { depth: 12, multipv: 2, skill: 20 });
  console.log(`ply ${ply} before ${sans[ply] ?? 'END'} fen=${fens[ply].split(' ').slice(0, 2).join(' ')}`);
  console.log('  lines:', res.lines.map((l) => `mpv${l.multipv} ${l.score?.type}${l.score?.value} pv=${l.pv.slice(0, 4).join(' ')}`).join(' | '));
  console.log('  best=', res.bestMove);
}
engine.dispose();
process.exit(0);
