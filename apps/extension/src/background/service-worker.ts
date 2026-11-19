import type { Annotation, Batch, SourceHint } from '@kalnote/shared/schema';
import {
  afterShotKey,
  isSupportedUrl,
  KEYS,
  localDay,
  pageKey,
  siteOf,
  type ContentRequest,
  type CsReadyResponse,
  type Draft,
  type FocusResponse,
  type HistoryEntry,
  type LocateResponse,
  type RecheckResult,
  type NoteProject,
  type PanelRequest,
  type PanelResponse,
  type PanelState,
  type ToContent,
} from '@kalnote/shared/messages';
import { blobToDataUrl, deleteShots, getShot, putShot, renameShot, sweepTmpShots } from '@/lib/shots';
import { bridgeCaps, discover, fetchState, postBatch, resolveTarget, V3_FIELDS } from './bridge';
import { captureCrop } from './capture';
import { fileFromStack } from './source';
import { currentFor, ensureCurrent, makeCurrent, makeProject, migrateDrafts } from './projects';
import {
  getCurrentMap,
  getDrafts,
  getHistory,
  getMode,
  getProjects,
  getSettings,
  mutate,
  PanelError,
  setCurrentMap,
  setDrafts,
  setHistory,
  setProjects,
  setMode,
  setSettings,
  takeFocus,
  upsertHistory,
} from './state';

// MV3 re-runs this file every time the worker wakes, so setup lives at module scope.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

const MAX_SHOT_CHARS = 1_380_000; // the bridge caps each data URL at 1.4M chars
const ACTIVE_STATES = new Set(['accepted', 'injected', 'received']);

async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

/** Sends to the page (every frame, or one), injecting content.js first if the
 *  tab predates the extension (or the extension was reloaded since). */
async function toContent<T = unknown>(tabId: number, msg: ToContent, frameId?: number): Promise<T | undefined> {
  const opts = frameId === undefined ? {} : { frameId };
  try {
    return (await chrome.tabs.sendMessage(tabId, msg, opts)) as T;
  } catch {
    const target = frameId === undefined ? { tabId, allFrames: true } : { tabId, frameIds: [frameId] };
    await chrome.scripting.executeScript({ target, files: ['content.js'] });
    return (await chrome.tabs.sendMessage(tabId, msg, opts).catch(() => undefined)) as T | undefined;
  }
}

/**
 * content.js is declared for the top frame only (a copy in every ad iframe of
 * every site would be wasted work). Iframes get it on demand: when annotate
 * mode turns on, or when a note made inside one is focused or re-checked.
 * Frames whose copy is missing or orphaned (extension reloaded) get a fresh one.
 */
async function ensureFrames(tabId: number) {
  const probe = await chrome.scripting
    .executeScript({ target: { tabId, allFrames: true }, func: () => (globalThis as { __kalnoteAlive?: () => boolean }).__kalnoteAlive?.() === true })
    .catch(() => []);
  const missing = probe.filter((r) => r.frameId !== 0 && r.result !== true).map((r) => r.frameId);
  if (missing.length) await chrome.scripting.executeScript({ target: { tabId, frameIds: missing }, files: ['content.js'] }).catch(() => {});
}

type FrameMap = Record<string, string>;
const getFrames = async (tabId: number) => ((await chrome.storage.session.get(KEYS.frames(tabId)))[KEYS.frames(tabId)] as FrameMap | undefined) ?? {};

/** Remembers which iframe (frameId) shows which page, so a note made inside one can be found again. */
async function rememberFrame(tabId: number, frameId: number, url: string | undefined) {
  if (!frameId || !url) return;
  const frames = await getFrames(tabId);
  if (frames[frameId] === pageKey(url)) return;
  await chrome.storage.session.set({ [KEYS.frames(tabId)]: { ...frames, [frameId]: pageKey(url) } });
}

/** The frame a note lives in: the top frame, or the iframe showing its frameUrl. */
async function frameFor(tabId: number, note: Pick<Draft, 'frameUrl'>): Promise<number> {
  if (!note.frameUrl) return 0;
  await ensureFrames(tabId);
  const hit = Object.entries(await getFrames(tabId)).find(([, url]) => url === note.frameUrl);
  return hit ? Number(hit[0]) : 0;
}

