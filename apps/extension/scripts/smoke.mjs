/**
 * Loads the BUILT side panel in a headless DOM with chrome.* mocked, once per
 * scenario, and fails if it throws, logs a React error, or doesn't show the
 * text that scenario must show. A panel that throws during render is just a
 * blank pane in Chrome, so this is much cheaper to catch here (Nivrity pattern).
 *
 *   npm run build:ext && npm run smoke
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const root = resolve(import.meta.dirname, '..');
const localDay = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fx = JSON.parse(readFileSync(join(root, 'dev', 'fixtures.json'), 'utf8'));
const byStatus = (s) => fx.history.find((h) => h.status === s).batchId;

const charDham = { ...fx.page, url: 'https://example.com/packages/char-dham', title: 'Char Dham Yatra' };
// Two Claude sessions in the same folder and account (0.4 bridges: session ids, branches).
const twin = (port, sessionId, branch, startedAt) => ({ ...fx.bridges[0], version: '0.4.0', port, sessionId, branch, startedAt });
const twins = [twin(8790, 'sess-main-0001', 'main', '2026-11-19T09:00:00Z'), twin(8791, 'sess-feat-0002', 'feature/pricing', '2026-11-19T10:30:00Z')];

/** name → [fixture overrides, strings that must appear, buttons to click first (by text)] */
const SCENARIOS = {
  first_run: [{ settings: { ...fx.settings, token: '' }, drafts: [], history: [], bridges: [] }, ['Bridge token', 'KalNote']],
  empty: [{ drafts: [], history: [] }, ['No notes yet', 'Annotate this page', 'kalki-travel-web']],
  notes: [{}, ['Kailash Yatra Package', 'Char Dham Yatra', 'Increase the heading size', 'this page']],
  offline: [{ bridges: [] }, ['Claude Code offline']],
  choose: [{ settings: { ...fx.settings, targetCwd: null }, bridges: fx.bridges }, ['Choose a session']],
  locked: [{ page: fx.lockedPage }, ['doesn’t allow annotating']],
  mode_on: [{ mode: true }, ['Annotating · click, select or Shift-drag']],
  waiting: [{ active: byStatus('accepted') }, ['waiting for Claude']],
  acknowledged: [{ active: byStatus('received') }, ['Claude acknowledged']],
  done: [{ active: byStatus('done') }, ['Claude finished', 'Made the pricing card sticky']],
  failed: [{ active: byStatus('failed') }, ['The bridge rejected your token.']],
  projects: [{}, ['example.com · 30 Oct 2026', 'today']],
  new_site: [{ current: { site: 'shop.example.org', projectId: null, suggestedName: 'shop.example.org · 30 Oct 2026' } }, ['shop.example.org · 30 Oct 2026', 'No notes yet']],
  note_badges: [{}, ['4 errors', 'Match · 3', 'Follow-up']],
  live_mode: [{ drafts: [], settings: { ...fx.settings, autoSend: true } }, ['Live mode is on', 'the moment you save it']],
  review: [
    { active: byStatus('done'), page: charDham },
    ['Review changes', 'Claude says:', 'of 3 checked', 'Before', 'After', 'Looks right', 'Still wrong'],
    ['Review changes'],
  ],
  review_progress: [{}, ['2/3 checked · 1 sent back'], ['History']],
  // Several sessions match: Send asks which, newest first, never guesses.
  ambiguous_session: [{ bridges: twins }, ['Several sessions', 'Which Claude session?', 'feature/pricing', 'Remember for this project'], ['Select all', 'Send to Claude']],
  // Page tab: the tab's console, its network with a request opened (secrets hidden), and picking + sending.
  page_console: [{}, ['Cannot read properties of undefined', '×2', 'Deprecated: useCartV1', 'Keep across reloads', 'Errors'], ['Page']],
  page_network: [{}, ['/api/checkout', '500', 'Request headers', '<redacted>', 'Copy as cURL', 'price is null for item 7'], ['Page', 'network', '/api/checkout']],
  // Console/network notes: listed as one-liners, and Review checks them against the page log.
  log_notes: [{}, ['GET /config.json → 404']],
  review_log: [
    { active: 'kn_fixture_logs' },
    ['Since Claude’s fix', 'Still 500 Internal Server Error', 'Seen ×2 since Claude finished'],
    ['Review changes'],
  ],
  page_send: [{}, ['msg:SEND_PAGE_ITEMS'], ['Page', 'css:[aria-label="Select this message"]', 'Send to Claude']],
  // Hovering anything with a title shows the coral tooltip instead of the browser's.
  tooltip: [{}, ['Live mode: send each note as soon as you save it'], [], 'button[aria-label="Live mode"]'],
};

// Each scenario needs a fresh module registry: re-run self per scenario.
if (!process.env.SMOKE_SCENARIO) {
  const { spawnSync } = await import('node:child_process');
  let failures = 0;
  for (const name of Object.keys(SCENARIOS)) {
    const r = spawnSync(process.execPath, [import.meta.filename], { stdio: 'inherit', env: { ...process.env, SMOKE_SCENARIO: name } });
    if (r.status !== 0) failures++;
  }
  console.log(failures ? `\n${failures} smoke scenario(s) failed` : `\nall ${Object.keys(SCENARIOS).length} smoke scenarios passed`);
  process.exit(failures ? 1 : 0);
}

