// Watch both builds (side panel + SW, and the IIFE content script) without
// relying on `&` in npm scripts, which cmd.exe on Windows doesn't support.
import { build } from 'vite';
import { fileURLToPath } from 'node:url';

const here = (f) => fileURLToPath(new URL(`../${f}`, import.meta.url));

// emptyOutDir:false so a side-panel rebuild doesn't wipe content.js.
await build({ configFile: here('vite.config.ts'), build: { watch: {}, emptyOutDir: false } });
await build({ configFile: here('vite.content.config.ts'), build: { watch: {} } });
await build({ configFile: here('vite.content.config.ts'), mode: 'main', build: { watch: {} } });
