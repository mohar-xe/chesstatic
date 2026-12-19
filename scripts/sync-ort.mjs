#!/usr/bin/env node
/** Copy the ONNX Runtime Web WASM runtime into public/ort for self-hosting. */
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(root, 'node_modules/onnxruntime-web/dist');
const target = resolve(root, 'public/ort');
const files = ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'];

mkdirSync(target, { recursive: true });
for (const file of files) {
  const from = resolve(source, file);
  const to = resolve(target, file);
  copyFileSync(from, to);
  console.log(`[sync-ort] ${file} (${(statSync(to).size / 1e6).toFixed(2)} MB)`);
}
