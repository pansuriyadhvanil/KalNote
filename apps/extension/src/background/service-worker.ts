import type { Annotation, Batch, SourceHint } from '@pagenote/shared/schema';
import {
  isSupportedUrl,
  KEYS,
  localDay,
  pageKey,
  siteOf,
  type ContentRequest,
  type Draft,
  type FocusResponse,
  type HistoryEntry,
  type NoteProject,
  type PanelRequest,
  type PanelResponse,
  type PanelState,
  type ToContent,
} from '@pagenote/shared/messages';
import { blobToDataUrl, deleteShots, getShot, putShot, renameShot, sweepTmpShots } from '@/lib/shots';
import { discover, fetchState, postBatch, resolveTarget, takesProjectName } from './bridge';
import { captureCrop } from './capture';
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

/** Sends to the page, injecting content.js first if the tab predates the
 *  extension (or the extension was reloaded since). */
async function toContent<T = unknown>(tabId: number, msg: ToContent): Promise<T | undefined> {
  try {
    return (await chrome.tabs.sendMessage(tabId, msg)) as T;
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    return (await chrome.tabs.sendMessage(tabId, msg).catch(() => undefined)) as T | undefined;
  }
}

async function toggleMode(tab: chrome.tabs.Tab | undefined, on?: boolean): Promise<boolean> {
  if (!tab?.id || !isSupportedUrl(tab.url)) throw new PanelError('Chrome doesn’t allow annotating this page.', 'locked_page');
  const next = on ?? !(await getMode(tab.id));
  await setMode(tab.id, next);
  await toContent(tab.id, { type: 'SET_MODE', on: next });
  return next;
}

/** Shots stay in IndexedDB while a draft or a history entry still needs them. */
async function dropUnusedShots(ids: string[]) {
  const [drafts, history] = await Promise.all([getDrafts(), getHistory()]);
  const used = new Set([...drafts.map((d) => d.id), ...history.flatMap((h) => h.annotations.map((a) => a.id))]);
  await deleteShots(ids.filter((id) => !used.has(id)));
}

async function toWire(drafts: Draft[], withShots: boolean): Promise<Annotation[]> {
  return Promise.all(
    drafts.map(async ({ hasShot, projectId: _p, ...a }) => {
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
    const batch: Batch = {
      schemaVersion: 1,
      batchId: entry.batchId,
      annotations: await toWire(entry.annotations, settings.screenshots),
      submittedAt: entry.submittedAt,
      ...(projectName && takesProjectName(target) ? { project: projectName.slice(0, 200) } : {}),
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
      const draft = (await getDrafts()).find((d) => d.id === msg.id);
      const tab = await activeTab();
      if (!draft || !tab?.id) return null;
      // Ask the page first rather than comparing URLs here: sites rewrite their
      // query/hash after load, and navigating to the page the tab is already
      // on reloads it.
      const res = await toContent<FocusResponse>(tab.id, { type: 'FOCUS', id: draft.id }).catch(() => undefined);
      if (res?.found) return null;
      if (!res && tab.url && pageKey(tab.url) === draft.pageUrl) return null; // page unreachable; never reload it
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
  }
}

/** Runs in the page's own JS world to read framework component names, which
 *  the isolated content-script world can't see. Must be self-contained. */
function readSourceHint(): SourceHint | null {
  const el = document.querySelector('[data-pagenote-pick]') as (Element & Record<string, any>) | null;
  if (!el) return null;
  el.removeAttribute('data-pagenote-pick');
  const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

  const fiberKey = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
  if (fiberKey) {
    const names: string[] = [];
    let file: string | undefined;
    for (let f = el[fiberKey]; f && names.length < 5; f = f.return) {
      const t = f.type;
      if (t && typeof t !== 'string') {
        const n = t.displayName || t.name || t.render?.displayName || t.render?.name;
        if (n && !names.includes(n) && !/^(Anonymous|_c\d*)$/.test(n)) names.push(clip(n, 120));
        if (!file && f._debugSource) file = `${f._debugSource.fileName}:${f._debugSource.lineNumber}`;
      }
    }
    if (names.length) return { framework: 'React', components: names, ...(file ? { file: clip(file, 500) } : {}) };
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
    if (names.length) return { framework: 'Vue', components: names, ...(file ? { file: clip(file, 500) } : {}) };
  }

  n = el;
  while (n && !n.__svelte_meta) n = n.parentElement as typeof n;
  if (n?.__svelte_meta?.loc) {
    const loc = n.__svelte_meta.loc;
    return { framework: 'Svelte', components: [], file: clip(`${loc.file}:${loc.line}`, 500) };
  }
  return null;
}

async function handleContent(msg: ContentRequest, tab: chrome.tabs.Tab): Promise<unknown> {
  const tabId = tab.id!;
  switch (msg.type) {
    case 'CS_READY':
      return { mode: await getMode(tabId), focusId: await takeFocus(tabId) };

    case 'CAPTURE': {
      if (!(await getSettings()).screenshots) return { shotId: null };
      try {
        const blob = await captureCrop(tab.windowId, msg.rect, msg.viewport);
        if (!blob) return { shotId: null };
        const shotId = `tmp:${crypto.randomUUID()}`;
        await putShot(shotId, blob);
        return { shotId };
      } catch (err) {
        console.warn('[pagenote] capture failed', err);
        return { shotId: null };
      }
    }

    case 'SOURCE_HINT': {
      try {
        const [res] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: readSourceHint });
        return { source: (res?.result as SourceHint | null) ?? null };
      } catch {
        return { source: null };
      }
    }

    case 'ANNOTATION_CREATED': {
      const id = `ann_${crypto.randomUUID().slice(0, 13).replace('-', '')}`;
      const hasShot = msg.shotId ? await renameShot(msg.shotId, id) : false;
      return mutate(async () => {
        // Filed into the site's current project; the first note of the day creates it.
        const project = await ensureCurrent(siteOf(msg.draft.pageUrl));
        const draft: Draft = {
          ...msg.draft,
          note: msg.draft.note.trim().slice(0, 4000),
          id,
          hasShot,
          projectId: project.id,
          createdAt: new Date().toISOString(),
        };
        await setDrafts([...(await getDrafts()), draft]);
        return draft;
      });
    }

    case 'MODE_OFF':
      await setMode(tabId, false);
      return null;
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const work = sender.tab ? handleContent(msg as ContentRequest, sender.tab) : handlePanel(msg as PanelRequest);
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
  void chrome.storage.session.remove([KEYS.mode(tabId), KEYS.focus(tabId)]);
});

// Housekeeping on every wake: abandoned crops, and sends interrupted when the
// worker was killed mid-POST (safe to repeat: the bridge dedupes by batchId).
void sweepTmpShots().catch(() => {});
void migrateDrafts().catch(() => {});
void getHistory().then((list) => {
  const stale = list.filter((h) => h.status === 'sending' && Date.now() - Date.parse(h.updatedAt) > 30_000);
  for (const h of stale) void deliver(h);
});
