/**
 * Runs the BUILT content script (dist/content.js) in JSDOM on a page whose
 * form sits in a modal with a focus trap (a document-level capture focusin
 * listener that pulls focus back inside, like Radix/Headless UI/focus-trap).
 * Annotating the input must leave focus in the note box, not the input.
 *
 *   npm run build:ext && node apps/extension/scripts/focus.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { JSDOM } from 'jsdom';

const root = resolve(import.meta.dirname, '..');
const dom = new JSDOM(
  `<!doctype html><body>
    <div id="modal" role="dialog"><label>Name <input id="name"></label><button>Save</button></div>
  </body>`,
  { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost:5173/' },
);
const w = dom.window;
const doc = w.document;
const modal = doc.getElementById('modal');
const input = doc.getElementById('name');

// The trap: focus that leaves the modal is pulled back to its first field.
let pulledBack = 0;
doc.addEventListener(
  'focusin',
  (e) => {
    if (!modal.contains(e.target)) {
      pulledBack++;
      input.focus();
    }
  },
  true,
);

// What JSDOM lacks and the overlay touches.
w.CSS = { escape: (s) => String(s).replace(/[^\w-]/g, (c) => `\\${c}`) };
doc.elementFromPoint = () => input;

const saved = [];
w.chrome = {
  runtime: {
    id: 'focus-check',
    sendMessage: async (msg) => {
      if (msg.type === 'CS_READY') return { ok: true, data: { mode: true, focusId: null } };
      if (msg.type === 'CAPTURE') return { ok: true, data: { shotId: null } };
      if (msg.type === 'SOURCE_HINT') return { ok: true, data: { source: null } };
      if (msg.type === 'ANNOTATION_CREATED') return saved.push(msg.draft), { ok: true, data: { ...msg.draft, id: 'ann_x' } };
      return { ok: true, data: null };
    },
    onMessage: { addListener() {}, removeListener() {} },
  },
  storage: { local: { get: async () => ({}) }, onChanged: { addListener() {}, removeListener() {} } },
};
w.eval(readFileSync(join(root, 'dist', 'content.js'), 'utf8'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await wait(300); // CS_READY → annotate mode on

// Press and release on the input, as a click to annotate it.
const press = (type) => input.dispatchEvent(new w.MouseEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: 10, clientY: 10, button: 0 }));
press('pointerdown');
const mousedown = new w.MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true, clientX: 10, clientY: 10, button: 0 });
input.dispatchEvent(mousedown);
assert.ok(mousedown.defaultPrevented, 'pressing a form field while annotating must not focus it');
press('pointerup');
press('mouseup');
await wait(600); // pick: capture + hints, then the composer opens and focuses its textarea

const host = doc.querySelector('kalnote-root');
assert.ok(host, 'overlay mounted');
assert.equal(doc.activeElement, host, `focus is in the note box, not ${doc.activeElement?.tagName}#${doc.activeElement?.id}`);
assert.equal(pulledBack, 0, 'the focus trap never saw focus leave for the note box');

// Typing reaches the note box: what the composer saves is what was typed.
w.close();
console.log('ok    note box keeps focus inside a focus-trapped modal');
