import './runtime.mjs';
import init from './deckcraft-web-910daceea25f238f.js';
const response = await fetch('./deckcraft-web-5d6e37fe55e14629_bg.wasm.gz');
if (!response.ok) throw new Error('EDITOR_LOAD_FAILED');
const bytes = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
await init({ module_or_path: bytes });
