import type { Annotation, BatchStatus, BridgeHealth, Rect, SourceHint } from './schema';

/** Extension-internal contracts (types only, so importing them pulls no zod
 *  into the side panel or content script). */

/** An annotation as stored in IndexedDB (`notes`; its screenshot in `shots`).
 *  `projectId` and `rev` are extension-only and never go on the wire. */
export type Draft = Omit<Annotation, 'screenshot'> & {
  hasShot: boolean;
  projectId: string;
  /** Bumped on every edit: an edit made against an older rev is refused ('conflict'). */
  rev?: number;
};

/** What the content script builds before the SW adds id/screenshot/project. */
export type DraftInput = Omit<Draft, 'id' | 'hasShot' | 'createdAt' | 'projectId' | 'rev'>;

/**
 * A KalNote project: a folder of notes. Each site gets one automatically per
 * day; the user can add as many more as they like. It can name its own
 * Claude Code session to send to.
 */
export type NoteProject = {
  id: string;
  /** Host of the pages it was made for ("file" for file:// pages). */
  site: string;
  name: string;
  /** Local YYYY-MM-DD it was created. */
  day: string;
  /** The site's automatic project for `day`. */
  auto: boolean;
  /** Own Claude Code session; null uses the Settings default. */
  targetCwd: string | null;
  /** Its Claude account; null/missing: any account in that folder. */
  targetAccount?: string | null;
  /** One session to stick with when several run in that folder (bridge sessionId).
   *  If it isn't running, folder + account applies again. */
  pinnedSession?: string | null;
  createdAt: string;
};

/** The active tab's site and which project its new notes go to. */
export type CurrentProject = {
  site: string;
  /** null until today's automatic project is created (on the first note). */
  projectId: string | null;
  /** Name today's automatic project will get. */
  suggestedName: string;
};

export type HistoryStatus = 'sending' | BatchStatus | 'failed';

export type HistoryEntry = {
  batchId: string;
  /** The bridge session it went to (0.4+): status is read from that session, wherever its port is now. */
  sessionId?: string;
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
  /** KalNote project the notes came from (the name outlives the project). */
  projectId?: string;
  projectName?: string;
  /** After Claude finished: the user's verdict per annotation id. */
  review?: Record<string, ReviewVerdict>;
  /** Annotation id → batchId of the follow-up sent for it. */
  followUps?: Record<string, string>;
  /** Annotation id → when its "after" crop was taken (shot key: afterShotKey). */
  afterShots?: Record<string, string>;
};

export type ReviewVerdict = 'ok' | 'again';

// ---------- Page tab: what the page logged and requested (in the tab's memory only) ----------

/** One console line as the page-world recorder keeps it. `seq` grows with every change. */
export type PageConsole = {
  id: number;
  seq: number;
  level: 'error' | 'warn' | 'info' | 'log' | 'debug';
  origin: 'console' | 'uncaught' | 'rejection';
  message: string;
  stack?: string;
  source?: string;
  /** Date.now() */
  at: number;
};

/** One fetch/XHR. Recorded when it starts and updated (new `seq`) when it ends. */
export type PageRequest = {
  id: number;
  seq: number;
  type: 'fetch' | 'xhr';
  method: string;
  url: string;
  status?: number;
  statusText?: string;
  durationMs?: number;
  /** Bytes of the response body (when known). */
  size?: number;
  requestHeaders?: Record<string, string>;
  requestBody?: string;
  responseHeaders?: Record<string, string>;
  responseBody?: string;
  truncated?: boolean;
  error?: string;
  pending?: boolean;
  at: number;
};

/** The recorder's answer to "what's new since `since`?". A new `pageId` means the page reloaded. */
export type PageLog = { pageId: string; capture: boolean; console: PageConsole[]; network: PageRequest[] };

/** An item picked in the Page tab to become a note. `reveal`: send its values unredacted. */
export type PageItem =
  | { kind: 'console'; entry: PageConsole; count: number; reveal?: boolean }
  | { kind: 'network'; entry: PageRequest; reveal?: boolean };

/** A note that is a place on the page (element/text/region), not a console line or request.
 *  Here, not in schema.ts, so content scripts don't pull zod in for it. */
export const isSpatial = (kind: string): boolean => kind === 'element' || kind === 'text' || kind === 'region';

/** Screenshot key for the "after" crop taken when reviewing a done batch. */
export const afterShotKey = (annId: string) => `after:${annId}`;

export type Bridge = Omit<BridgeHealth, 'ok' | 'name'>;

export type ThemePref = 'light' | 'dark' | 'system';

export type Settings = {
  token: string;
  /** Default Claude Code session: its project folder… */
  targetCwd: string | null;
  /** …and Claude account (two sessions can share a folder). null: any account. */
  targetAccount: string | null;
  /** One default session to stick with when several run in that folder. */
  pinnedSession?: string | null;
  screenshots: boolean;
  /** Attach the console errors and failed requests the page logged before each note. */
  logs: boolean;
  /** Live mode: every saved note is sent to Claude Code right away. */
  autoSend: boolean;
  /** Record every console line and request for the Page tab (errors are always kept). */
  pageLog: boolean;
  theme: ThemePref;
};

