import {
  DEFAULT_SETTINGS,
  KEYS,
  type CurrentMap,
  type Draft,
  type HistoryEntry,
  type NoteProject,
  type Settings,
  type ToContent,
} from '@kalnote/shared/messages';
import { done, getAll, tx } from '@/lib/db';
import { migrate } from './migrate';

/**
 * The service worker is the only writer. Notes, sent batches and projects
 * live in IndexedDB, one record each (lib/db.ts); settings and the small
 * per-site project map stay in chrome.storage.local, where content scripts
 * can read them. Every read-modify-write still goes through `mutate` so
 * concurrent messages can't interleave.
 *
 * After a write, panels hear about it on BroadcastChannel('kalnote') and only
 * the tabs showing an affected page get NOTES_CHANGED; nothing else wakes.
 */

let chain: Promise<unknown> = Promise.resolve();
export function mutate<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn);
  chain = run.catch(() => {});
  return run;
}

/** Old chrome.storage arrays copied into IndexedDB first (once). A failure is
 *  logged and retried on the next wake; the old keys are never deleted here. */
const ready: Promise<void> = migrate().catch((err) => console.warn('[kalnote] migration to IndexedDB failed; will retry', err));

export const HISTORY_LIMIT = 100;

const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('kalnote') : null;

/** origin + path: a tab "shows" a note's page even when its query/hash moved on. */
const pathKey = (url: string) => {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return url;
  }
};

export type ChangeKind = 'notes' | 'batches' | 'projects';

/** Tells panels (all kinds) and the tabs on these pages (notes and batches) that something changed. */
function changed(kind: ChangeKind, pageUrls: Iterable<string> = []) {
  channel?.postMessage({ kind });
  const pages = new Set([...pageUrls].map(pathKey));
  if (!pages.size) return;
  void chrome.tabs.query({}).then((tabs) => {
    for (const t of tabs) {
      if (t.id !== undefined && t.url && pages.has(pathKey(t.url))) {
        chrome.tabs.sendMessage(t.id, { type: 'NOTES_CHANGED' } satisfies ToContent).catch(() => {});
      }
    }
  });
}

const byCreated = (a: Draft, b: Draft) => a.createdAt.localeCompare(b.createdAt);
const bySubmittedDesc = (a: HistoryEntry, b: HistoryEntry) => b.submittedAt.localeCompare(a.submittedAt);

// ---------- notes (unsent drafts) ----------

export async function getDrafts(): Promise<Draft[]> {
  await ready;
  return (await getAll<Draft>('notes')).sort(byCreated);
}

export async function putDrafts(drafts: Draft[]) {
  if (!drafts.length) return;
  await ready;
  await tx('notes', 'readwrite', (t) => {
    const s = t.objectStore('notes');
    for (const d of drafts) s.put(d);
  });
  changed('notes', drafts.map((d) => d.pageUrl));
}

/** Removes notes; resolves with the ones that existed. */
export async function deleteDrafts(ids: Iterable<string>): Promise<Draft[]> {
  await ready;
  const removed = await tx('notes', 'readwrite', async (t) => {
    const s = t.objectStore('notes');
    const out: Draft[] = [];
    for (const id of ids) {
      const d = (await done(s.get(id))) as Draft | undefined;
      if (!d) continue;
      out.push(d);
      s.delete(id);
    }
    return out;
  });
  if (removed.length) changed('notes', removed.map((d) => d.pageUrl));
  return removed;
}

// ---------- sent batches (History) ----------

export async function getHistory(): Promise<HistoryEntry[]> {
  await ready;
  return (await getAll<HistoryEntry>('batches')).sort(bySubmittedDesc);
}

export async function getBatch(batchId: string): Promise<HistoryEntry | null> {
  await ready;
  return ((await tx('batches', 'readonly', (t) => done(t.objectStore('batches').get(batchId)))) as HistoryEntry | undefined) ?? null;
}

/**
 * Inserts or replaces batches, keeping the newest HISTORY_LIMIT. Resolves
 * with the annotation ids of batches pruned for space (their shots may go).
 */
