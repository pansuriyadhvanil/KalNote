/**
 * The service worker's storage layer (background/state.ts + migrate.ts),
 * bundled as-is and run against an in-memory IndexedDB (fake-indexeddb) with
 * chrome.* mocked. Checks the 0.3 → 0.4 move keeps every note, batch and
 * project (and the old keys), and the per-record writes behave.
 *
 *   node apps/extension/scripts/storage.mjs
 */
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '..');
const out = mkdtempSync(join(tmpdir(), 'kalnote-storage-'));
await build({
  stdin: { contents: `export * from './src/background/state.ts';`, resolveDir: root, loader: 'ts' },
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  tsconfig: join(root, 'tsconfig.json'),
  outfile: join(out, 'state.mjs'),
  logLevel: 'error',
});

// 0.3 data, as chrome.storage.local held it.
const note = (id, i) => ({
  id,
  kind: 'element',
  pageUrl: 'https://shop.test/cart',
  pageTitle: 'Cart',
  note: `note ${i}`,
  rect: { x: 0, y: 0, w: 10, h: 10 },
  viewport: { w: 1000, h: 800, dpr: 1 },
  createdAt: `2026-11-0${i}T10:00:00.000Z`,
  hasShot: false,
  projectId: 'prj_a',
});
const local = {
  settings: { token: 't' },
  drafts: [note('ann_1', 1), note('ann_2', 2)],
  history: [{ batchId: 'kn_old_batch', cwd: '/w', project: 'w', port: 8790, annotations: [note('ann_0', 1)], submittedAt: '2026-11-01T11:00:00.000Z', status: 'done', updatedAt: '2026-11-01T11:00:00.000Z' }],
  projects: [{ id: 'prj_a', site: 'shop.test', name: 'Shop', day: '2026-11-01', auto: true, targetCwd: null, createdAt: '2026-11-01T09:00:00.000Z' }],
};
const told = [];
globalThis.chrome = {
  storage: {
    local: {
      get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((k) => k in local).map((k) => [k, structuredClone(local[k])])),
      set: async (o) => Object.assign(local, structuredClone(o)),
    },
    session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
  },
  tabs: {
    query: async () => [{ id: 7, url: 'https://shop.test/cart?ref=1' }, { id: 8, url: 'https://elsewhere.test/' }],
    sendMessage: async (tabId, msg) => told.push([tabId, msg.type]),
  },
};

const state = await import(pathToFileURL(join(out, 'state.mjs')).href);

// Migration: everything arrives, the marker is set, the old arrays stay.
assert.deepEqual((await state.getDrafts()).map((d) => d.id), ['ann_1', 'ann_2']);
assert.deepEqual((await state.getHistory()).map((h) => h.batchId), ['kn_old_batch']);
assert.deepEqual((await state.getProjects()).map((p) => p.id), ['prj_a']);
assert.equal(local.schema, 2);
assert.equal(local.drafts.length, 2, 'old keys are kept until a later version');

// Per-record writes, and only the tab on that page hears about it.
await state.putDrafts([{ ...note('ann_3', 3), note: 'new' }]);
await state.deleteDrafts(['ann_1']);
assert.deepEqual((await state.getDrafts()).map((d) => d.id), ['ann_2', 'ann_3']);
await new Promise((r) => setTimeout(r, 10));
assert.ok(told.every(([tabId, type]) => tabId === 7 && type === 'NOTES_CHANGED') && told.length >= 2);

// History keeps the newest 100; pruned batches report their notes (to free shots).
const batch = (i) => ({ ...local.history[0], batchId: `kn_b${String(i).padStart(4, '0')}`, submittedAt: new Date(Date.UTC(2026, 10, 2, 0, i)).toISOString(), annotations: [note(`ann_h${i}`, 1)] });
const pruned = [];
for (let i = 0; i <= 100; i++) pruned.push(...(await state.putHistory(batch(i)))); // 1 migrated + 101 new
const history = await state.getHistory();
assert.equal(history.length, state.HISTORY_LIMIT);
assert.equal(history[0].batchId, 'kn_b0100', 'newest first');
assert.ok(pruned.includes('ann_0') && pruned.includes('ann_h0'), 'the two oldest were pruned');

// A second wake doesn't re-import anything.
local.drafts.push(note('ann_late', 4));
assert.ok(!(await state.getDrafts()).some((d) => d.id === 'ann_late'));

rmSync(out, { recursive: true, force: true });
console.log('ok    storage: 0.3 data migrates, per-record writes, history cap');
process.exit(0); // the worker's BroadcastChannel would keep Node alive
