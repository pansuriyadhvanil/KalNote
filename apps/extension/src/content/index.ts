import { dedupeLogs, type FoldedLog } from '@kalnote/shared/diff';
import {
  DEFAULT_SETTINGS,
  isSpatial,
  KEYS,
  pageKey,
  type Settings,
  type CaptureResponse,
  type ContentRequest,
  type CsReadyResponse,
  type Draft,
  type FocusResponse,
  type LocateResponse,
  type PageLog,
  type PageNotes,
  type PanelResponse,
  type SourceHintResponse,
  type ToContent,
} from '@kalnote/shared/messages';
import { Overlay } from './overlay';

/**
 * Content script entry. Declared on every page but dormant until annotate
 * mode is switched on: one message listener and one storage listener.
 *
 * Reloading the extension orphans the old copy (its chrome.runtime is dead).
 * Each new copy fires `kalnote:teardown` first; a DOM event crosses the
 * isolated-world boundary, unlike a window flag, so the old one removes itself.
 */
const TEARDOWN = 'kalnote:teardown';
document.dispatchEvent(new CustomEvent(TEARDOWN));

const alive = () => !!chrome.runtime?.id;
// Lets the service worker see whether this frame already has a live copy
// (ensureFrames). The isolated world is shared by our scripts, not the page.
(globalThis as { __kalnoteAlive?: () => boolean }).__kalnoteAlive = alive;

async function ask<T>(msg: ContentRequest): Promise<T> {
  if (!alive()) throw new Error('extension reloaded');
  const res = (await chrome.runtime.sendMessage(msg)) as PanelResponse<T> | undefined;
  if (!res?.ok) throw new Error(res && !res.ok ? res.error : 'no response');
  return res.data;
}

let page = pageKey(location.href);
/** This page's unsent notes, its sent ones (focus / Review), and what the composer completes from. */
let all: Draft[] = [];
let sentHere: Draft[] = [];
let suggest: string[] = [];
let settings: Settings = DEFAULT_SETTINGS;
const readSettings = (v: unknown) => ({ ...DEFAULT_SETTINGS, ...((v as Partial<Settings> | undefined) ?? {}) });
/** Tells the page-world recorder whether to keep every log line and request (errors are always kept). */
const sendConfig = () => document.dispatchEvent(new CustomEvent('kalnote:config', { detail: JSON.stringify({ capture: settings.pageLog }) }));
const settingsReady = chrome.storage.local
  .get(KEYS.settings)
  .then((r) => {
    settings = readSettings(r[KEYS.settings]);
    if (!settings.pageLog) sendConfig();
  })
  .catch(() => {});

/** The Page tab's question, passed to the page-world recorder (answered synchronously). */
function pageLog(since: number, pageId: string | null): PageLog | null {
  let out: PageLog | null = null;
  const on = (e: Event) => {
    try {
      out = JSON.parse(String((e as CustomEvent).detail)) as PageLog;
    } catch {
      /* garbage: treat as no recorder */
    }
  };
  document.addEventListener('kalnote:log', on);
  document.dispatchEvent(new CustomEvent('kalnote:log?', { detail: JSON.stringify({ since, pageId }) }));
  document.removeEventListener('kalnote:log', on);
  return out; // null: no recorder here (the page was open before KalNote was installed)
}

/**
 * Notes live in the extension's IndexedDB, which a content script can't open:
 * the worker hands over this page's. Loaded on first need (annotating, a
 * focus, a review), then refreshed when the worker says this page changed
 * (NOTES_CHANGED) or the route does. Pages nobody annotates never ask.
 */
let notesLoaded: Promise<void> | null = null;
function loadNotes(): Promise<void> {
  notesLoaded = ask<PageNotes>({ type: 'GET_PAGE_NOTES', href: location.href })
    .then((r) => {
      all = r.drafts;
      sentHere = r.sent;
      suggest = r.suggestions;
      showDrafts();
    })
    .catch(() => {});
  return notesLoaded;
}
const notes = () => notesLoaded ?? loadNotes();