async function toggleMode(tab: chrome.tabs.Tab | undefined, on?: boolean): Promise<boolean> {
  if (!tab?.id || !isSupportedUrl(tab.url)) throw new PanelError('Chrome doesn’t allow annotating this page.', 'locked_page');
  const next = on ?? !(await getMode(tab.id));
  await setMode(tab.id, next);
  if (next) await ensureFrames(tab.id); // new copies read mode=on from CS_READY
  await toContent(tab.id, { type: 'SET_MODE', on: next });
  return next;
}

/** Shots (and Review's after crops) stay in IndexedDB while a draft or a history entry still needs them. */
async function dropUnusedShots(ids: string[]) {
  const [drafts, history] = await Promise.all([getDrafts(), getHistory()]);
  const used = new Set([...drafts.map((d) => d.id), ...history.flatMap((h) => h.annotations.map((a) => a.id))]);
  const gone = ids.filter((id) => !used.has(id));
  await deleteShots([...gone, ...gone.map(afterShotKey)]);
}

const newAnnId = () => `ann_${crypto.randomUUID().slice(0, 13).replace('-', '')}`;

/** A note by id: an unsent draft, else the newest sent copy in History. */
async function findNote(id: string): Promise<Draft | null> {
  const d = (await getDrafts()).find((x) => x.id === id);
  if (d) return d;
  for (const h of await getHistory()) {
    const a = h.annotations.find((x) => x.id === id);
    if (a) return a;
  }
  return null;
}

async function sentNote(batchId: string, annId: string): Promise<{ entry: HistoryEntry; note: Draft }> {
  const entry = (await getHistory()).find((h) => h.batchId === batchId);
  const note = entry?.annotations.find((a) => a.id === annId);
  if (!entry || !note) throw new PanelError('That note is no longer in History.');
  return { entry, note };
}

/** Read-modify-write of one history entry. */
function patchHistory(batchId: string, fn: (h: HistoryEntry) => void) {
  return mutate(async () => {
    const list = await getHistory();
    const h = list.find((x) => x.batchId === batchId);
    if (!h) return;
    fn(h);
    await setHistory(list);
  });
}

async function toWire(drafts: Draft[], withShots: boolean, v3: boolean): Promise<Annotation[]> {
  return Promise.all(
    drafts.map(async ({ hasShot, projectId: _p, ...full }) => {
      const a: Annotation = { ...full };
      if (!v3) for (const k of V3_FIELDS) delete a[k];
      if (!withShots || !hasShot) return a;
      const blob = await getShot(a.id);
      const screenshot = blob ? await blobToDataUrl(blob) : undefined;
      return screenshot && screenshot.length <= MAX_SHOT_CHARS ? { ...a, screenshot } : a;
    }),
  );
}

/** Posts a history entry's notes. Resolves to the updated entry; failures are
 *  recorded on the entry (status `failed` + error kind), never thrown. */
async function deliver(entry: HistoryEntry): Promise<HistoryEntry> {
  const settings = await getSettings();
  let next: HistoryEntry = { ...entry, status: 'sending', error: undefined, errorKind: undefined, updatedAt: new Date().toISOString() };
  await upsertHistory(next);
  await chrome.storage.session.set({ [KEYS.active]: entry.batchId });

  try {
    // A project with its own session sends there; others use the Settings default.
    const project = (await getProjects()).find((p) => p.id === entry.projectId);
    const projectName = project?.name ?? entry.projectName;
    const target = await resolveTarget(settings, project?.targetCwd ? { cwd: project.targetCwd, account: project.targetAccount } : undefined);
    next = { ...next, cwd: target.cwd, project: target.project, port: target.port, projectName };
    const caps = bridgeCaps(target);
    const batch: Batch = {
      schemaVersion: 1,
      batchId: entry.batchId,
      annotations: await toWire(entry.annotations, settings.screenshots, caps.v3),
      submittedAt: entry.submittedAt,
      ...(projectName && caps.project ? { project: projectName.slice(0, 200) } : {}),
    };
    const state = await postBatch(target.port, settings.token, batch);
    next = { ...next, status: state.status, summary: state.summary, updatedAt: new Date().toISOString() };

    // Accepted: the notes leave Drafts. Their shots stay for History/resend.
    const sent = new Set(entry.annotations.map((a) => a.id));
    await mutate(async () => setDrafts((await getDrafts()).filter((d) => !sent.has(d.id))));
  } catch (err) {
    const e = err instanceof PanelError ? err : new PanelError(String((err as Error)?.message ?? err));
    next = { ...next, status: 'failed', error: e.message, errorKind: e.kind, updatedAt: new Date().toISOString() };
  }
  await upsertHistory(next);
  return next;
}

