import {
  KEYS,
  pageKey,
  type CaptureResponse,
  type ContentRequest,
  type CsReadyResponse,
  type Draft,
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

async function ask<T>(msg: ContentRequest): Promise<T> {
  if (!alive()) throw new Error('extension reloaded');
  const res = (await chrome.runtime.sendMessage(msg)) as PanelResponse<T> | undefined;
  if (!res?.ok) throw new Error(res && !res.ok ? res.error : 'no response');
  return res.data;
}

let page = pageKey(location.href);
let all: Draft[] = [];

const overlay = new Overlay({
  capture: async (rect) =>
    (await ask<CaptureResponse>({ type: 'CAPTURE', rect, viewport: { w: innerWidth, h: innerHeight } })).shotId,
  sourceHint: async (target) => {
    target.setAttribute('data-kalnote-pick', '');
    try {
      return (await ask<SourceHintResponse>({ type: 'SOURCE_HINT' })).source;
    } finally {
      target.removeAttribute('data-kalnote-pick');
    }
  },
  save: (draft, shotId) => ask<Draft>({ type: 'ANNOTATION_CREATED', draft, shotId }),
  exit: () => {
    overlay.setMode(false);
    void ask({ type: 'MODE_OFF' }).catch(() => {});
  },
});

const showDrafts = () => overlay.setDrafts(all.filter((d) => d.pageUrl === page));

const onMessage = (msg: ToContent, _sender: chrome.runtime.MessageSender, reply: (r: unknown) => void) => {
  if (msg.type === 'SET_MODE') overlay.setMode(msg.on);
  if (msg.type === 'FOCUS') void overlay.focus(msg.id);
  reply({ ok: true });
};

const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
  if (area === 'local' && KEYS.drafts in changes) {
    all = (changes[KEYS.drafts]!.newValue as Draft[] | undefined) ?? [];
    showDrafts();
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
  all = ((await chrome.storage.local.get(KEYS.drafts))[KEYS.drafts] as Draft[] | undefined) ?? [];
  showDrafts();
  const { mode, focusId } = await ask<CsReadyResponse>({ type: 'CS_READY' });
  if (mode) overlay.setMode(true);
  if (focusId) {
    // Give client-rendered pages a moment to draw the target.
    setTimeout(() => void overlay.focus(focusId), document.readyState === 'complete' ? 300 : 1200);
  }
})().catch(() => {});
