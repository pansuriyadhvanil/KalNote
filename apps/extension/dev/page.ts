/**
 * Capture harness: runs the real content script on this page with a stubbed
 * `chrome`, so overlay behaviour can be tested with `npm run fixtures`
 * (open /dev/page.html) without loading the extension. Anything that reaches
 * the page while annotating is written to the log box: it should stay quiet.
 */
import { localDay, siteOf, type ContentRequest, type Draft, type NoteProject } from '@kalnote/shared/messages';

const logBox = document.getElementById('log')!;
const log = (msg: string) => {
  logBox.textContent = `${new Date().toLocaleTimeString()}  ${msg}\n${logBox.textContent}`;
};
Object.assign(window, { log });

// Page behaviour the overlay must keep from firing while annotating.
document.addEventListener('keydown', (e) => {
  if (!(e.target instanceof HTMLInputElement) && (e.key === 's' || e.key === '/')) log(`PAGE HOTKEY "${e.key}" fired`);
});
document.querySelectorAll<HTMLAnchorElement>('a[data-route]').forEach((a) =>
  a.addEventListener('click', (e) => {
    e.preventDefault();
    history.pushState({}, '', a.dataset.route!);
    log(`SPA route → ${location.pathname}`);
  }),
);
document.addEventListener('mousedown', () => log('page mousedown (should not log while annotating)'));

// A JS hover menu (closes on mouseleave): Freeze (F) must keep it open.
const menuWrap = document.getElementById('menu-wrap')!;
const menu = document.getElementById('menu')!;
menuWrap.addEventListener('mouseenter', () => (menu.hidden = false));
menuWrap.addEventListener('mouseleave', () => (menu.hidden = true));

// ---- chrome stub ----
type Listener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;
const storageListeners: Listener[] = [];
const messageListeners: ((msg: unknown, sender: unknown, reply: (r: unknown) => void) => void)[] = [];
// What the side panel does when a note row is clicked: window.__panel({ type: 'FOCUS', id })
Object.assign(window, { __panel: (msg: unknown) => messageListeners.forEach((l) => l(msg, {}, () => {})) });
// One project for this page, so autocomplete has something to suggest from.
const devProject: NoteProject = {
  id: 'prj_dev',
  site: siteOf(location.href),
  name: 'Dev page',
  day: localDay(),
  auto: true,
  targetCwd: null,
  createdAt: new Date().toISOString(),
};
const store: Record<string, unknown> = {
  settings: { logs: true, autoSend: false },
  drafts: [],
  history: [],
  projects: [devProject],
  currentProject: { [devProject.site]: { id: devProject.id, day: devProject.day } },
};
let n = 0;

const reply = (data: unknown) => Promise.resolve({ ok: true, data });

(window as unknown as { chrome: unknown }).chrome = {
  runtime: {
    id: 'dev-harness',
    sendMessage: (msg: ContentRequest) => {
      switch (msg.type) {
        case 'CS_READY':
          return reply({ mode: true, focusId: null });
        case 'CAPTURE':
          log(`capture ${Math.round(msg.rect.w)}×${Math.round(msg.rect.h)} at ${Math.round(msg.rect.x)},${Math.round(msg.rect.y)}`);
          return reply({ shotId: null });
        case 'SOURCE_HINT':
          return reply({ source: null });
        case 'ANNOTATION_CREATED': {
          const draft: Draft = { ...msg.draft, id: `ann_dev${++n}`, hasShot: false, projectId: devProject.id, createdAt: new Date().toISOString() };
          store.drafts = [...(store.drafts as Draft[]), draft];
          console.log('[harness] draft', draft);
          log(`saved ${draft.kind} note: ${draft.note}`);
          // What the worker does after a write: tell the page its notes changed.
          setTimeout(() => messageListeners.forEach((l) => l({ type: 'NOTES_CHANGED' }, {}, () => {})), 0);
          return reply(draft);
        }
        case 'GET_PAGE_NOTES': {
          const drafts = store.drafts as Draft[];
          return reply({ drafts, sent: [], suggestions: [...new Set(drafts.map((d) => d.note).reverse())] });
        }
        case 'MODE_OFF':
          log('annotate mode off (Esc / Done). Reload to turn it back on.');
          return reply(null);
      }
    },
    onMessage: { addListener: (l: (typeof messageListeners)[number]) => messageListeners.push(l), removeListener() {} },
  },
  storage: {
    local: { get: async (k: string | string[]) => Object.fromEntries((Array.isArray(k) ? k : [k]).map((key) => [key, store[key]])) },
    onChanged: { addListener: (l: Listener) => storageListeners.push(l), removeListener() {} },
  },
};

// The page-world recorder runs at document_start in the extension; here, first.
await import('../src/content/main-world');
await import('../src/content/index');
log('harness ready: annotate mode is ON');

// Errors for the "Page errors" chip: annotate anything after load and it shows "3 page errors".
console.error('Warning: Each child in a list should have a unique %s prop. Check the render method of `%s`.', 'key', 'Itinerary');
void fetch('/api/packages/kailash-yatra/pricing?token=secret').catch(() => {});
setTimeout(() => {
  throw new TypeError("Cannot read properties of undefined (reading 'price')");
}, 0);