const name = process.env.SMOKE_SCENARIO;
const [over, expected, clicks = [], hover] = SCENARIOS[name];
const data = {
  drafts: fx.drafts,
  history: fx.history,
  bridges: fx.bridges.slice(0, 1),
  settings: fx.settings,
  page: fx.page,
  mode: false,
  active: null,
  // The panel tags today's automatic project by the real date: keep the fixture's "today" project dated today.
  projects: fx.projects.map((p) => (p.id === 'prj_fx_today' ? { ...p, day: localDay() } : p)),
  current: fx.current,
  ...over,
};

const assets = join(root, 'dist', 'assets');
const entry = readdirSync(assets).find((f) => f.startsWith('sidepanel-') && f.endsWith('.js'));
if (!entry) {
  console.error('No built panel bundle: run `npm run build:ext` first.');
  process.exit(1);
}

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/sidepanel.html', // JSDOM gives chrome-extension:// an opaque origin (no localStorage)
  pretendToBeVisual: true,
});
const errors = [];
/** Message types the panel sent the worker (expected "msg:TYPE" checks these). */
const seen = new Set();
dom.window.addEventListener('error', (e) => errors.push(e.error ?? e.message));

const event = () => {
  const fns = [];
  return { addListener: (f) => fns.push(f), removeListener: (f) => fns.splice(fns.indexOf(f) >>> 0, 1), fire: (...a) => fns.forEach((f) => f(...a)) };
};

globalThis.chrome = {
  runtime: {
    getManifest: () => ({ version: '0.1.0' }),
    sendMessage: async (msg) => {
      seen.add(msg?.type);
      switch (msg?.type) {
        case 'GET_STATE':
          return {
            ok: true,
            data: { drafts: data.drafts, history: data.history, settings: data.settings, page: data.page, mode: data.mode, projects: data.projects, current: data.current },
          };
        case 'DISCOVER_BRIDGES':
          return { ok: true, data: { bridges: data.bridges, unauthorized: false } };
        case 'RECHECK':
          return { ok: true, data: { status: 'captured' } };
        case 'GET_PAGE_LOG':
          return { ok: true, data: { supported: true, log: msg.since ? { ...fx.pageLog, console: [], network: [] } : fx.pageLog } };
        default:
          return { ok: true, data: null };
      }
    },
    onMessage: event(),
  },
  storage: {
    local: { get: async () => ({}), set: async () => {} },
    // Each window's bar tracks its own batch (active:<windowId>); this panel is window 1.
    session: { get: async () => (data.active ? { 'active:1': data.active } : {}), set: async () => {}, remove: async () => {} },
    onChanged: event(),
  },
  tabs: { onActivated: event(), onUpdated: event(), create: async () => {} },
  windows: { onFocusChanged: event(), getCurrent: async () => ({ id: 1 }) },
};

dom.window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
for (const key of [
  'window', 'document', 'navigator', 'location', 'localStorage', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent',
  'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'DOMParser', 'matchMedia',
]) {
  Object.defineProperty(globalThis, key, { value: dom.window[key], writable: true, configurable: true });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = false;

const originalError = console.error;
console.error = (...args) => {
  errors.push(args.map(String).join(' '));
  originalError(...args);
};

try {
  await import(pathToFileURL(join(assets, entry)).href);
} catch (err) {
  console.error = originalError;
  console.error(`FAIL  ${name}: bundle threw on load\n${err?.stack ?? err}`);
  process.exit(1);
}
await new Promise((r) => setTimeout(r, 500));
// The splash plays on every open (checked now: after several clicks it has legitimately finished).
const splashMissing = [];
if (!dom.window.document.querySelector('.splash')) splashMissing.push('<.splash> markup');
if (dom.window.document.documentElement.dataset.splash !== 'run') splashMissing.push('html[data-splash=run]');
for (const label of clicks) {
  // "css:…" clicks the first match of a selector (checkboxes have no text); else a button by its text.
  const el = label.startsWith('css:')
    ? dom.window.document.querySelector(label.slice(4))
    : [...dom.window.document.querySelectorAll('button, [role="tab"], [role="radio"]')].find((b) => b.textContent?.includes(label));
  if (!el) errors.push(`no button "${label}" to click`);
  else {
    // Base UI tabs switch on pointerdown/mousedown; plain buttons on click.
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) el.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true, button: 0 }));
  }
  await new Promise((r) => setTimeout(r, 300));
}
if (hover) {
  const el = dom.window.document.querySelector(hover);
  if (!el) errors.push(`nothing matches ${hover} to hover`);
  else {
    el.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 500));
    if (el.hasAttribute('title')) errors.push('the native title is still there (browser tooltip would show too)');
    if (!dom.window.document.querySelector('[role="tooltip"]')) errors.push('no [role=tooltip] after hovering');
  }
}
console.error = originalError;

const text = dom.window.document.body.textContent ?? '';
const missing = expected.filter((s) => (s.startsWith('msg:') ? !seen.has(s.slice(4)) : !text.includes(s)));
missing.push(...splashMissing);

if (errors.length || missing.length) {
  console.error(`FAIL  ${name}`);
  for (const e of errors) console.error(`  error: ${String(e?.stack ?? e).split('\n')[0]}`);
  for (const m of missing) console.error(`  missing: ${m}`);
  process.exit(1);
}
console.log(`ok    ${name}`);
process.exit(0);
