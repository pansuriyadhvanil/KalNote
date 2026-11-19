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

// ---------- Page tab (0.5): every console level, every request with bodies ----------
{
  const dom2 = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', url: 'http://localhost:5173/shop' });
  const p = dom2.window;
  // What JSDOM lacks: real fetch types (Node's), so bodies are streamed like in Chrome.
  Object.assign(p, { Headers, Response, TextDecoder, ReadableStream });
  for (const k of ['error', 'warn', 'info', 'log', 'debug']) p.console[k] = () => {};
  const big = 'x'.repeat(120_000);
  p.fetch = async (u) => {
    const url = String(u);
    if (url.includes('/big')) return new Response(big, { status: 200, headers: { 'content-type': 'text/plain' } });
    if (url.includes('/fail')) return new Response('{"error":"price is null"}', { status: 500, statusText: 'Internal Server Error', headers: { 'content-type': 'application/json' } });
    return new Response('{"items":[1,2]}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  p.eval(readFileSync(join(root, 'dist', 'main-world.js'), 'utf8'));
  const ask = (since = 0, pageId) => {
    let out = null;
    const on = (e) => (out = JSON.parse(e.detail));
    p.document.addEventListener('kalnote:log', on);
    p.document.dispatchEvent(new p.CustomEvent('kalnote:log?', { detail: JSON.stringify({ since, pageId }) }));
    p.document.removeEventListener('kalnote:log', on);
    return out;
  };

  p.console.log('cart opened', { items: 2 });
  p.console.warn('Deprecated: %s', 'useCartV1');
  p.console.error('Checkout failed');
  await p.fetch('/api/cart?page=2');
  await p.fetch('/api/fail', { method: 'post', headers: { Authorization: 'Bearer abcdefghijkl', 'Content-Type': 'application/json' }, body: '{"qty":2}' });
  await p.fetch('/api/big');
  await new Promise((r) => setTimeout(r, 50)); // bodies are read off the page's response, asynchronously

  const all = ask();
  assert.match(all.pageId, /^[a-z0-9]{4,}$/);
  assert.deepEqual(all.console.map((c) => [c.level, c.message]), [
    ['log', 'cart opened {"items":2}'],
    ['warn', 'Deprecated: useCartV1'],
    ['error', 'Checkout failed'],
  ]);
  const [ok, fail, bigReq] = all.network;
  assert.equal(ok.url, 'http://localhost:5173/api/cart?page=2', 'the Page tab keeps the full URL (redacted only on the way out)');
  assert.equal(ok.status, 200);
  assert.equal(ok.responseBody, '{"items":[1,2]}');
  assert.equal(fail.method, 'POST');
  assert.equal(fail.status, 500);
  assert.equal(fail.requestHeaders.authorization, 'Bearer abcdefghijkl');
  assert.equal(fail.requestBody, '{"qty":2}');
  assert.equal(fail.responseBody, '{"error":"price is null"}');
  assert.ok(!fail.pending && typeof fail.durationMs === 'number');
  assert.equal(bigReq.responseBody.length, 50_000);
  assert.equal(bigReq.truncated, true);

  // Cursor: nothing new since the last seq; another page instance's cursor starts over.
  const last = Math.max(...all.console.map((c) => c.seq), ...all.network.map((r) => r.seq));
  const none = ask(last, all.pageId);
  assert.equal(none.console.length + none.network.length, 0);
  assert.equal(ask(last, 'otherpage').console.length, 3);

  // Capture off: logs and requests stop, errors are still kept.
  p.document.dispatchEvent(new p.CustomEvent('kalnote:config', { detail: JSON.stringify({ capture: false }) }));
  p.console.log('quiet');
  p.console.error('still an error');
  await p.fetch('/api/cart');
  const after = ask(last, all.pageId);
  assert.deepEqual(after.console.map((c) => c.message), ['still an error']);
  assert.equal(after.network.length, 0);
  assert.equal(after.capture, false);
  p.close();
}
console.log('ok    page-world recorder');
