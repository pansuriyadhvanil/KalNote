import type { Annotation, Batch, SourceHint } from '@kalnote/shared/schema';
import {
  afterShotKey,
  isSpatial,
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
  type PageItem,
  type PageLog,
  type PageLogResult,
  type PageNotes,
  type PanelState,
  type SessionChoice,
  type ToContent,
} from '@kalnote/shared/messages';
import { blobToDataUrl, deleteShots, getShot, putShot, renameShot, sweepTmpShots } from '@/lib/shots';
import { bridgeCaps, discover, fetchState, postBatch, resolveTarget, targetOf, V3_FIELDS } from './bridge';
import { captureCrop } from './capture';
import { fileFromStack } from './source';
import { redactConsole, redactRequest } from '@kalnote/shared/redact';
import { currentFor, ensureCurrent, makeCurrent, makeProject, migrateDrafts } from './projects';
import {
  deleteDrafts,
  deleteHistory,
  deleteProject,
  getBatch,
  getCurrentMap,
  getDrafts,
  getHistory,
  getMode,
  getProjects,
  getSettings,
  mutate,
  PanelError,
  putDrafts,
  putHistory,
  putProjects,
  setActive,
  setCurrentMap,
  setMode,
  setSettings,
  takeFocus,
} from './state';

// MV3 re-runs this file every time the worker wakes, so setup lives at module scope.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

const MAX_SHOT_CHARS = 1_380_000; // the bridge caps each data URL at 1.4M chars
const ACTIVE_STATES = new Set(['accepted', 'injected', 'received']);

/** The active tab of the panel's own window (each window has its own panel); else of the last focused one. */
async function activeTab(windowId?: number): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query(windowId === undefined ? { active: true, lastFocusedWindow: true } : { active: true, windowId });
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

/** origin + path: the page a note was made on, even after its query/hash moved on. */
function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return url;
  }
}

/** Whether a bridge session (by id) is running right now. */
async function sessionRunning(sessionId: string): Promise<boolean> {
  const { bridges } = await discover((await getSettings()).token);
  return bridges.some((b) => b.sessionId === sessionId);
}

const clipTo = (s: string | undefined, n: number) => (s === undefined ? undefined : s.length > n ? s.slice(0, n) : s);

/** Header values capped the way the wire schema caps them. */
function capHeaders(h: Record<string, string> | undefined) {
  if (!h) return undefined;
  return Object.fromEntries(Object.entries(h).slice(0, 80).map(([k, v]) => [k.slice(0, 200), v.slice(0, 4000)]));
}

/** A console line or request picked in the Page tab, as a note. Secrets
 *  redacted unless the user showed them; no place on the page (zero box). */
function pageItemDraft(item: PageItem, userNote: string, tab: chrome.tabs.Tab, projectId: string): Draft {
  const at = new Date(item.entry.at).toISOString();
  const base = {
    id: newAnnId(),
    pageUrl: pageKey(tab.url!),
    pageTitle: (tab.title ?? '').slice(0, 300),
    rect: { x: 0, y: 0, w: 0, h: 0 },
    viewport: { w: tab.width ?? 0, h: tab.height ?? 0, dpr: 1 },
    hasShot: false,
    projectId,
    createdAt: new Date().toISOString(),
  };
  const note = userNote.trim().slice(0, 4000);
  if (item.kind === 'console') {
    const e = item.entry;
    const entry = {
      level: e.level,
      origin: e.origin,
      message: clipTo(e.message, 4000)!,
      ...(e.stack ? { stack: clipTo(e.stack, 4000) } : {}),
      ...(e.source ? { source: clipTo(e.source, 300) } : {}),
      count: Math.max(1, item.count),
      at,
    };
    const what = e.level === 'error' ? 'this console error' : e.level === 'warn' ? 'this warning' : 'this console message';
    return { ...base, kind: 'console', note: note || `Look into ${what}.`, console: redactConsole(entry) };
  }
  const r = item.entry;
  const entry = {
    type: r.type,
    method: clipTo(r.method, 16)!,
    url: clipTo(r.url, 2048)!,
    ...(r.status !== undefined ? { status: r.status } : {}),
    ...(r.statusText ? { statusText: clipTo(r.statusText, 200) } : {}),
    ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}),
    ...(r.requestHeaders ? { requestHeaders: capHeaders(r.requestHeaders) } : {}),
    ...(r.requestBody !== undefined ? { requestBody: clipTo(r.requestBody, 60_000) } : {}),
    ...(r.responseHeaders ? { responseHeaders: capHeaders(r.responseHeaders) } : {}),
    ...(r.responseBody !== undefined ? { responseBody: clipTo(r.responseBody, 60_000) } : {}),
    ...(r.truncated ? { truncated: true } : {}),
    ...(r.error ? { error: clipTo(r.error, 500) } : {}),
    at,
  };
  const failedReq = !!r.error || (r.status ?? 0) >= 400;
  return {
    ...base,
    kind: 'network',
    note: note || (failedReq ? 'This request fails. Find out why and fix it.' : 'Look into this request.'),
    network: item.reveal ? entry : redactRequest(entry),
  };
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
  const entry = await getBatch(batchId);
  const note = entry?.annotations.find((a) => a.id === annId);
  if (!entry || !note) throw new PanelError('That note is no longer in History.');
  return { entry, note };
}