/** What the page-world recorder (main-world.ts) has buffered, folded for the wire. */
function pageLogs(): FoldedLog[] {
  if (!settings.logs) return [];
  let raw: unknown = [];
  const on = (e: Event) => {
    try {
      raw = JSON.parse(String((e as CustomEvent).detail));
    } catch {
      /* not ours, or garbage */
    }
  };
  document.addEventListener('kalnote:logs', on);
  document.dispatchEvent(new CustomEvent('kalnote:logs?')); // answered synchronously
  document.removeEventListener('kalnote:logs', on);
  return dedupeLogs(raw, Date.now());
}

// ---------- iframes ----------
// Every frame runs this script (all_frames). A note made in an iframe is cropped
// out of the tab's screenshot, so the frame needs its offset in the top
// viewport: each frame asks its parent, which finds the <iframe> element whose
// window sent the message and adds its own offset, up to the top.
// ponytail: postMessage is visible to the page's own "message" listeners; a
// page that chokes on foreign messages would see ours. Upgrade path: route
// offsets through the service worker with frame ids from webNavigation.

const isTop = window.top === window;
type Box = { x: number; y: number; w: number; h: number };

/** This frame's top-left in the top viewport, plus the top viewport's size. */
function frameOffset(): Promise<Box> {
  if (isTop) return Promise.resolve({ x: 0, y: 0, w: innerWidth, h: innerHeight });
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const on = (e: MessageEvent) => {
      if (e.source !== parent || e.data?.kalnote !== 'offset' || e.data.id !== id) return;
      removeEventListener('message', on);
      clearTimeout(timer);
      resolve(e.data.box as Box);
    };
    const timer = setTimeout(() => {
      removeEventListener('message', on);
      reject(new Error('no frame offset'));
    }, 1000);
    addEventListener('message', on);
    parent.postMessage({ kalnote: 'offset?', id }, '*');
  });
}

/** Answers a child frame asking where it sits. */
const onFrameAsk = (e: MessageEvent) => {
  if (e.data?.kalnote !== 'offset?' || !e.source) return;
  const frame = [...document.querySelectorAll('iframe, frame')].find((f) => (f as HTMLIFrameElement).contentWindow === e.source) as
    | HTMLIFrameElement
    | undefined;
  if (!frame) return;
  const r = frame.getBoundingClientRect();
  const cs = getComputedStyle(frame);
  void frameOffset()
    .then((mine) => {
      const box: Box = {
        x: mine.x + r.left + frame.clientLeft + parseFloat(cs.paddingLeft || '0'),
        y: mine.y + r.top + frame.clientTop + parseFloat(cs.paddingTop || '0'),
        w: mine.w,
        h: mine.h,
      };
      (e.source as Window).postMessage({ kalnote: 'offset', id: e.data.id, box }, '*');
    })
    .catch(() => {});
};

/** Whether a note lives in this frame: top-frame notes on this page, or notes made in this iframe. */
const mine = (d: Draft, key = page) => (isTop ? !d.frameUrl && d.pageUrl === key : d.frameUrl === key);
/** The URL a note was made on, in this frame's terms. */
const noteUrl = (d: Draft) => (isTop ? d.pageUrl : (d.frameUrl ?? d.pageUrl));

const overlay = new Overlay({
  top: isTop,
  capture: async (rect, force) => {
    const off = await frameOffset().catch(() => null);
    if (!off) return null;
    const shifted = { ...rect, x: rect.x + off.x, y: rect.y + off.y };
    return (await ask<CaptureResponse>({ type: 'CAPTURE', rect: shifted, viewport: { w: off.w, h: off.h }, force })).shotId;
  },
  sourceHint: async (target) => {
    target.setAttribute('data-kalnote-pick', '');
    try {
      return (await ask<SourceHintResponse>({ type: 'SOURCE_HINT' })).source;
    } finally {
      target.removeAttribute('data-kalnote-pick');
    }
  },
  save: (draft, shotId) => ask<Draft>({ type: 'ANNOTATION_CREATED', draft, shotId }),
  suggestions: () => suggest,
  logs: pageLogs,
  autoSend: () => settings.autoSend,
  exit: () => {
    overlay.setMode(false);
    void ask({ type: 'MODE_OFF' }).catch(() => {});
  },
});