export const DEFAULT_SETTINGS: Settings = {
  token: '',
  targetCwd: null,
  targetAccount: null,
  screenshots: true,
  logs: true,
  autoSend: false,
  pageLog: true,
  theme: 'system',
};

export type PageInfo = { tabId: number | null; url: string; title: string; supported: boolean };

export type PanelState = {
  drafts: Draft[];
  history: HistoryEntry[];
  settings: Settings;
  page: PageInfo;
  mode: boolean;
  projects: NoteProject[];
  current: CurrentProject;
};

export type ErrorKind =
  | 'locked_page'
  | 'bridge_offline'
  | 'bad_token'
  | 'no_bridge_selected'
  | 'too_large'
  /** Several Claude sessions match where the notes should go: the user picks one. */
  | 'ambiguous_session'
  /** The note changed in another window since this one read it. */
  | 'conflict'
  /** Console/network notes need bridge 0.5: that session runs an older one. */
  | 'old_bridge'
  | 'generic';

export type PanelResponse<T> = { ok: true; data: T } | { ok: false; error: string; kind: ErrorKind };

/** Side panel → service worker. */
export type PanelRequest =
  // `windowId`: the panel's own window (its active tab is the one it shows and acts on).
  | { type: 'GET_STATE'; windowId?: number }
  | { type: 'SET_MODE'; on: boolean; windowId?: number }
  /** `rev`: the version the panel edited; an older one is refused ('conflict'). */
  | { type: 'UPDATE_DRAFT'; id: string; note: string; rev?: number }
  | { type: 'DELETE_DRAFTS'; ids: string[] }
  | { type: 'FOCUS_ANNOTATION'; id: string; windowId?: number } // a draft or a sent note
  // Sends: `windowId` is the window whose bar tracks it. `session` is the one the user
  // picked when several matched; `remember` pins it on the notes' project.
  | { type: 'SEND_BATCH'; ids: string[]; windowId?: number; session?: SessionChoice }
  | { type: 'RESEND'; batchId: string; windowId?: number; session?: SessionChoice } // new batchId, same notes
  | { type: 'RETRY'; batchId: string; windowId?: number; session?: SessionChoice } // same batchId (idempotent on the bridge)
  | { type: 'REFRESH_BATCHES' }
  | { type: 'DISCOVER_BRIDGES' }
  | { type: 'SAVE_SETTINGS'; settings: Partial<Settings> }
  | { type: 'TEST_CONNECTION' }
  | { type: 'DELETE_HISTORY'; batchIds: string[] }
  | { type: 'SET_ACTIVE'; batchId: string | null; windowId: number }
  // `tabId`: the tab whose new notes go into it (other tabs on the site keep theirs).
  | { type: 'CREATE_PROJECT'; site: string; name: string; auto?: boolean; tabId?: number | null }
  | { type: 'SELECT_PROJECT'; id: string; tabId?: number | null }
  | { type: 'RENAME_PROJECT'; id: string; name: string }
  | { type: 'DELETE_PROJECT'; id: string } // and its notes
  | { type: 'MOVE_DRAFTS'; ids: string[]; projectId: string }
  | { type: 'SET_PROJECT_TARGET'; id: string; targetCwd: string | null; targetAccount: string | null; pinnedSession?: string | null }
  /** Capture the "after" crop of a sent note (Review). */
  | { type: 'RECHECK'; batchId: string; annId: string; windowId?: number }
  | { type: 'SET_REVIEW'; batchId: string; annId: string; verdict: ReviewVerdict | null }
  /** "Still wrong": send the note again with what's wrong and the after crop. */
  | { type: 'FOLLOW_UP'; batchId: string; annId: string; note: string; windowId?: number }
  | PageRequestMsg;

/** Page tab. GET_PAGE_LOG: what the panel's tab logged since `since` (PageLogResult).
 *  ADD/SEND_PAGE_ITEMS: picked entries become console/network notes in the tab's project
 *  (redacted unless revealed); SEND also sends them right away. */
export type PageRequestMsg =
  | { type: 'GET_PAGE_LOG'; since: number; pageId: string | null; windowId?: number }
  | { type: 'ADD_PAGE_ITEMS'; items: PageItem[]; note: string; windowId?: number }
  | { type: 'SEND_PAGE_ITEMS'; items: PageItem[]; note: string; windowId?: number; session?: SessionChoice };

/** `log` null: no recorder in that page (open since before KalNote was installed). */
export type PageLogResult = { supported: boolean; log: PageLog | null };

/** The session a send goes to when several match, and whether the project keeps it. */
export type SessionChoice = { sessionId: string; remember: boolean };

export type RecheckResult = { status: 'captured' | 'not_found' | 'other_page' | 'locked_page' };

