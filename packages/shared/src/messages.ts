import type { Annotation, BatchStatus, BridgeHealth, Rect, SourceHint } from './schema';

/** Extension-internal contracts (types only, so importing them pulls no zod
 *  into the side panel or content script). */

/** An annotation as stored in chrome.storage: screenshot lives in IndexedDB.
 *  `projectId` is extension-only and never goes on the wire. */
export type Draft = Omit<Annotation, 'screenshot'> & { hasShot: boolean; projectId: string };

/** What the content script builds before the SW adds id/screenshot/project. */
export type DraftInput = Omit<Draft, 'id' | 'hasShot' | 'createdAt' | 'projectId'>;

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
  screenshots: boolean;
  /** Attach the console errors and failed requests the page logged before each note. */
  logs: boolean;
  /** Live mode: every saved note is sent to Claude Code right away. */
  autoSend: boolean;
  theme: ThemePref;
};

export const DEFAULT_SETTINGS: Settings = {
  token: '',
  targetCwd: null,
  targetAccount: null,
  screenshots: true,
  logs: true,
  autoSend: false,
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
  | 'generic';

export type PanelResponse<T> = { ok: true; data: T } | { ok: false; error: string; kind: ErrorKind };

/** Side panel → service worker. */
export type PanelRequest =
  | { type: 'GET_STATE' }
  | { type: 'SET_MODE'; on: boolean }
  | { type: 'UPDATE_DRAFT'; id: string; note: string }
  | { type: 'DELETE_DRAFTS'; ids: string[] }
  | { type: 'FOCUS_ANNOTATION'; id: string } // a draft or a sent note
  | { type: 'SEND_BATCH'; ids: string[] }
  | { type: 'RESEND'; batchId: string } // new batchId, same notes
  | { type: 'RETRY'; batchId: string } // same batchId (idempotent on the bridge)
  | { type: 'REFRESH_BATCHES' }
  | { type: 'DISCOVER_BRIDGES' }
  | { type: 'SAVE_SETTINGS'; settings: Partial<Settings> }
  | { type: 'TEST_CONNECTION' }
  | { type: 'DELETE_HISTORY'; batchIds: string[] }
  | { type: 'SET_ACTIVE'; batchId: string | null }
  | { type: 'CREATE_PROJECT'; site: string; name: string; auto?: boolean } // becomes the site's current project
  | { type: 'SELECT_PROJECT'; id: string }
  | { type: 'RENAME_PROJECT'; id: string; name: string }
  | { type: 'DELETE_PROJECT'; id: string } // and its notes
  | { type: 'MOVE_DRAFTS'; ids: string[]; projectId: string }
  | { type: 'SET_PROJECT_TARGET'; id: string; targetCwd: string | null; targetAccount: string | null }
  /** Capture the "after" crop of a sent note (Review). */
  | { type: 'RECHECK'; batchId: string; annId: string }
  | { type: 'SET_REVIEW'; batchId: string; annId: string; verdict: ReviewVerdict | null }
  /** "Still wrong": send the note again with what's wrong and the after crop. */
  | { type: 'FOLLOW_UP'; batchId: string; annId: string; note: string };

export type RecheckResult = { status: 'captured' | 'not_found' | 'other_page' | 'locked_page' };

export type DiscoverResult = { bridges: Bridge[]; unauthorized: boolean };

/** Content script → service worker. */
export type ContentRequest =
  | { type: 'CS_READY' }
  /** `force`: capture even with screenshots off (Review's after crop). */
  | { type: 'CAPTURE'; rect: Rect; viewport: { w: number; h: number }; force?: boolean }
  | { type: 'SOURCE_HINT' }
  | { type: 'ANNOTATION_CREATED'; draft: DraftInput; shotId: string | null }
  | { type: 'MODE_OFF' };

export type CsReadyResponse = { mode: boolean; focusId: string | null };
/** The crop is parked in IndexedDB under a temp key until the note is saved. */
export type CaptureResponse = { shotId: string | null };
export type SourceHintResponse = { source: SourceHint | null };
/** Reply to FOCUS: false means the note's target isn't on this page. */
export type FocusResponse = { found: boolean };
/** Reply to LOCATE: a temp crop of the note's target now, or why not. */
export type LocateResponse = { shotId: string | null; found: boolean };

/** Service worker → content script. Drafts reach the page via storage.onChanged. */
export type ToContent =
  | { type: 'PING' }
  | { type: 'SET_MODE'; on: boolean }
  | { type: 'FOCUS'; id: string }
  /** Find a note's target (draft or sent), scroll to it and crop it. */
  | { type: 'LOCATE'; id: string };

/** Storage keys (chrome.storage.local unless noted). */
export const KEYS = {
  drafts: 'drafts',
  history: 'history',
  settings: 'settings',
  projects: 'projects',
  /** site → { id, day }: the project the site's new notes go to that day. */
  currentProject: 'currentProject',
  /** chrome.storage.session: the batch the Notes bar is tracking. */
  active: 'active',
  /** chrome.storage.session, per tab. */
  mode: (tabId: number) => `mode:${tabId}`,
  focus: (tabId: number) => `focus:${tabId}`,
  /** chrome.storage.session, per tab: frameId → page key of each iframe running the content script. */
  frames: (tabId: number) => `frames:${tabId}`,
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

/**
 * Whether a running bridge is the session the user chose. The folder must
 * match; the account too when one was chosen (bridges before 0.2.1 don't
 * report one and count as "default").
 */
export function isChosenSession(b: Bridge, cwd: string | null, account: string | null | undefined): boolean {
  return !!cwd && b.cwd === cwd && (!account || (b.account ?? 'default') === account);
}
