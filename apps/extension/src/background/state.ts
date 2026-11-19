import {
  DEFAULT_SETTINGS,
  KEYS,
  type CurrentMap,
  type Draft,
  type HistoryEntry,
  type NoteProject,
  type Settings,
} from '@kalnote/shared/messages';

/** The service worker is the only writer of chrome.storage. Every
 *  read-modify-write goes through `mutate` so concurrent messages can't
 *  clobber each other. */

let chain: Promise<unknown> = Promise.resolve();
export function mutate<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn);
  chain = run.catch(() => {});
  return run;
}

async function get<T>(key: string, fallback: T): Promise<T> {
  const r = await chrome.storage.local.get(key);
  return (r[key] as T | undefined) ?? fallback;
}

export const getDrafts = () => get<Draft[]>(KEYS.drafts, []);
export const getHistory = () => get<HistoryEntry[]>(KEYS.history, []);
export const getSettings = async (): Promise<Settings> => ({ ...DEFAULT_SETTINGS, ...(await get<Partial<Settings>>(KEYS.settings, {})) });

export const setDrafts = (drafts: Draft[]) => chrome.storage.local.set({ [KEYS.drafts]: drafts });
export const setHistory = (history: HistoryEntry[]) =>
  chrome.storage.local.set({ [KEYS.history]: history.slice(0, 100) });
export const setSettings = (settings: Settings) => chrome.storage.local.set({ [KEYS.settings]: settings });

export const getProjects = () => get<NoteProject[]>(KEYS.projects, []);
export const setProjects = (projects: NoteProject[]) => chrome.storage.local.set({ [KEYS.projects]: projects });
export const getCurrentMap = () => get<CurrentMap>(KEYS.currentProject, {});
export const setCurrentMap = (map: CurrentMap) => chrome.storage.local.set({ [KEYS.currentProject]: map });

/** Insert or replace one history entry (newest first). */
export function upsertHistory(entry: HistoryEntry) {
  return mutate(async () => {
    const list = await getHistory();
    const i = list.findIndex((h) => h.batchId === entry.batchId);
    if (i >= 0) list[i] = entry;
    else list.unshift(entry);
    await setHistory(list);
  });
}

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

export class PanelError extends Error {
  constructor(
    message: string,
    readonly kind: import('@kalnote/shared/messages').ErrorKind = 'generic',
  ) {
    super(message);
  }
}
