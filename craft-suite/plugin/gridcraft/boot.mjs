import './runtime.mjs';
import init from './gridcraft-web-b71f0afd888b78d6.js';
const response = await fetch('./gridcraft-web-b102c0671c4c61c2_bg.wasm.gz');
if (!response.ok) throw new Error('EDITOR_LOAD_FAILED');
const bytes = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
await init({ module_or_path: bytes });
