/**
 * Runs the BUILT page-world recorder (dist/main-world.js) in JSDOM and checks
 * what it hands the content script: formatted console errors, uncaught errors,
 * failed requests with the query string stripped, and nothing for successes.
 *
 *   npm run build:ext && node apps/extension/scripts/recorder.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { JSDOM } from 'jsdom';

const root = resolve(import.meta.dirname, '..');
const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', url: 'http://localhost:5173/app?token=secret' });
const w = dom.window;
w.console.error = () => {}; // the recorder wraps whatever console.error the page has
w.fetch = async (u) => ({ status: String(u).includes('bad') ? 500 : 200, statusText: 'Internal Server Error' });
w.eval(readFileSync(join(root, 'dist', 'main-world.js'), 'utf8'));

w.console.error('Warning: Each child in a list should have a unique %s prop.', 'key');
w.dispatchEvent(new w.ErrorEvent('error', { message: 'TypeError: x is undefined', filename: 'http://localhost:5173/src/App.tsx?t=1', lineno: 4, colno: 9 }));
await w.fetch('/api/bad?token=abc');
await w.fetch('/api/ok');

let got = null;
w.document.addEventListener('kalnote:logs', (e) => (got = JSON.parse(e.detail)));
w.document.dispatchEvent(new w.CustomEvent('kalnote:logs?'));
const logs = got.map(({ at, ...r }) => (assert.equal(typeof at, 'number'), r));

assert.deepEqual(logs, [
  { kind: 'console', message: 'Warning: Each child in a list should have a unique key prop.' },
  { kind: 'error', message: 'TypeError: x is undefined', source: '/src/App.tsx:4:9' },
  { kind: 'network', method: 'GET', url: '/api/bad', status: 500, message: 'Internal Server Error' },
]);
assert.ok(!JSON.stringify(got).includes('token'), 'query strings never leave the page');
assert.equal(w.KalNoteRecorder, undefined, 'no page global');
w.close();
console.log('ok    page-world recorder');
