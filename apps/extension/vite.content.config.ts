import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { alias } from './vite.config';

// Content scripts can't be ES modules, and Rollup can't emit IIFE from a
// multi-input build, so content.js gets its own pass. Runs after the main
// build (which empties dist/), hence emptyOutDir:false.
export default defineConfig({
  root: __dirname,
  resolve: { alias },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    copyPublicDir: false,
    minify: false,
    lib: {
      entry: resolve(__dirname, 'src/content/index.ts'),
      formats: ['iife'],
      name: 'PageNote',
      fileName: () => 'content.js',
    },
  },
});
