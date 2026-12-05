import './runtime.mjs';
import init from './wordcraft-web-49bc9541ccf3a0d2.js';
const response = await fetch('./wordcraft-web-6bc89c1bc896625_bg.wasm.gz');
if (!response.ok) throw new Error('EDITOR_LOAD_FAILED');
const bytes = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
await init({ module_or_path: bytes });
