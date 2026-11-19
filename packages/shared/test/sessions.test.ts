// Session routing. Node 24 runs this .ts file directly: `npm run test:shared`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bridgeLabel, pickSession, sessionKeyOf } from '../src/sessions.ts';

const A = { cwd: 'E:/work/shop', port: 8790, account: 'work', sessionId: 'sess-aaaaaaaa', startedAt: '2026-11-19T09:00:00Z', branch: 'main' };
const B = { cwd: 'E:/work/shop', port: 8791, account: 'work', sessionId: 'sess-bbbbbbbb', startedAt: '2026-11-19T10:30:00Z', branch: 'feature/x' };
const C = { cwd: 'E:/work/shop', port: 8792, account: 'default', sessionId: 'sess-cccccccc' };
const D = { cwd: 'E:/work/blog', port: 8793 }; // bridge before 0.4: no session id

test('one session in the folder + account: that one', () => {
  assert.deepEqual(pickSession([A, C, D], { cwd: 'E:/work/shop', account: 'work' }), { ok: A });
});

test('none running there: missing', () => {
  assert.deepEqual(pickSession([D], { cwd: 'E:/work/shop', account: 'work' }), { missing: true });
});

test('two in the same folder + account: ambiguous, newest first, never guessed', () => {
  assert.deepEqual(pickSession([A, B, C], { cwd: 'E:/work/shop', account: 'work' }), { ambiguous: [B, A] });
});

test('no account given: any account in the folder counts', () => {
  const r = pickSession([A, C], { cwd: 'E:/work/shop', account: null });
  assert.ok('ambiguous' in r && r.ambiguous.length === 2);
});

test('a bridge without an account counts as "default"', () => {
  const old = { cwd: 'E:/work/shop', port: 8794 };
  assert.deepEqual(pickSession([old, A], { cwd: 'E:/work/shop', account: 'default' }), { ok: old });
});

test('a running pinned session wins; a pinned one that ended falls back to folder + account', () => {
  assert.deepEqual(pickSession([A, B], { cwd: 'E:/work/shop', account: 'work', pinned: A.sessionId }), { ok: A });
  assert.deepEqual(pickSession([B], { cwd: 'E:/work/shop', account: 'work', pinned: A.sessionId }), { ok: B });
});

test('bridges before 0.4 are told apart by port', () => {
  assert.equal(sessionKeyOf(A), 'sess-aaaaaaaa');
  assert.equal(sessionKeyOf(D), 'port:8793');
});

test('labels tell two sessions in one folder apart', () => {
  const local = (h: number, m: number) => new Date(2026, 10, 19, h, m).toISOString();
  assert.equal(bridgeLabel({ ...A, startedAt: local(9, 5) }), 'shop · work · ⎇ main · 09:05');
  assert.equal(bridgeLabel({ ...B, startedAt: local(10, 42) }), 'shop · work · ⎇ feature/x · 10:42');
  assert.equal(bridgeLabel(D), 'blog');
  assert.equal(bridgeLabel(C), 'shop');
});