export type DiscoverResult = { bridges: Bridge[]; unauthorized: boolean };

/** Content script → service worker. */
export type ContentRequest =
  | { type: 'CS_READY' }
  /** `force`: capture even with screenshots off (Review's after crop). */
  | { type: 'CAPTURE'; rect: Rect; viewport: { w: number; h: number }; force?: boolean }
  | { type: 'SOURCE_HINT' }
  | { type: 'ANNOTATION_CREATED'; draft: DraftInput; shotId: string | null }
  /** The notes this page (frame) shows pins for, and what the composer completes from. */
  | { type: 'GET_PAGE_NOTES'; href: string }
  | { type: 'MODE_OFF' };

/** Reply to GET_PAGE_NOTES: notes on the same origin + path (the page narrows them further). */
export type PageNotes = { drafts: Draft[]; sent: Draft[]; suggestions: string[] };

export type CsReadyResponse = { mode: boolean; focusId: string | null };
/** The crop is parked in IndexedDB under a temp key until the note is saved. */
export type CaptureResponse = { shotId: string | null };
export type SourceHintResponse = { source: SourceHint | null };
/** Reply to FOCUS: false means the note's target isn't on this page. */
export type FocusResponse = { found: boolean };
/** Reply to LOCATE: a temp crop of the note's target now, or why not. */
export type LocateResponse = { shotId: string | null; found: boolean };

/** Service worker → content script. */
export type ToContent =
  | { type: 'PING' }
  /** Notes or sent batches on this page changed: ask GET_PAGE_NOTES again. */
  | { type: 'NOTES_CHANGED' }
  | { type: 'SET_MODE'; on: boolean }
  | { type: 'FOCUS'; id: string }
  /** Find a note's target (draft or sent), scroll to it and crop it. */
  | { type: 'LOCATE'; id: string }
  /** Page tab: what the page logged/requested since `since` (PageLog). */
  | { type: 'PAGE_LOG'; since: number; pageId: string | null };

/** Storage keys (chrome.storage.local unless noted). Notes, sent batches and
 *  projects are in IndexedDB since 0.4 (apps/extension/src/lib/db.ts). */
export const KEYS = {
  settings: 'settings',
  /** site → { id, day }: the project a site's new notes go to that day, for tabs that haven't picked one. */
  currentProject: 'currentProject',
  /** chrome.storage.session, per window: the batch that window's bar is tracking. */
  active: (windowId: number) => `active:${windowId}`,
  /** chrome.storage.session, per tab: the project this tab's new notes go into. */
  tabProject: (tabId: number) => `tabProject:${tabId}`,
  /** chrome.storage.session, per tab. */
  mode: (tabId: number) => `mode:${tabId}`,
  focus: (tabId: number) => `focus:${tabId}`,
  /** chrome.storage.session, per tab: frameId → page key of each iframe running the content script. */
  frames: (tabId: number) => `frames:${tabId}`,
} as const;

/** 0.3's chrome.storage.local arrays: read once by the migration, kept until a later version. */
export const LEGACY_KEYS = { drafts: 'drafts', history: 'history', projects: 'projects' } as const;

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

/** The site a page belongs to, for grouping notes into projects. */
export function siteOf(href: string): string {
  try {
    const u = new URL(href);
    return u.protocol === 'file:' ? 'file' : u.host;
  } catch {
    return '';
  }
}

/** Local calendar day as YYYY-MM-DD: a new day starts a new automatic project. */
export function localDay(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** "example.com · 30 Oct 2026" */
export function autoProjectName(site: string, day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(y!, m! - 1, d!).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  return `${site || 'Untitled site'} · ${date}`;
}

/** site → the project its new notes go to, and the day that choice was made. */
export type CurrentMap = Record<string, { id: string; day: string }>;

/**
 * Which project a site's new notes go into today: the one picked for it today,
 * else today's automatic project, else null (created on the first note). Used
 * by the SW to file notes and by the content script to suggest from them.
 */
export function pickCurrent(site: string, projects: NoteProject[], map: CurrentMap, day = localDay()): NoteProject | null {
  const sel = map[site];
  const picked = sel?.day === day ? projects.find((p) => p.id === sel.id) : undefined;
  return picked ?? projects.find((p) => p.auto && p.site === site && p.day === day) ?? null;
}

/**
 * Excel-style completion: the rest of the most recent earlier note that starts
 * with what's typed (ignoring case), or null. `candidates` is newest first.
 */
export function completion(typed: string, candidates: string[]): string | null {
  if (typed.replace(/\s/g, '').length < 2) return null;
  const t = typed.toLowerCase();
  const hit = candidates.find((c) => c.length > typed.length && c.toLowerCase().startsWith(t));
  return hit ? hit.slice(typed.length) : null;
}

/** Folder name of a session's project dir. */
export const folderName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;

/** "kalnote · personal": how a chosen session is named in messages. */
export const sessionLabel = (cwd: string, account?: string | null) => `${folderName(cwd)}${account ? ` · ${account}` : ''}`;
