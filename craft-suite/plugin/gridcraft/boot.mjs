import './runtime.mjs';
import init from './gridcraft-web-b71f0afd888b78d6.js';
const response = await fetch('./gridcraft-web-da69ef4e16a37d57_bg.wasm.gz');
if (!response.ok) throw new Error('EDITOR_LOAD_FAILED');
const bytes = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
await init({ module_or_path: bytes });
