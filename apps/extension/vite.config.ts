import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export const alias = {
  '@': resolve(__dirname, 'src'),
  '@pagenote/shared': resolve(__dirname, '../../packages/shared/src'),
};

// Side panel + service worker in one build (same shape as the Nivrity extension).
// The content script is a separate IIFE build: vite.content.config.ts.
export default defineConfig({
  root: __dirname,
  plugins: [react(), tailwindcss()],
  resolve: { alias },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    minify: false, // readable output for a locally installed extension
    rollupOptions: {
      input: {
        sidepanel: resolve(__dirname, 'sidepanel.html'),
        'service-worker': resolve(__dirname, 'src/background/service-worker.ts'),
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === 'service-worker' ? 'service-worker.js' : 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
