import type { Annotation, BatchStatus, BridgeHealth, Rect, SourceHint } from './schema';

/** Extension-internal contracts (types only, so importing them pulls no zod
 *  into the side panel or content script). */

/** An annotation as stored in chrome.storage: screenshot lives in IndexedDB. */
export type Draft = Omit<Annotation, 'screenshot'> & { hasShot: boolean };

/** What the content script builds before the SW adds id/screenshot. */
export type DraftInput = Omit<Draft, 'id' | 'hasShot' | 'createdAt'>;

export type HistoryStatus = 'sending' | BatchStatus | 'failed';

export type HistoryEntry = {
  batchId: string;
  cwd: string;
  project: string;
  port: number;
  annotations: Draft[];
  submittedAt: string;
  status: HistoryStatus;
  summary?: string;
  error?: string;
  errorKind?: ErrorKind;
  updatedAt: string;
};

export type Bridge = Omit<BridgeHealth, 'ok' | 'name'>;

export type ThemePref = 'light' | 'dark' | 'system';

export type Settings = {
  token: string;
  targetCwd: string | null;
  screenshots: boolean;
  theme: ThemePref;
};

export const DEFAULT_SETTINGS: Settings = { token: '', targetCwd: null, screenshots: true, theme: 'system' };

export type PageInfo = { tabId: number | null; url: string; title: string; supported: boolean };

export type PanelState = {
  drafts: Draft[];
  history: HistoryEntry[];
  settings: Settings;
  page: PageInfo;
  mode: boolean;
};

export type ErrorKind =
  | 'locked_page'
  | 'bridge_offline'
  | 'bad_token'
  | 'no_bridge_selected'
  | 'too_large'
  | 'generic';

export type PanelResponse<T> = { ok: true; data: T } | { ok: false; error: string; kind: ErrorKind };

/** Side panel → service worker. */
export type PanelRequest =
  | { type: 'GET_STATE' }
  | { type: 'SET_MODE'; on: boolean }
  | { type: 'UPDATE_DRAFT'; id: string; note: string }
  | { type: 'DELETE_DRAFTS'; ids: string[] }
  | { type: 'FOCUS_ANNOTATION'; id: string }
  | { type: 'SEND_BATCH'; ids: string[] }
  | { type: 'RESEND'; batchId: string } // new batchId, same notes
  | { type: 'RETRY'; batchId: string } // same batchId (idempotent on the bridge)
  | { type: 'REFRESH_BATCHES' }
  | { type: 'DISCOVER_BRIDGES' }
  | { type: 'SAVE_SETTINGS'; settings: Partial<Settings> }
  | { type: 'TEST_CONNECTION' }
  | { type: 'DELETE_HISTORY'; batchIds: string[] }
  | { type: 'SET_ACTIVE'; batchId: string | null };

export type DiscoverResult = { bridges: Bridge[]; unauthorized: boolean };

/** Content script → service worker. */
export type ContentRequest =
  | { type: 'CS_READY' }
  | { type: 'CAPTURE'; rect: Rect; viewport: { w: number; h: number } }
  | { type: 'SOURCE_HINT' }
  | { type: 'ANNOTATION_CREATED'; draft: DraftInput; shotId: string | null }
  | { type: 'MODE_OFF' };

export type CsReadyResponse = { mode: boolean; focusId: string | null };
/** The crop is parked in IndexedDB under a temp key until the note is saved. */
export type CaptureResponse = { shotId: string | null };
export type SourceHintResponse = { source: SourceHint | null };
/** Reply to FOCUS: false means the note's target isn't on this page. */
export type FocusResponse = { found: boolean };

/** Service worker → content script. Drafts reach the page via storage.onChanged. */
export type ToContent = { type: 'PING' } | { type: 'SET_MODE'; on: boolean } | { type: 'FOCUS'; id: string };

/** Storage keys (chrome.storage.local unless noted). */
export const KEYS = {
  drafts: 'drafts',
  history: 'history',
  settings: 'settings',
  /** chrome.storage.session: the batch the Notes bar is tracking. */
  active: 'active',
  /** chrome.storage.session, per tab. */
  mode: (tabId: number) => `mode:${tabId}`,
  focus: (tabId: number) => `focus:${tabId}`,
} as const;

/** The page a draft belongs to: origin + path + query, plus the hash only for
 *  hash routers (`#/…`). Used by the SW, the panel and the content script. */
export function pageKey(href: string): string {
  try {
    const u = new URL(href);
    return u.origin + u.pathname + u.search + (u.hash.startsWith('#/') ? u.hash : '');
  } catch {
    return href;
  }
}

export function isSupportedUrl(href: string | undefined): boolean {
  if (!href) return false;
  try {
    const u = new URL(href);
    if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'file:') return false;
    return u.host !== 'chromewebstore.google.com' && !(u.host === 'chrome.google.com' && u.pathname.startsWith('/webstore'));
  } catch {
    return false;
  }
}
