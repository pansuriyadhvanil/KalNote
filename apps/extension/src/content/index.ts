import {
  KEYS,
  pageKey,
  pickCurrent,
  siteOf,
  type CaptureResponse,
  type ContentRequest,
  type CsReadyResponse,
  type CurrentMap,
  type Draft,
  type FocusResponse,
  type HistoryEntry,
  type NoteProject,
  type PanelResponse,
  type SourceHintResponse,
  type ToContent,
} from '@pagenote/shared/messages';
import { Overlay } from './overlay';

/**
 * Content script entry. Declared on every page but dormant until annotate
 * mode is switched on: one message listener and one storage listener.
 *
 * Reloading the extension orphans the old copy (its chrome.runtime is dead).
 * Each new copy fires `pagenote:teardown` first; a DOM event crosses the
 * isolated-world boundary, unlike a window flag, so the old one removes itself.
 */
const TEARDOWN = 'pagenote:teardown';
document.dispatchEvent(new CustomEvent(TEARDOWN));

const alive = () => !!chrome.runtime?.id;

async function ask<T>(msg: ContentRequest): Promise<T> {
  if (!alive()) throw new Error('extension reloaded');
  const res = (await chrome.runtime.sendMessage(msg)) as PanelResponse<T> | undefined;
  if (!res?.ok) throw new Error(res && !res.ok ? res.error : 'no response');
  return res.data;
}

let page = pageKey(location.href);
let all: Draft[] = [];
// For note suggestions: sent notes, and which project new notes here go into.
let sent: HistoryEntry[] = [];
let projects: NoteProject[] = [];
let currentMap: CurrentMap = {};

const overlay = new Overlay({
  capture: async (rect) =>
    (await ask<CaptureResponse>({ type: 'CAPTURE', rect, viewport: { w: innerWidth, h: innerHeight } })).shotId,
  sourceHint: async (target) => {
    target.setAttribute('data-pagenote-pick', '');
    try {
      return (await ask<SourceHintResponse>({ type: 'SOURCE_HINT' })).source;
    } finally {
      target.removeAttribute('data-pagenote-pick');
    }
  },
  save: (draft, shotId) => ask<Draft>({ type: 'ANNOTATION_CREATED', draft, shotId }),
  suggestions: () => suggestions(),
  exit: () => {
    overlay.setMode(false);
    void ask({ type: 'MODE_OFF' }).catch(() => {});
  },
});

const showDrafts = () => overlay.setDrafts(all.filter((d) => d.pageUrl === page));

// A FOCUS can arrive right after the SW injects us, before drafts have loaded.
const ready = (async () => {
  const r = await chrome.storage.local.get([KEYS.drafts, KEYS.history, KEYS.projects, KEYS.currentProject]);
  all = (r[KEYS.drafts] as Draft[] | undefined) ?? [];
  sent = (r[KEYS.history] as HistoryEntry[] | undefined) ?? [];
  projects = (r[KEYS.projects] as NoteProject[] | undefined) ?? [];
  currentMap = (r[KEYS.currentProject] as CurrentMap | undefined) ?? {};
  showDrafts();
})();

const samePath = (a: string, b: string) => {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname === y.pathname;
  } catch {
    return false;
  }
};

/** Spotlights the note if its target is on this page. The SW navigates when it isn't. */
async function focus(id: string): Promise<boolean> {
  await ready;
  onRoute(); // in case the URL changed without an event we listen to
  const d = all.find((x) => x.id === id);
  if (!d) return false;
  // Sites rewrite their query/hash after load (tracking params, locale, anchors):
  // same path with the target actually present still counts as this page.
  const here =
    d.pageUrl === page || (d.kind !== 'region' && samePath(d.pageUrl, location.href) && overlay.locates(d));
  if (!here) return false;
  void overlay.focus(d, all.filter((x) => x.pageUrl === d.pageUrl).indexOf(d) + 1);
  return true;
}

const onMessage = (msg: ToContent, _sender: chrome.runtime.MessageSender, reply: (r: unknown) => void) => {
  if (msg.type === 'FOCUS') {
    focus(msg.id).then(
      (found) => reply({ found } satisfies FocusResponse),
      () => reply({ found: false } satisfies FocusResponse),
    );
    return true; // async reply
  }
  if (msg.type === 'SET_MODE') overlay.setMode(msg.on);
  reply({ ok: true });
  return false;
};

const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
  if (area !== 'local') return;
  if (KEYS.history in changes) sent = (changes[KEYS.history]!.newValue as HistoryEntry[] | undefined) ?? [];
  if (KEYS.projects in changes) projects = (changes[KEYS.projects]!.newValue as NoteProject[] | undefined) ?? [];
  if (KEYS.currentProject in changes) currentMap = (changes[KEYS.currentProject]!.newValue as CurrentMap | undefined) ?? {};
  if (KEYS.drafts in changes) {
    all = (changes[KEYS.drafts]!.newValue as Draft[] | undefined) ?? [];
    showDrafts();
  }
};

/** Earlier notes (unsent and sent) from the project a new note here would be
 *  filed into, newest first: what the composer completes from. */
function suggestions(): string[] {
  const project = pickCurrent(siteOf(location.href), projects, currentMap);
  if (!project) return []; // first note of the day: nothing to complete from yet
  const notes = [...all, ...sent.flatMap((h) => h.annotations)]
    .filter((d) => d.projectId === project.id)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .map((d) => d.note.trim());
  return [...new Set(notes)];
}

// SPA navigations (pushState/replaceState/back) without a page load.
const nav = (window as { navigation?: EventTarget }).navigation;
const onRoute = () => {
  const next = pageKey(location.href);
  if (next === page) return;
  page = next;
  overlay.pageChanged();
  showDrafts();
};

function teardown() {
  document.removeEventListener(TEARDOWN, teardown);
  nav?.removeEventListener('currententrychange', onRoute);
  window.removeEventListener('popstate', onRoute);
  try {
    chrome.runtime.onMessage.removeListener(onMessage);
    chrome.storage.onChanged.removeListener(onStorage);
  } catch {
    /* runtime already gone */
  }
  overlay.destroy();
}

document.addEventListener(TEARDOWN, teardown);
chrome.runtime.onMessage.addListener(onMessage);
chrome.storage.onChanged.addListener(onStorage);
nav?.addEventListener('currententrychange', onRoute);
window.addEventListener('popstate', onRoute);

void (async () => {
  await ready;
  const { mode, focusId } = await ask<CsReadyResponse>({ type: 'CS_READY' });
  if (mode) overlay.setMode(true);
  if (focusId) {
    // Give client-rendered pages a moment to draw the target.
    setTimeout(() => void focus(focusId), document.readyState === 'complete' ? 300 : 1200);
  }
})().catch(() => {});
