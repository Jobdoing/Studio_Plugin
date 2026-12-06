import './runtime.mjs';
import init from './wordcraft-web-49bc9541ccf3a0d2.js';
const response = await fetch('./wordcraft-web-732faa9c9cd200c8_bg.wasm.gz');
if (!response.ok) throw new Error('EDITOR_LOAD_FAILED');
const bytes = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
await init({ module_or_path: bytes });