function newEntry(annotations: Draft[], project?: Pick<NoteProject, 'id' | 'name'>): HistoryEntry {
  const now = new Date().toISOString();
  return {
    batchId: `kn_${crypto.randomUUID().replaceAll('-', '')}`,
    cwd: '',
    project: '',
    port: 0,
    annotations,
    submittedAt: now,
    status: 'sending',
    updatedAt: now,
    ...(project ? { projectId: project.id, projectName: project.name } : {}),
  };
}

async function projectOf(id: string): Promise<NoteProject> {
  const p = (await getProjects()).find((x) => x.id === id);
  if (!p) throw new PanelError('That project no longer exists.');
  return p;
}

async function handlePanel(msg: PanelRequest): Promise<unknown> {
  switch (msg.type) {
    case 'GET_STATE': {
      const tab = await activeTab();
      const site = isSupportedUrl(tab?.url) ? siteOf(tab!.url!) : '';
      const [drafts, history, settings, mode, projects, current] = await Promise.all([
        getDrafts(),
        getHistory(),
        getSettings(),
        tab?.id ? getMode(tab.id) : false,
        getProjects(),
        currentFor(site),
      ]);
      const state: PanelState = {
        drafts,
        history,
        settings,
        mode,
        projects,
        current,
        page: {
          tabId: tab?.id ?? null,
          url: tab?.url ? pageKey(tab.url) : '',
          title: tab?.title ?? '',
          supported: isSupportedUrl(tab?.url),
        },
      };
      return state;
    }

    case 'SET_MODE':
      return toggleMode(await activeTab(), msg.on);

    case 'UPDATE_DRAFT':
      return mutate(async () =>
        setDrafts((await getDrafts()).map((d) => (d.id === msg.id ? { ...d, note: msg.note.slice(0, 4000) } : d))),
      );

    case 'DELETE_DRAFTS': {
      const ids = new Set(msg.ids);
      await mutate(async () => setDrafts((await getDrafts()).filter((d) => !ids.has(d.id))));
      await dropUnusedShots(msg.ids);
      return null;
    }

    case 'FOCUS_ANNOTATION': {
      const draft = await findNote(msg.id);
      const tab = await activeTab();
      if (!draft || !tab?.id) return null;
      // Ask the page first rather than comparing URLs here: sites rewrite their
      // query/hash after load, and navigating to the page the tab is already
      // on reloads it.
      const res = await toContent<FocusResponse>(tab.id, { type: 'FOCUS', id: draft.id }, await frameFor(tab.id, draft)).catch(() => undefined);
      if (res?.found) return null;
      const onPage = !!tab.url && pageKey(tab.url) === draft.pageUrl;
      if (onPage && (!res || draft.frameUrl)) return null; // page (or its iframe) unreachable; never reload it
      // Navigate first; the content script asks for the pending focus on load.
      await chrome.storage.session.set({ [KEYS.focus(tab.id)]: draft.id });
      await chrome.tabs.update(tab.id, { url: draft.pageUrl });
      return null;
    }

    case 'SEND_BATCH': {
      const ids = new Set(msg.ids);
      const picked = (await getDrafts()).filter((d) => ids.has(d.id));
      if (picked.length === 0) throw new PanelError('Nothing selected.');
      if (picked.length > 100) throw new PanelError('Send at most 100 notes at a time.', 'too_large');
      const project = (await getProjects()).find((p) => p.id === picked[0]!.projectId);
      return deliver(newEntry(picked, project));
    }

    case 'RESEND': {
      const old = (await getHistory()).find((h) => h.batchId === msg.batchId);
      if (!old) throw new PanelError('That batch is no longer in History.');
      const project = old.projectId ? { id: old.projectId, name: old.projectName ?? '' } : undefined;
      return deliver(newEntry(old.annotations, project));
    }

    case 'RETRY': {
      const old = (await getHistory()).find((h) => h.batchId === msg.batchId);
      if (!old) throw new PanelError('That batch is no longer in History.');
      return deliver(old);
    }

    case 'REFRESH_BATCHES': {
      const { token } = await getSettings();
      const pending = (await getHistory()).filter((h) => ACTIVE_STATES.has(h.status));
      const updates = await Promise.all(pending.map((h) => fetchState(h.cwd, h.port, token, h.batchId)));
      await mutate(async () => {
        const list = await getHistory();
        let changed = false;
        for (const s of updates) {
          const h = s && list.find((x) => x.batchId === s.batchId);
          if (h && s && (h.status !== s.status || h.summary !== s.summary)) {
            h.status = s.status;
            h.summary = s.summary;
            h.updatedAt = s.updatedAt;
            changed = true;
          }
        }
        if (changed) await setHistory(list);
      });
      return null;
    }

    case 'DISCOVER_BRIDGES':
      return discover((await getSettings()).token);

    case 'SAVE_SETTINGS':
      return mutate(async () => {
        const next = { ...(await getSettings()), ...msg.settings };
        await setSettings(next);
        return next;
      });

    case 'TEST_CONNECTION': {
      const settings = await getSettings();
      try {
        const b = await resolveTarget(settings);
        return { ok: true, message: `Connected to ${b.project} (${b.cwd}) on port ${b.port}.` };
      } catch (err) {
        return { ok: false, message: (err as Error).message };
      }
    }

    case 'CREATE_PROJECT':
      return mutate(async () => {
        const projects = await getProjects();
        // `auto`: today's automatic project for the site, if it doesn't exist yet.
        const today = msg.auto ? projects.find((x) => x.auto && x.site === msg.site && x.day === localDay()) : undefined;
        const p = today ?? makeProject(msg.site, msg.name, !!msg.auto);
        if (!today) await setProjects([...projects, p]);
        await makeCurrent(p);
        return p;
      });

    case 'SELECT_PROJECT':
      return mutate(async () => {
        await makeCurrent(await projectOf(msg.id));
        return null;
      });

    case 'RENAME_PROJECT':
      return mutate(async () => {
        const name = msg.name.trim().slice(0, 200);
        if (!name) throw new PanelError('Give the project a name.');
        await setProjects((await getProjects()).map((p) => (p.id === msg.id ? { ...p, name } : p)));
        return null;
      });

    case 'SET_PROJECT_TARGET':
      return mutate(async () => {
        await setProjects(
          (await getProjects()).map((p) => (p.id === msg.id ? { ...p, targetCwd: msg.targetCwd, targetAccount: msg.targetAccount } : p)),
        );
        return null;
      });

    case 'MOVE_DRAFTS':
      return mutate(async () => {
        await projectOf(msg.projectId);
        const ids = new Set(msg.ids);
        await setDrafts((await getDrafts()).map((d) => (ids.has(d.id) ? { ...d, projectId: msg.projectId } : d)));
        return null;
      });

    case 'DELETE_PROJECT': {
      let removed: string[] = [];
      await mutate(async () => {
        const drafts = await getDrafts();
        removed = drafts.filter((d) => d.projectId === msg.id).map((d) => d.id);
        await setDrafts(drafts.filter((d) => d.projectId !== msg.id));
        await setProjects((await getProjects()).filter((p) => p.id !== msg.id));
        const map = await getCurrentMap();
        await setCurrentMap(Object.fromEntries(Object.entries(map).filter(([, v]) => v.id !== msg.id)));
      });
      await dropUnusedShots(removed);
      return null;
    }

    case 'DELETE_HISTORY': {
      const ids = new Set(msg.batchIds);
      let removed: string[] = [];
      await mutate(async () => {
        const list = await getHistory();
        removed = list.filter((h) => ids.has(h.batchId)).flatMap((h) => h.annotations.map((a) => a.id));
        await setHistory(list.filter((h) => !ids.has(h.batchId)));
      });
      await dropUnusedShots(removed);
      return null;
    }

    case 'SET_ACTIVE':
      return msg.batchId
        ? chrome.storage.session.set({ [KEYS.active]: msg.batchId })
        : chrome.storage.session.remove(KEYS.active);

    case 'RECHECK': {
      const { note } = await sentNote(msg.batchId, msg.annId);
      const tab = await activeTab();
      if (!tab?.id || !isSupportedUrl(tab.url)) return { status: 'locked_page' } satisfies RecheckResult;
      const res = await toContent<LocateResponse>(tab.id, { type: 'LOCATE', id: note.id }, await frameFor(tab.id, note)).catch(() => undefined);
      if (!res?.found) {
        const here = !!tab.url && pageKey(tab.url) === note.pageUrl;
        return { status: here ? 'not_found' : 'other_page' } satisfies RecheckResult;
      }
      if (!res.shotId || !(await renameShot(res.shotId, afterShotKey(note.id)))) return { status: 'not_found' } satisfies RecheckResult;
      const at = new Date().toISOString();
      await patchHistory(msg.batchId, (h) => (h.afterShots = { ...h.afterShots, [note.id]: at }));
      return { status: 'captured' } satisfies RecheckResult;
    }

    case 'SET_REVIEW':
      await patchHistory(msg.batchId, (h) => {
        const review = { ...h.review };
        if (msg.verdict) review[msg.annId] = msg.verdict;
        else delete review[msg.annId];
        h.review = review;
      });
      return null;

    case 'FOLLOW_UP': {
      const { entry, note: prev } = await sentNote(msg.batchId, msg.annId);
      const note = msg.note.trim().slice(0, 4000);
      if (!note) throw new PanelError('Say what is still wrong.');
      const id = newAnnId();
      // Claude sees how it looks now (the after crop), else how it looked before.
      const shot = (await getShot(afterShotKey(prev.id))) ?? (prev.hasShot ? await getShot(prev.id) : null);
      if (shot) await putShot(id, shot);
      // The old page errors are stale by now; the earlier request travels as followUp.
      const { logs: _logs, followUp: _followUp, ...rest } = prev;
      const draft: Draft = {
        ...rest,
        id,
        note,
        hasShot: !!shot,
        createdAt: new Date().toISOString(),
        followUp: {
          batchId: entry.batchId,
          previousNote: prev.note.slice(0, 4000),
          ...(entry.summary ? { summary: entry.summary.slice(0, 2000) } : {}),
        },
      };
      const project = entry.projectId ? { id: entry.projectId, name: entry.projectName ?? '' } : undefined;
      const sent = await deliver(newEntry([draft], project));
      await patchHistory(entry.batchId, (h) => {
        h.review = { ...h.review, [prev.id]: 'again' };
        h.followUps = { ...h.followUps, [prev.id]: sent.batchId };
      });
      return sent;
    }
  }
}

