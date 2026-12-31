/**
 * Node smoke test for the voice-input core (chess_speech issue #1).
 * Runs the voice wrapper + the REAL src/chess/blind.ts against the shared
 * notation vectors. Run with: npm run voice:test
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ScriptedVoiceTranscriber,
  cleanVoiceTranscript,
  downmixToMono,
  resampleLinear,
  rmsLevel,
  resolveVoiceTranscript,
} from '../src/chess/voice';

const here = path.dirname(fileURLToPath(import.meta.url));
const vectors = JSON.parse(
  fs.readFileSync(path.join(here, 'fixtures', 'notation_vectors.json'), 'utf8'),
);

let checks = 0;
function ok(message: string): void {
  checks += 1;
  console.log('  ok -', message);
}

// --- transcript cleaning ---------------------------------------------------
assert.equal(cleanVoiceTranscript('  Nf3" '), 'Nf3');
assert.equal(cleanVoiceTranscript('e8=Q"'), 'e8=Q'); // blind.ts strips = downstream
ok('cleanVoiceTranscript removes the EOU quote and trims');

// --- golden resolver vectors through the voice wrapper ---------------------
for (const c of vectors.resolver) {
  const resolution = resolveVoiceTranscript(c.fen, c.query, 8);
  const ucis = resolution.options.map((o) => o.uci);
  assert.deepEqual(ucis, c.candidate_ucis, `candidate order for ${c.id} (${c.query})`);
  assert.equal(resolution.top?.uci ?? null, c.expect_top1 ? c.expected_uci : ucis[0] ?? null);
  assert.equal(
    ucis.includes(c.expected_uci),
    c.expect_in_top8,
    `top-8 membership for ${c.id}`,
  );
  assert.equal(resolution.requiresConfirmation, true);
}
ok(`${vectors.resolver.length} resolver vectors match blind.ts exactly via voice`);

for (const c of vectors.illegal) {
  const resolution = resolveVoiceTranscript(c.fen, c.query, 8);
  assert.equal(resolution.options.length, 0, `illegal query ${c.id} must yield no options`);
  assert.equal(resolution.hasMatches, false);
  assert.equal(resolution.top, null);
}
ok(`${vectors.illegal.length} illegal queries produce no candidates`);

// --- audio helpers ----------------------------------------------------------
const mono = downmixToMono([new Float32Array([1, 0]), new Float32Array([0, 1])]);
assert.deepEqual(Array.from(mono), [0.5, 0.5]);
ok('downmix averages channels to mono');

const constant48k = new Float32Array(48_000).fill(0.4);
const at16k = resampleLinear(constant48k, 48_000, 16_000);
assert.equal(at16k.length, 16_000);
for (const sample of at16k) assert.ok(Math.abs(sample - 0.4) < 1e-6);
ok('linear resampler maps 48 kHz -> 16 kHz and preserves a constant signal');

assert.equal(rmsLevel(new Float32Array([1, -1])), 1);
assert.equal(rmsLevel(new Float32Array()), 0);
ok('rmsLevel reports signal energy and handles empty input');

// --- scripted transcriber ---------------------------------------------------
const scripted = new ScriptedVoiceTranscriber();
const finals: string[] = [];
const partials: string[] = [];
scripted.start({ onFinal: (t) => finals.push(t), onPartial: (t) => partials.push(t) });
scripted.sayPartial('nf');
scripted.say('nf3"');
assert.deepEqual(partials, ['nf']);
assert.deepEqual(finals, ['nf3"']);
ok('ScriptedVoiceTranscriber emits partials and finals for tests/demos');

console.log(`\nvoice-smoke passed: ${checks} groups, ${vectors.resolver.length} vectors`);
