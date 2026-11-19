// Pure shared helpers. Node 24 runs this .ts file directly: `npm run test:shared`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transformSync } from 'esbuild';
import { dedupeLogs, styleDiff, type RawLog } from '../src/diff.ts';
import { appFrame, cleanSourcePath, decodeMappings, mapUrlOf, originalPosition, parseStack } from '../src/sourcemap.ts';

test('styleDiff keeps only differing properties, this → reference', () => {
  const d = styleDiff({ padding: '12px', color: 'red', gap: '4px' }, { padding: '16px', color: 'red', margin: '8px' });
  assert.deepEqual(d, { padding: ['12px', '16px'], gap: ['4px', 'none'], margin: ['none', '8px'] });
  assert.equal(Object.keys(styleDiff({ a: '1', b: '1', c: '1' }, {}, 2)).length, 2);
});

test('dedupeLogs folds repeats, drops old entries, newest first', () => {
  const now = 1_000_000;
  const raw: RawLog[] = [
    { kind: 'error', message: 'boom', at: now - 5000 },
    { kind: 'error', message: 'boom', at: now - 1000 },
    { kind: 'network', message: 'GET /api 500', method: 'GET', url: '/api', status: 500, at: now - 3000 },
    { kind: 'console', message: 'too old', at: now - 200_000 },
  ];
  const out = dedupeLogs(raw, now);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { kind: 'error', message: 'boom', count: 2, agoMs: 1000 });
  assert.equal(out[1]!.status, 500);
  assert.equal(dedupeLogs([{ kind: 'error', message: 'x'.repeat(900), at: now }], now)[0]!.message.length, 500);
});

test('dedupeLogs drops malformed entries a page could plant', () => {
  const now = 5000;
  const junk = [null, 'x', { kind: 'warn', message: 'x', at: now }, { kind: 'error', message: 1, at: now }, { kind: 'error', message: 'ok', status: 1.5, url: {}, at: now }];
  assert.deepEqual(dedupeLogs(junk, now), [{ kind: 'error', message: 'ok', count: 1, agoMs: 0 }]);
  assert.deepEqual(dedupeLogs({ not: 'an array' }, now), []);
});

test('parseStack + appFrame skip React and dependency frames', () => {
  const stack = [
    'Error: react-stack-top-frame',
    '    at exports.jsxDEV (http://localhost:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1:250:30)',
    '    at Card (http://localhost:5173/src/components/Card.tsx?t=17:42:7)',
    '    at http://localhost:5173/src/App.tsx:10:3',
  ].join('\n');
  const frames = parseStack(stack);
  assert.equal(frames.length, 3);
  assert.deepEqual(appFrame(frames), { url: 'http://localhost:5173/src/components/Card.tsx?t=17', line: 42, col: 7 });
});

test('decodeMappings reads multi-character VLQ values', () => {
  // "gBAAgB": genCol 16, src 0, line 0, col 16.
  assert.deepEqual(decodeMappings('gBAAgB'), [[[16, 0, 0, 16]]]);
  assert.deepEqual(decodeMappings('AAAA;AACA,IAAI'), [[[0, 0, 0, 0]], [[0, 0, 1, 0], [4, 0, 1, 4]]]);
});

test('originalPosition maps a real esbuild jsxDEV call back to its TSX line', () => {
  const src = ['type P = { n: number };', '', 'export function App({ n }: P) {', '  const x = n * 2;', '  return <div className="x">{x}</div>;', '}', ''].join('\n');
  const out = transformSync(src, { loader: 'tsx', sourcemap: 'inline', sourcefile: 'App.tsx', jsx: 'automatic', jsxDev: true });
  const lines = out.code.split('\n');
  const i = lines.findIndex((l) => l.includes('jsxDEV("div"'));
  assert.ok(i >= 0, 'esbuild output has the jsxDEV call');
  const url = mapUrlOf(out.code)!;
  assert.match(url, /^data:application\/json;base64,/);
  const map = JSON.parse(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64').toString('utf8'));
  const pos = originalPosition(map, i + 1, lines[i]!.indexOf('jsxDEV') + 1);
  assert.equal(pos?.source, 'App.tsx');
  assert.equal(pos?.line, 5);
});

test('originalPosition follows indexed (sectioned) maps', () => {
  const map = { sections: [{ offset: { line: 0, column: 0 }, map: { sources: ['a.ts'], mappings: 'AAAA' } }, { offset: { line: 10, column: 0 }, map: { sources: ['b.ts'], mappings: 'AACA' } }] };
  assert.deepEqual(originalPosition(map, 11, 1), { source: 'b.ts', line: 2, col: 1 });
  assert.deepEqual(originalPosition(map, 1, 1), { source: 'a.ts', line: 1, col: 1 });
});

test('cleanSourcePath gives a repo path', () => {
  assert.equal(cleanSourcePath('App.tsx', 'http://localhost:5173/src/App.tsx?t=1'), 'src/App.tsx');
  assert.equal(cleanSourcePath('http://localhost:5173/src/a%20b.tsx?t=1'), 'src/a b.tsx');
  assert.equal(cleanSourcePath('webpack://_N_E/./src/app/page.tsx?abc'), 'src/app/page.tsx');
  assert.equal(cleanSourcePath('webpack-internal:///(app-pages-browser)/./src/x.tsx'), 'src/x.tsx');
  assert.equal(cleanSourcePath('/Users/me/proj/src/App.tsx', 'http://localhost:5173/src/App.tsx'), '/Users/me/proj/src/App.tsx');
  assert.equal(cleanSourcePath('C:/dev/proj/src/App.tsx'), 'C:/dev/proj/src/App.tsx');
});