/** Runs in the page's own JS world to read framework component names, which
 *  the isolated content-script world can't see. Must be self-contained.
 *  `stack`: React 19's `_debugStack` for the element, when there's no
 *  `_debugSource` (resolved to file:line by source.ts). */
function readSourceHint(): { source: SourceHint | null; stack?: string } {
  const el = document.querySelector('[data-kalnote-pick]') as (Element & Record<string, any>) | null;
  if (!el) return { source: null };
  el.removeAttribute('data-kalnote-pick');
  const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

  const fiberKey = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
  if (fiberKey) {
    const names: string[] = [];
    let file: string | undefined;
    let stack: string | undefined;
    for (let f = el[fiberKey]; f && names.length < 5; f = f.return) {
      // The element's own fiber first: its stack points at the JSX that rendered it.
      if (!stack && f._debugStack) {
        const s = typeof f._debugStack === 'string' ? f._debugStack : f._debugStack.stack;
        if (typeof s === 'string') stack = clip(s, 4000);
      }
      const t = f.type;
      if (t && typeof t !== 'string') {
        const n = t.displayName || t.name || t.render?.displayName || t.render?.name;
        if (n && !names.includes(n) && !/^(Anonymous|_c\d*)$/.test(n)) names.push(clip(n, 120));
        if (!file && f._debugSource) file = `${f._debugSource.fileName}:${f._debugSource.lineNumber}`;
      }
    }
    if (names.length) {
      return { source: { framework: 'React', components: names, ...(file ? { file: clip(file, 500) } : {}) }, ...(!file && stack ? { stack } : {}) };
    }
  }

  let n: (Element & Record<string, any>) | null = el;
  while (n && !n.__vueParentComponent) n = n.parentElement as typeof n;
  if (n) {
    const names: string[] = [];
    let file: string | undefined;
    for (let c = n.__vueParentComponent; c && names.length < 5; c = c.parent) {
      const t = c.type ?? {};
      const nm = t.name || t.__name || (t.__file ? String(t.__file).split('/').pop()!.replace(/\.vue$/, '') : '');
      if (nm && !names.includes(nm)) names.push(clip(nm, 120));
      if (!file && t.__file) file = String(t.__file);
    }
    if (names.length) return { source: { framework: 'Vue', components: names, ...(file ? { file: clip(file, 500) } : {}) } };
  }

  n = el;
  while (n && !n.__svelte_meta) n = n.parentElement as typeof n;
  if (n?.__svelte_meta?.loc) {
    const loc = n.__svelte_meta.loc;
    return { source: { framework: 'Svelte', components: [], file: clip(`${loc.file}:${loc.line}`, 500) } };
  }
  return { source: null };
}