/** Pins and highlights: only notes that are a place on the page (not console/network ones). */
const showDrafts = () => overlay.setDrafts(all.filter((d) => mine(d) && isSpatial(d.kind)));


const samePath = (a: string, b: string) => {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname === y.pathname;
  } catch {
    return false;
  }
};

/** A note by id, unsent or sent, if it was made on this page (in this frame). */
async function noteHere(id: string): Promise<Draft | null> {
  onRoute(); // in case the URL changed without an event we listen to
  await notes();
  const d = all.find((x) => x.id === id) ?? sentHere.find((x) => x.id === id);
  if (!d || !isSpatial(d.kind) || (!isTop && !d.frameUrl) || (isTop && d.frameUrl)) return null; // console/network notes aren't a place here
  // Sites rewrite their query/hash after load (tracking params, locale, anchors):
  // same path with the target actually present still counts as this page.
  const url = noteUrl(d);
  const here = url === page || (d.kind !== 'region' && samePath(url, location.href) && overlay.locates(d));
  return here ? d : null;
}

/** Spotlights the note if its target is on this page. The SW navigates when it isn't. */
async function focus(id: string): Promise<boolean> {
  const d = await noteHere(id);
  if (!d) return false;
  const list = all.filter((x) => mine(x, noteUrl(d)));
  void overlay.focus(d, list.indexOf(d) + 1);
  return true;
}

/** Review: crop the note's target as it looks now. */
async function locate(id: string): Promise<LocateResponse> {
  const d = await noteHere(id);
  if (!d) return { found: false, shotId: null };
  const shotId = await overlay.snapshot(d);
  return { found: shotId !== null || overlay.locates(d), shotId };
}

const onMessage = (msg: ToContent, _sender: chrome.runtime.MessageSender, reply: (r: unknown) => void) => {
  if (msg.type === 'FOCUS') {
    focus(msg.id).then(
      (found) => reply({ found } satisfies FocusResponse),
      () => reply({ found: false } satisfies FocusResponse),
    );
    return true; // async reply
  }
  if (msg.type === 'LOCATE') {
    locate(msg.id).then(reply, () => reply({ found: false, shotId: null } satisfies LocateResponse));
    return true; // async reply
  }
  if (msg.type === 'NOTES_CHANGED' && notesLoaded) void loadNotes();
  if (msg.type === 'PAGE_LOG') {
    reply(pageLog(msg.since, msg.pageId));
    return false;
  }
  if (msg.type === 'SET_MODE') {
    overlay.setMode(msg.on);
    if (msg.on) void notes();
  }
  reply({ ok: true });
  return false;
};

/** Settings stay in chrome.storage (small, and readable from here). */
const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
  if (area === 'local' && KEYS.settings in changes) {
    const was = settings.pageLog;
    settings = readSettings(changes[KEYS.settings]!.newValue);
    if (settings.pageLog !== was) sendConfig();
  }
};

// SPA navigations (pushState/replaceState/back) without a page load.
const nav = (window as { navigation?: EventTarget }).navigation;
const onRoute = () => {
  const next = pageKey(location.href);
  if (next === page) return;
  page = next;
  overlay.pageChanged();
  showDrafts();
  if (notesLoaded) void loadNotes(); // another route, other notes
};

function teardown() {
  document.removeEventListener(TEARDOWN, teardown);
  nav?.removeEventListener('currententrychange', onRoute);
  window.removeEventListener('popstate', onRoute);
  window.removeEventListener('message', onFrameAsk);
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
window.addEventListener('message', onFrameAsk);

void (async () => {
  await settingsReady;
  const { mode, focusId } = await ask<CsReadyResponse>({ type: 'CS_READY' });
  if (mode) {
    overlay.setMode(true);
    void notes();
  }
  if (focusId) {
    // Give client-rendered pages a moment to draw the target.
    setTimeout(() => void focus(focusId), document.readyState === 'complete' ? 300 : 1200);
  }
})().catch(() => {});