export async function putHistory(...entries: HistoryEntry[]): Promise<string[]> {
  await ready;
  const pruned = await tx('batches', 'readwrite', async (t) => {
    const s = t.objectStore('batches');
    for (const e of entries) s.put(e);
    const all = ((await done(s.getAll())) as HistoryEntry[]).sort(bySubmittedDesc);
    const old = all.slice(HISTORY_LIMIT);
    for (const h of old) s.delete(h.batchId);
    return old.flatMap((h) => h.annotations.map((a) => a.id));
  });
  changed('batches', entries.flatMap((e) => e.annotations.map((a) => a.pageUrl)));
  return pruned;
}

/** Removes batches; resolves with their annotation ids. */
export async function deleteHistory(batchIds: Iterable<string>): Promise<string[]> {
  await ready;
  const gone = await tx('batches', 'readwrite', async (t) => {
    const s = t.objectStore('batches');
    const out: HistoryEntry[] = [];
    for (const id of batchIds) {
      const h = (await done(s.get(id))) as HistoryEntry | undefined;
      if (!h) continue;
      out.push(h);
      s.delete(id);
    }
    return out;
  });
  if (gone.length) changed('batches', gone.flatMap((h) => h.annotations.map((a) => a.pageUrl)));
  return gone.flatMap((h) => h.annotations.map((a) => a.id));
}

// ---------- projects ----------

export async function getProjects(): Promise<NoteProject[]> {
  await ready;
  return (await getAll<NoteProject>('projects')).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function putProjects(projects: NoteProject[]) {
  if (!projects.length) return;
  await ready;
  await tx('projects', 'readwrite', (t) => {
    const s = t.objectStore('projects');
    for (const p of projects) s.put(p);
  });
  changed('projects');
}

export async function deleteProject(id: string) {
  await ready;
  await tx('projects', 'readwrite', (t) => void t.objectStore('projects').delete(id));
  changed('projects');
}

// ---------- small things in chrome.storage ----------

async function get<T>(key: string, fallback: T): Promise<T> {
  const r = await chrome.storage.local.get(key);
  return (r[key] as T | undefined) ?? fallback;
}

export const getSettings = async (): Promise<Settings> => ({ ...DEFAULT_SETTINGS, ...(await get<Partial<Settings>>(KEYS.settings, {})) });
export const setSettings = (settings: Settings) => chrome.storage.local.set({ [KEYS.settings]: settings });
export const getCurrentMap = () => get<CurrentMap>(KEYS.currentProject, {});
export const setCurrentMap = (map: CurrentMap) => chrome.storage.local.set({ [KEYS.currentProject]: map });

export async function getMode(tabId: number): Promise<boolean> {
  const k = KEYS.mode(tabId);
  return !!(await chrome.storage.session.get(k))[k];
}

export function setMode(tabId: number, on: boolean) {
  const k = KEYS.mode(tabId);
  return on ? chrome.storage.session.set({ [k]: true }) : chrome.storage.session.remove(k);
}

/** The tab's pending focus, taken only if `accept` says this caller (frame) owns it. */
export async function takeFocus(tabId: number, accept: (id: string) => Promise<boolean> = async () => true): Promise<string | null> {
  const k = KEYS.focus(tabId);
  const id = (await chrome.storage.session.get(k))[k] as string | undefined;
  if (!id || !(await accept(id))) return null;
  await chrome.storage.session.remove(k);
  return id;
}

/** The batch a window's bar is tracking (each window has its own panel). */
export function setActive(windowId: number | undefined, batchId: string | null) {
  if (windowId === undefined) return Promise.resolve();
  const k = KEYS.active(windowId);
  return batchId ? chrome.storage.session.set({ [k]: batchId }) : chrome.storage.session.remove(k);
}

export class PanelError extends Error {
  constructor(
    message: string,
    readonly kind: import('@kalnote/shared/messages').ErrorKind = 'generic',
  ) {
    super(message);
  }
}
