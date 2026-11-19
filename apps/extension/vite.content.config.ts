import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { alias } from './vite.config';

// Content scripts can't be ES modules, and Rollup can't emit IIFE from a
// multi-input build, so each content script gets its own pass. Runs after the
// main build (which empties dist/), hence emptyOutDir:false.
//   default:      content.js     (isolated world: overlay, locator)
//   --mode main:  main-world.js  (page world: error recorder)
export default defineConfig(({ mode }) => {
  const main = mode === 'main';
  return {
    root: __dirname,
    resolve: { alias },
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      copyPublicDir: false,
      minify: false,
      lib: {
        entry: resolve(__dirname, main ? 'src/content/main-world.ts' : 'src/content/index.ts'),
        formats: ['iife'],
        // No exports, so Rollup creates no global with this name.
        name: main ? 'KalNoteRecorder' : 'KalNote',
        fileName: () => (main ? 'main-world.js' : 'content.js'),
      },
    },
  };
});
