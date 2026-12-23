import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/**
 * ONNX Runtime Web has a `new URL('ort-wasm-simd-threaded.wasm', import.meta.url)`
 * fallback, so Vite emits a 15 MB hashed copy under assets/. The app always sets
 * `ort.env.wasm.wasmPaths` to the self-hosted /ort/ files before creating a
 * session, so drop that unused duplicate to keep the deploy small.
 */
function dropUnusedBundledOrtWasm(): Plugin {
  return {
    name: 'chesstatic-drop-unused-bundled-ort-wasm',
    generateBundle(_options, bundle) {
      for (const file of Object.keys(bundle)) {
        if (/^assets\/ort-wasm-.*\.wasm(\.map)?$/.test(file)) {
          delete bundle[file]
        }
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), dropUnusedBundledOrtWasm()],
  // Prebundle the ONNX/worker dependencies at startup so the first Maia move in
  // dev mode does not trigger Vite's dependency re-optimization page reload.
  optimizeDeps: {
    include: ['onnxruntime-web/wasm', '@indiefoundry/maia2-onnx', 'chess.js'],
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: false,
        ws: true,
      },
    },
  },
})