/** Read-modify-write of one history entry. */
function patchHistory(batchId: string, fn: (h: HistoryEntry) => void) {
  return mutate(async () => {
    const h = await getBatch(batchId);
    if (!h) return;
    fn(h);
    await putHistory(h);
  });
}

/** Writes batches, then frees the shots of any pruned for space. */
async function saveHistory(...entries: HistoryEntry[]) {
  const pruned = await mutate(() => putHistory(...entries));
  if (pruned.length) await dropUnusedShots(pruned);
}

async function toWire(drafts: Draft[], withShots: boolean, v3: boolean): Promise<Annotation[]> {
  return Promise.all(
    drafts.map(async ({ hasShot, projectId: _p, rev: _r, ...full }) => {
      const a: Annotation = { ...full };
      if (!v3) for (const k of V3_FIELDS) delete a[k];
      if (!withShots || !hasShot) return a;
      const blob = await getShot(a.id);
      const screenshot = blob ? await blobToDataUrl(blob) : undefined;
      return screenshot && screenshot.length <= MAX_SHOT_CHARS ? { ...a, screenshot } : a;
    }),
  );
}

type DeliverOpts = {
  /** The window whose bar tracks this send (none: a background retry). */
  windowId?: number;
  /** The session the user picked when several matched. */
  session?: SessionChoice;
};

/** Posts a history entry's notes. Resolves to the updated entry; failures are
 *  recorded on the entry (status `failed` + error kind), never thrown. */
async function deliver(entry: HistoryEntry, opts: DeliverOpts = {}): Promise<HistoryEntry> {
  const settings = await getSettings();
  let next: HistoryEntry = { ...entry, status: 'sending', error: undefined, errorKind: undefined, updatedAt: new Date().toISOString() };
  await saveHistory(next);
  await setActive(opts.windowId, entry.batchId);

  try {
    // A project with its own session sends there; others use the Settings default.
    const project = (await getProjects()).find((p) => p.id === entry.projectId);
    const projectName = project?.name ?? entry.projectName;
    const target = await resolveTarget(settings, targetOf(settings, project), opts.session?.sessionId);
    if (opts.session?.remember && target.sessionId) await pinSession(project ?? null, target.sessionId);
    next = { ...next, cwd: target.cwd, project: target.project, port: target.port, projectName, sessionId: target.sessionId };
    const caps = bridgeCaps(target);
    // Never strip a console/network note's content for an old bridge: say what to do instead.
    if (!caps.v5 && entry.annotations.some((a) => a.kind === 'console' || a.kind === 'network')) {
      throw new PanelError(
        `${target.project} runs KalNote bridge ${target.version}; console and network notes need 0.5. Restart Claude Code there (after updating kalnote) to send them.`,
        'old_bridge',
      );
    }
    const batch: Batch = {
      schemaVersion: 1,
      batchId: entry.batchId,
      annotations: await toWire(entry.annotations, settings.screenshots, caps.v3),
      submittedAt: entry.submittedAt,
      ...(projectName && caps.project ? { project: projectName.slice(0, 200) } : {}),
      // Only that session may take it: if another took its port meanwhile, it refuses.
      ...(caps.v4 && target.sessionId ? { targetSessionId: target.sessionId } : {}),
    };
    const state = await postBatch(target.port, settings.token, batch);
    next = { ...next, status: state.status, summary: state.summary, updatedAt: new Date().toISOString() };

    // Accepted: the notes leave Drafts. Their shots stay for History/resend.
    await mutate(() => deleteDrafts(entry.annotations.map((a) => a.id)));
  } catch (err) {
    const e = err instanceof PanelError ? err : new PanelError(String((err as Error)?.message ?? err));
    next = { ...next, status: 'failed', error: e.message, errorKind: e.kind, updatedAt: new Date().toISOString() };
  }
  await saveHistory(next);
  return next;
}