async function handleContent(msg: ContentRequest, tab: chrome.tabs.Tab, frameId = 0, frameUrl?: string): Promise<unknown> {
  const tabId = tab.id!;
  switch (msg.type) {
    case 'CS_READY': {
      await rememberFrame(tabId, frameId, frameUrl);
      // A pending focus (after navigating) goes to the frame its note lives in.
      const focusId = await takeFocus(tabId, async (id) => {
        const note = await findNote(id);
        if (!note?.frameUrl) return frameId === 0;
        if (frameId === 0) setTimeout(() => void ensureFrames(tabId), 800); // let the iframes load, then give them a copy
        return frameId !== 0 && !!frameUrl && pageKey(frameUrl) === note.frameUrl;
      });
      return { mode: await getMode(tabId), focusId } satisfies CsReadyResponse;
    }

    case 'CAPTURE': {
      if (!msg.force && !(await getSettings()).screenshots) return { shotId: null };
      try {
        const blob = await captureCrop(tab.windowId, msg.rect, msg.viewport);
        if (!blob) return { shotId: null };
        const shotId = `tmp:${crypto.randomUUID()}`;
        await putShot(shotId, blob);
        return { shotId };
      } catch (err) {
        console.warn('[kalnote] capture failed', err);
        return { shotId: null };
      }
    }

    case 'SOURCE_HINT': {
      try {
        const [res] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, world: 'MAIN', func: readSourceHint });
        const { source, stack } = (res?.result as ReturnType<typeof readSourceHint> | undefined) ?? { source: null };
        if (source && !source.file && stack) {
          const file = await fileFromStack(stack).catch(() => null);
          if (file) return { source: { ...source, file: file.slice(0, 500) } };
        }
        return { source };
      } catch {
        return { source: null };
      }
    }

    case 'ANNOTATION_CREATED': {
      const id = newAnnId();
      const hasShot = msg.shotId ? await renameShot(msg.shotId, id) : false;
      // A note made inside an iframe belongs to the tab's page; the frame is a locator.
      const inFrame = frameId !== 0 && !!tab.url && isSupportedUrl(tab.url);
      const where = inFrame ? { pageUrl: pageKey(tab.url!), pageTitle: (tab.title ?? '').slice(0, 300), frameUrl: msg.draft.pageUrl } : {};
      const saved = await mutate(async () => {
        const input = { ...msg.draft, ...where };
        // Filed into the site's current project; the first note of the day creates it.
        const project = await ensureCurrent(siteOf(input.pageUrl));
        const draft: Draft = {
          ...input,
          note: msg.draft.note.trim().slice(0, 4000),
          id,
          hasShot,
          projectId: project.id,
          createdAt: new Date().toISOString(),
        };
        await setDrafts([...(await getDrafts()), draft]);
        return { draft, project };
      });
      // Live mode: straight to Claude. A failed send leaves the note in Drafts
      // and shows on the bar like any other (deliver records it, never throws).
      if ((await getSettings()).autoSend) void deliver(newEntry([saved.draft], saved.project));
      return saved.draft;
    }

    case 'MODE_OFF':
      // Esc in any frame ends annotating in all of them.
      await setMode(tabId, false);
      void chrome.tabs.sendMessage(tabId, { type: 'SET_MODE', on: false } satisfies ToContent).catch(() => {});
      return null;
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const work = sender.tab
    ? handleContent(msg as ContentRequest, sender.tab, sender.frameId ?? 0, sender.url)
    : handlePanel(msg as PanelRequest);
  work
    .then((data) => sendResponse({ ok: true, data } satisfies PanelResponse<unknown>))
    .catch((err: unknown) => {
      const e = err instanceof PanelError ? err : new PanelError(String((err as Error)?.message ?? err));
      sendResponse({ ok: false, error: e.message, kind: e.kind } satisfies PanelResponse<unknown>);
    });
  return true; // async sendResponse
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'toggle-annotate') return;
  await toggleMode(tab ?? (await activeTab())).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void chrome.storage.session.remove([KEYS.mode(tabId), KEYS.focus(tabId), KEYS.frames(tabId)]);
});

// A new page load gets new frames: forget the old frameId → URL map.
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading' && info.url) void chrome.storage.session.remove(KEYS.frames(tabId));
});

// Housekeeping on every wake: abandoned crops, and sends interrupted when the
// worker was killed mid-POST (safe to repeat: the bridge dedupes by batchId).
void sweepTmpShots().catch(() => {});
void migrateDrafts().catch(() => {});
void getHistory().then((list) => {
  const stale = list.filter((h) => h.status === 'sending' && Date.now() - Date.parse(h.updatedAt) > 30_000);
  for (const h of stale) void deliver(h);
});