/** "Remember for this project": later sends go straight to this session while it runs. */
function pinSession(project: NoteProject | null, sessionId: string) {
  return mutate(async () => {
    if (project) {
      const p = (await getProjects()).find((x) => x.id === project.id);
      if (p) await putProjects([{ ...p, pinnedSession: sessionId }]);
    } else {
      await setSettings({ ...(await getSettings()), pinnedSession: sessionId });
    }
  });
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
      const tab = await activeTab(msg.windowId);
      const site = isSupportedUrl(tab?.url) ? siteOf(tab!.url!) : '';
      const [drafts, history, settings, mode, projects, current] = await Promise.all([
        getDrafts(),
        getHistory(),
        getSettings(),
        tab?.id ? getMode(tab.id) : false,
        getProjects(),
        currentFor(site, tab?.id),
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
      return toggleMode(await activeTab(msg.windowId), msg.on);

    case 'UPDATE_DRAFT':
      return mutate(async () => {
        const d = (await getDrafts()).find((x) => x.id === msg.id);
        if (!d) throw new PanelError('That note was sent or deleted in another window.', 'conflict');
        // Edited against an older version (another window saved in between): keep theirs.
        if (msg.rev !== undefined && (d.rev ?? 0) !== msg.rev) {
          throw new PanelError('This note changed in another window. Showing the latest; edit it again if needed.', 'conflict');
        }
        const next = { ...d, note: msg.note.slice(0, 4000), rev: (d.rev ?? 0) + 1 };
        await putDrafts([next]);
        return next;
      });

    case 'DELETE_DRAFTS':
      await mutate(() => deleteDrafts(msg.ids));
      await dropUnusedShots(msg.ids);
      return null;

    case 'FOCUS_ANNOTATION': {
      const draft = await findNote(msg.id);
      const tab = await activeTab(msg.windowId);
      if (!draft || !tab?.id || !isSpatial(draft.kind)) return null; // a console/network note isn't a place to scroll to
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
      return deliver(newEntry(picked, project), { windowId: msg.windowId, session: msg.session });
    }

    case 'RESEND': {
      const old = await getBatch(msg.batchId);
      if (!old) throw new PanelError('That batch is no longer in History.');
      const project = old.projectId ? { id: old.projectId, name: old.projectName ?? '' } : undefined;
      return deliver(newEntry(old.annotations, project), { windowId: msg.windowId, session: msg.session });
    }

    case 'RETRY': {
      const old = await getBatch(msg.batchId);
      if (!old) throw new PanelError('That batch is no longer in History.');
      return deliver(old, { windowId: msg.windowId, session: msg.session });
    }

    case 'REFRESH_BATCHES': {
      const { token } = await getSettings();
      const pending = (await getHistory()).filter((h) => ACTIVE_STATES.has(h.status));
      if (!pending.length) return null;
      // Which sessions run right now (also refreshes where their ports are).
      const { bridges } = await discover(token);
      const running = new Set(bridges.map((b) => b.sessionId).filter(Boolean));
      const ended = pending.filter((h) => h.sessionId && !running.has(h.sessionId)).map((h) => h.batchId);
      const updates = (await Promise.all(pending.map((h) => fetchState(h, token, h.batchId)))).filter((st) => !!st);
      if (!updates.length && !ended.length) return null;
      // Re-read inside mutate: a review mark or retry may have landed meanwhile.
      await mutate(async () => {
        const next: HistoryEntry[] = [];
        for (const st of updates) {
          const h = await getBatch(st.batchId);
          if (h && (h.status !== st.status || h.summary !== st.summary)) next.push({ ...h, status: st.status, summary: st.summary, updatedAt: st.updatedAt });
        }
        // Its session closed before finishing: say so instead of "waiting" forever.
        for (const id of ended) {
          const h = await getBatch(id);
          if (h && ACTIVE_STATES.has(h.status)) {
            next.push({
              ...h,
              status: 'failed',
              error: 'That Claude Code session ended before finishing these notes. Retry sends them to the one running now.',
              errorKind: 'bridge_offline',
              updatedAt: new Date().toISOString(),
            });
          }
        }
        if (next.length) await putHistory(...next);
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
        const b = await resolveTarget(settings, targetOf(settings));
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
        if (!today) await putProjects([p]);
        await makeCurrent(p, msg.tabId);
        return p;
      });

    case 'SELECT_PROJECT':
      return mutate(async () => {
        await makeCurrent(await projectOf(msg.id), msg.tabId);
        return null;
      });

    case 'RENAME_PROJECT':
      return mutate(async () => {
        const name = msg.name.trim().slice(0, 200);
        if (!name) throw new PanelError('Give the project a name.');
        await putProjects([{ ...(await projectOf(msg.id)), name }]);
        return null;
      });

    case 'SET_PROJECT_TARGET':
      return mutate(async () => {
        // A new destination replaces any pinned session (it was for the old one).
        await putProjects([
          { ...(await projectOf(msg.id)), targetCwd: msg.targetCwd, targetAccount: msg.targetAccount, pinnedSession: msg.pinnedSession ?? null },
        ]);
        return null;
      });

    case 'MOVE_DRAFTS':
      return mutate(async () => {
        await projectOf(msg.projectId);
        const ids = new Set(msg.ids);
        await putDrafts((await getDrafts()).filter((d) => ids.has(d.id)).map((d) => ({ ...d, projectId: msg.projectId, rev: (d.rev ?? 0) + 1 })));
        return null;
      });

    case 'DELETE_PROJECT': {
      let removed: string[] = [];
      await mutate(async () => {
        removed = (await getDrafts()).filter((d) => d.projectId === msg.id).map((d) => d.id);
        await deleteDrafts(removed);
        await deleteProject(msg.id);
        const map = await getCurrentMap();
        await setCurrentMap(Object.fromEntries(Object.entries(map).filter(([, v]) => v.id !== msg.id)));
      });
      await dropUnusedShots(removed);
      return null;
    }

    case 'DELETE_HISTORY': {
      const removed = await mutate(() => deleteHistory(msg.batchIds));
      await dropUnusedShots(removed);
      return null;
    }

    case 'SET_ACTIVE':
      return setActive(msg.windowId, msg.batchId);

    case 'GET_PAGE_LOG': {
      const tab = await activeTab(msg.windowId);
      if (!tab?.id || !isSupportedUrl(tab.url)) return { supported: false, log: null } satisfies PageLogResult;
      // Top frame only (iframes' logs: later). null: no recorder there (page predates KalNote).
      const log = await toContent<PageLog | null>(tab.id, { type: 'PAGE_LOG', since: msg.since, pageId: msg.pageId }, 0).catch(() => null);
      return { supported: true, log: log ?? null } satisfies PageLogResult;
    }

    case 'ADD_PAGE_ITEMS':
    case 'SEND_PAGE_ITEMS': {
      if (!msg.items.length) throw new PanelError('Nothing selected.');
      if (msg.items.length > 100) throw new PanelError('Pick at most 100 at a time.', 'too_large');
      const tab = await activeTab(msg.windowId);
      if (!tab?.id || !isSupportedUrl(tab.url)) throw new PanelError('Chrome doesn’t allow this page.', 'locked_page');
      const { drafts, project } = await mutate(async () => {
        const project = await ensureCurrent(siteOf(tab.url!), tab.id);
        const drafts = msg.items.map((item) => pageItemDraft(item, msg.note, tab, project.id));
        await putDrafts(drafts);
        return { drafts, project };
      });
      if (msg.type === 'ADD_PAGE_ITEMS') return drafts;
      return deliver(newEntry(drafts, project), { windowId: msg.windowId, session: msg.session });
    }

    case 'RECHECK': {
      const { note } = await sentNote(msg.batchId, msg.annId);
      const tab = await activeTab(msg.windowId);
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
      // Same session the original went to, while it's still running; else wherever the project sends now.
      const running = entry.sessionId ? await sessionRunning(entry.sessionId) : false;
      const sent = await deliver(newEntry([draft], project), {
        windowId: msg.windowId,
        ...(running ? { session: { sessionId: entry.sessionId!, remember: false } } : {}),
      });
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
        const project = await ensureCurrent(siteOf(input.pageUrl), tabId);
        const draft: Draft = {
          ...input,
          note: msg.draft.note.trim().slice(0, 4000),
          id,
          hasShot,
          projectId: project.id,
          createdAt: new Date().toISOString(),
        };
        await putDrafts([draft]);
        return { draft, project };
      });
      // Live mode: straight to Claude. A failed send leaves the note in Drafts
      // and shows on the bar like any other (deliver records it, never throws).
      if ((await getSettings()).autoSend) void deliver(newEntry([saved.draft], saved.project), { windowId: tab.windowId });
      return saved.draft;
    }

    case 'GET_PAGE_NOTES': {
      // The top frame asks about its own URL; an iframe's notes are filed under the tab's page.
      const key = pathOf(frameId === 0 ? msg.href : (tab.url ?? msg.href));
      const site = siteOf(tab.url ?? msg.href);
      const [drafts, history, current] = await Promise.all([getDrafts(), getHistory(), currentFor(site, tabId)]);
      const sentAll = history.flatMap((h) => h.annotations);
      const here = (d: Draft) => pathOf(d.pageUrl) === key;
      // Earlier notes (unsent and sent) of the project a new note here goes into, newest first.
      const suggestions = current.projectId
        ? [...new Set([...drafts, ...sentAll].filter((d) => d.projectId === current.projectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((d) => d.note.trim()))]
        : [];
      return { drafts: drafts.filter(here), sent: sentAll.filter(here), suggestions } satisfies PageNotes;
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
  void chrome.storage.session.remove([KEYS.mode(tabId), KEYS.focus(tabId), KEYS.frames(tabId), KEYS.tabProject(tabId)]);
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
