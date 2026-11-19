import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toMarkdown } from '@kalnote/shared/markdown';
import {
  isSpatial,
  KEYS,
  type Bridge,
  type DiscoverResult,
  type Draft,
  type HistoryEntry,
  type NoteProject,
  type PanelState,
  type PageItem,
  type PageLogResult,
  type RecheckResult,
  type Settings,
} from '@kalnote/shared/messages';
import type { BridgeState } from '@/components/common/BridgeStatus';
import type { PageLogState } from '@/features/page/PageTab';
import type { CheckState } from '@/features/review/ReviewView';
import type { TestResult } from '@/features/settings/SettingsTab';
import { pickSession, type SessionTarget } from '@kalnote/shared/sessions';
import { PanelError, send } from '@/lib/messaging';
import { shotUrl } from '@/lib/shots';
import { applyTheme } from '@/lib/theme';
import { Panel, type MissingSession, type PanelActions, type Tab } from './Panel';
import { holdSplash } from './splash/runtime';

const POLL_MS = 2000;
const SCAN_MS = 10_000;

/** Clipboard copies: same Markdown Claude gets, plus the KalNote signature.
 *  Rejects if the write fails, so the Copy button can show it. */
function copyNotes(drafts: Draft[], batchId: string, submittedAt: string, title?: string, project?: string) {
  const md = toMarkdown(
    {
      schemaVersion: 1,
      batchId,
      submittedAt,
      annotations: drafts.map(({ hasShot: _s, projectId: _p, ...a }) => a),
      ...(project ? { project } : {}),
    },
    {},
    { title, signature: true },
  );
  return navigator.clipboard.writeText(md);
}

type Reach = { state: BridgeState; target: Bridge | null; missing: MissingSession | null; candidates: Bridge[] };

/**
 * Where notes would go, same rules as the worker's resolveTarget: a project's
 * own session, else the session chosen in Settings (folder + account, maybe
 * pinned), else the only one running. A chosen session that isn't running
 * blocks sending (`missing` says which) rather than falling back to another;
 * several matching is `ambiguous` and Send asks which (`candidates`).
 */
function bridgeStateOf(settings: Settings | undefined, scan: DiscoverResult | null, project: NoteProject | null = null): Reach {
  const none = { target: null, missing: null, candidates: [] };
  if (!settings?.token) return { state: 'no_token', ...none };
  if (!scan) return { state: 'scanning', ...none };
  if (scan.bridges.length === 0 && scan.unauthorized) return { state: 'bad_token', ...none };
  const from = project?.targetCwd ? ('project' as const) : ('settings' as const);
  const t: SessionTarget | null = project?.targetCwd
    ? { cwd: project.targetCwd, account: project.targetAccount, pinned: project.pinnedSession }
    : settings.targetCwd
      ? { cwd: settings.targetCwd, account: settings.targetAccount, pinned: settings.pinnedSession }
      : null;
  // Nothing running at all: plain "offline" (a project's own session still says which one it waits for).
  if (scan.bridges.length === 0 && from === 'settings') return { state: 'offline', ...none };
  if (!t) {
    if (scan.bridges.length === 1) return { state: 'online', ...none, target: scan.bridges[0]! };
    return { state: 'choose', ...none };
  }
  const r = pickSession(scan.bridges, t);
  if ('ok' in r) return { state: 'online', ...none, target: r.ok };
  if ('ambiguous' in r) return { state: 'ambiguous', ...none, candidates: r.ambiguous };
  return { state: 'session_offline', ...none, missing: { cwd: t.cwd, account: t.account ?? null, from } };
}

/** What the session chooser is open for: a new send, retrying a batch that hit "several sessions", or Page tab picks. */
type Choosing =
  | { kind: 'send'; ids: string[] }
  | { kind: 'retry'; batchId: string; count: number }
  | { kind: 'page'; items: PageItem[]; note: string }
  | null;

const PAGE_POLL_MS = 1000;
const CONSOLE_KEEP = 500;
const NETWORK_KEEP = 300;
const EMPTY_LOG: PageLogState = { status: 'loading', capture: true, console: [], network: [] };

/** Newer versions of the same entries replace older ones (a request finishing); new ones append. */
function mergeById<T extends { id: number }>(list: T[], incoming: T[], keep: number): T[] {
  if (!incoming.length) return list;
  const at = new Map(list.map((x, i) => [x.id, i]));
  const next = [...list];
  for (const x of incoming) {
    const i = at.get(x.id);
    if (i === undefined) next.push(x);
    else next[i] = x;
  }
  return next.length > keep ? next.slice(next.length - keep) : next;
}

/**
 * Data container for the panel: everything that talks to the service worker
 * lives here, and Panel.tsx stays a pure view (so dev fixtures can render it).
 * The worker is the only storage writer; this re-reads on storage changes.
 */
export function App() {
  const [state, setState] = useState<PanelState | null>(null);
  const [tab, setTab] = useState<Tab>('notes');
  const [scan, setScan] = useState<DiscoverResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  // The project the Notes tab shows; null follows the active site's current project.
  const [viewId, setViewId] = useState<string | null>(null);
  // Review: the batch being checked, and each note's last capture attempt.
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, CheckState>>({});
  const checksRef = useRef(checks);
  checksRef.current = checks;
  const [choosing, setChoosing] = useState<Choosing>(null);
  // Page tab: what the active tab logged and requested (in memory only).
  const [pageLog, setPageLog] = useState<PageLogState>(EMPTY_LOG);
  const [pagePaused, setPagePaused] = useState(false);
  const [pagePreserve, setPagePreserve] = useState(false);
  const pageCursor = useRef<{ tabId: number | null; pageId: string | null; since: number }>({ tabId: null, pageId: null, since: 0 });
  const preserveRef = useRef(pagePreserve);
  preserveRef.current = pagePreserve;
  const [notice, setNotice] = useState<string | null>(null);
  // This panel's window: its bar tracks this window's sends, and its active tab is the one it shows.
  const windowId = useRef<number | undefined>(undefined);
  const firstLoad = useRef(true);

  const refresh = useCallback(async () => {
    const next = await send<PanelState>({ type: 'GET_STATE', windowId: windowId.current });
    setState(next);
    applyTheme(next.settings.theme);
    if (firstLoad.current) {
      firstLoad.current = false;
      if (!next.settings.token) setTab('settings'); // nothing can be sent until paired
    }
  }, []);

  const rescan = useCallback(async () => {
    setScanning(true);
    try {
      setScan(await send<DiscoverResult>({ type: 'DISCOVER_BRIDGES' }));
    } finally {
      setScanning(false);
    }
  }, []);

  // First load holds the splash so it hands off to real content, not a skeleton.
  useEffect(() => {
    const release = holdSplash();
    void (async () => {
      windowId.current = await chrome.windows?.getCurrent?.().then((w) => w.id, () => undefined);
      await refresh().finally(release);
      if (windowId.current === undefined) return;
      const k = KEYS.active(windowId.current);
      setActiveId(((await chrome.storage.session.get(k))[k] as string | undefined) ?? null);
    })();
    void rescan();
  }, [refresh, rescan]);

  // The worker writes; we listen. Notes, batches and projects arrive on the
  // 'kalnote' channel; settings and per-tab/window state through chrome.storage.
  useEffect(() => {
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'session') {
        const mine = windowId.current === undefined ? null : KEYS.active(windowId.current);
        if (mine && mine in changes) setActiveId((changes[mine]!.newValue as string | undefined) ?? null);
        // Frame maps, pending focus and other windows' bars don't change what this panel shows.
        if (!Object.keys(changes).some((k) => k === mine || k.startsWith('mode:') || k.startsWith('tabProject:'))) return;
      }
      void refresh();
      if (area === 'local' && KEYS.settings in changes) void rescan();
    };
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('kalnote') : null;
    if (channel) channel.onmessage = () => void refresh();
    chrome.storage.onChanged.addListener(onChange);
    return () => {
      chrome.storage.onChanged.removeListener(onChange);
      channel?.close();
    };
  }, [refresh, rescan]);

  // The panel outlives tab switches and navigations: re-read page + mode.
  useEffect(() => {
    const onActivated = () => void refresh();
    const onUpdated = (_id: number, info: chrome.tabs.OnUpdatedInfo) => {
      if (info.url || info.status === 'complete') void refresh();
    };
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.windows?.onFocusChanged?.addListener(onActivated);
    return () => {
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.windows?.onFocusChanged?.removeListener(onActivated);
    };
  }, [refresh]);

  // Delivery status: poll while any batch is between accepted and done.
  const waiting = state?.history.some((h) => h.status === 'accepted' || h.status === 'injected' || h.status === 'received');
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => {
      setNow(Date.now());
      void send({ type: 'REFRESH_BATCHES' }).catch(() => {});
    }, POLL_MS);
    return () => clearInterval(t);
  }, [waiting]);

  // Sessions come and go: rescan in the background while the panel is open.
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === 'visible' && void rescan(), SCAN_MS);
    return () => clearInterval(t);
  }, [rescan]);

  // A new site in the active tab shows that site's current project again.
  const site = state?.current.site;
  useEffect(() => setViewId(null), [site]);
  const project: NoteProject | null = useMemo(() => {
    const id = viewId ?? state?.current.projectId;
    return state?.projects.find((p) => p.id === id) ?? null;
  }, [viewId, state?.current.projectId, state?.projects]);

  const { state: bridgeState, target, missing, candidates } = bridgeStateOf(state?.settings, scan, project);
  const { state: defaultBridgeState } = bridgeStateOf(state?.settings, scan);
  const active = useMemo(
    () => (activeId ? (state?.history.find((h) => h.batchId === activeId) ?? null) : null),
    [activeId, state?.history],
  );

  const quiet = (p: Promise<unknown>) => void p.catch((err) => console.warn('[kalnote]', err));

  /** After crops, one at a time: each one scrolls the page and captures the tab. */
  const recheck = useCallback(async (batchId: string, annIds: string[]) => {
    for (const annId of annIds) {
      setChecks((c) => ({ ...c, [annId]: 'checking' }));
      const r = await send<RecheckResult | null>({ type: 'RECHECK', batchId, annId, windowId: windowId.current }).catch(() => null);
      setChecks((c) => ({ ...c, [annId]: r?.status ?? 'not_found' }));
    }
  }, []);

  const review = useMemo(() => (reviewId ? (state?.history.find((h) => h.batchId === reviewId) ?? null) : null), [reviewId, state?.history]);
  const pageUrl = state?.page.url ?? '';
  // Opening a review, or the page its notes are on: capture what's here and not captured yet.
  useEffect(() => {
    if (!review || !pageUrl) return;
    const todo = review.annotations.filter((a) => isSpatial(a.kind) && a.pageUrl === pageUrl && !review.afterShots?.[a.id] && !checksRef.current[a.id]);
    if (!todo.length) return;
    const t = setTimeout(() => void recheck(review.batchId, todo.map((a) => a.id)), 400); // let the page settle
    return () => clearTimeout(t);
    // Only on open / page change, not on every capture (`review` changes with each one).
  }, [reviewId, pageUrl]);

  // Page tab: ask the active tab what's new, once a second while it's shown (not while paused),
  // or while a review of console/network notes needs to see what happened since.
  const pageTabId = state?.page.tabId ?? null;
  const reviewNeedsLog = !!review?.annotations.some((a) => !isSpatial(a.kind));
  useEffect(() => {
    if ((tab !== 'page' && !reviewNeedsLog) || pagePaused) return;
    const cur = pageCursor.current;
    if (cur.tabId !== pageTabId) {
      // Another tab: its own log.
      pageCursor.current = { tabId: pageTabId, pageId: null, since: 0 };
      setPageLog(EMPTY_LOG);
    }
    let alive = true;
    const poll = async () => {
      const c = pageCursor.current;
      const r = await send<PageLogResult>({ type: 'GET_PAGE_LOG', since: c.since, pageId: c.pageId, windowId: windowId.current }).catch(() => null);
      if (!alive || !r) return;
      if (!r.supported || !r.log) {
        setPageLog({ ...EMPTY_LOG, status: r.supported ? 'no_recorder' : 'locked' });
        return;
      }
      const log = r.log;
      const reloaded = c.pageId !== null && log.pageId !== c.pageId;
      const since = Math.max(c.since * Number(!reloaded && c.pageId !== null), ...log.console.map((x) => x.seq), ...log.network.map((x) => x.seq));
      pageCursor.current = { tabId: c.tabId, pageId: log.pageId, since };
      setPageLog((prev) => {
        let { console: cons, network } = prev;
        if (reloaded) {
          // A new page load: start over, or (Keep across reloads) mark where it happened.
          if (preserveRef.current && (cons.length || network.length)) {
            const marker = -Date.now();
            cons = [...cons, { id: marker, seq: 0, level: 'info', origin: 'console', message: 'Page reloaded', at: Date.now() }];
            network = [...network, { id: marker, seq: 0, type: 'fetch', method: '', url: '', at: Date.now() }];
          } else {
            cons = [];
            network = [];
          }
        }
        return {
          status: 'ok',
          capture: log.capture,
          console: mergeById(cons, log.console, CONSOLE_KEEP),
          network: mergeById(network, log.network, NETWORK_KEEP),
        };
      });
    };
    void poll();
    const t = setInterval(() => document.visibilityState === 'visible' && void poll(), PAGE_POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [tab, pageTabId, pagePaused, reviewNeedsLog]);

  const win = () => windowId.current;

  const actions: PanelActions = {
    onTabChange: setTab,
    onToggleMode: () => quiet(send({ type: 'SET_MODE', on: !state?.mode, windowId: win() })),
    onFocus: (id) => {
      // A console/network note opens the Page tab (it isn't a place on the page).
      const d = state?.drafts.find((x) => x.id === id) ?? state?.history.flatMap((h) => h.annotations).find((x) => x.id === id);
      if (d && !isSpatial(d.kind)) {
        setReviewId(null);
        setTab('page');
      } else quiet(send({ type: 'FOCUS_ANNOTATION', id, windowId: win() }));
    },
    onUpdate: (id, note, rev) =>
      void send({ type: 'UPDATE_DRAFT', id, note, rev }).catch((err) => {
        if (err instanceof PanelError && err.kind === 'conflict') {
          setNotice(err.message);
          void refresh();
        } else console.warn('[kalnote]', err);
      }),
    onDelete: (ids) => quiet(send({ type: 'DELETE_DRAFTS', ids })),
    // Several sessions where these go: ask which, never guess.
    onSend: (ids) => (bridgeState === 'ambiguous' ? setChoosing({ kind: 'send', ids }) : quiet(send<HistoryEntry>({ type: 'SEND_BATCH', ids, windowId: win() }))),
    onDismissActive: () => {
      const w = win();
      if (w === undefined) setActiveId(null);
      else quiet(send({ type: 'SET_ACTIVE', batchId: null, windowId: w }));
    },
    onRetry: (batchId) => {
      const h = state?.history.find((x) => x.batchId === batchId);
      if (h?.errorKind === 'ambiguous_session') setChoosing({ kind: 'retry', batchId, count: h.annotations.length });
      else quiet(send({ type: 'RETRY', batchId, windowId: win() }));
    },
    onChooseSession: (sessionId, remember) => {
      const c = choosing;
      setChoosing(null);
      if (!c) return;
      const session = { sessionId, remember };
      if (c.kind === 'send') quiet(send<HistoryEntry>({ type: 'SEND_BATCH', ids: c.ids, windowId: win(), session }));
      else if (c.kind === 'page') quiet(send<HistoryEntry>({ type: 'SEND_PAGE_ITEMS', items: c.items, note: c.note, windowId: win(), session }));
      else quiet(send({ type: 'RETRY', batchId: c.batchId, windowId: win(), session }));
    },
    onCloseChooser: () => setChoosing(null),
    onPagePause: setPagePaused,
    onPagePreserve: setPagePreserve,
    onPageClear: () => setPageLog((l) => ({ ...l, console: [], network: [] })), // the cursor stays: cleared entries don't come back
    onPageSend: (items, note) =>
      bridgeState === 'ambiguous'
        ? setChoosing({ kind: 'page', items, note })
        : quiet(send<HistoryEntry>({ type: 'SEND_PAGE_ITEMS', items, note, windowId: win() })),
    onPageAdd: (items, note) => quiet(send({ type: 'ADD_PAGE_ITEMS', items, note, windowId: win() })),
    onDismissNotice: () => setNotice(null),
    onResend: (batchId) => {
      setTab('notes');
      quiet(send({ type: 'RESEND', batchId, windowId: win() }));
    },
    onCopy: (batchId) => {
      const h = state?.history.find((x) => x.batchId === batchId);
      if (h) quiet(copyNotes(h.annotations, h.batchId, h.submittedAt, undefined, h.projectName));
    },
    onCopyDrafts: (ids) => {
      const picked = state?.drafts.filter((d) => ids.includes(d.id)) ?? [];
      if (!picked.length) return;
      const n = picked.length;
      return copyNotes(
        picked,
        `kn_copy_${Date.now()}`,
        new Date().toISOString(),
        `KalNote · ${n} UI note${n === 1 ? '' : 's'}`,
        project?.name,
      );
    },
    onSelectProject: (id) => {
      setViewId(id);
      quiet(send({ type: 'SELECT_PROJECT', id, tabId: state?.page.tabId }));
    },
    onCreateProject: (site, name, opts) => {
      quiet(
        send<NoteProject>({ type: 'CREATE_PROJECT', site, name, auto: opts?.auto, tabId: state?.page.tabId }).then(async (p) => {
          if (opts?.moveIds?.length) await send({ type: 'MOVE_DRAFTS', ids: opts.moveIds, projectId: p.id });
          setViewId(p.id);
        }),
      );
    },
    onRenameProject: (id, name) => quiet(send({ type: 'RENAME_PROJECT', id, name })),
    onDeleteProject: (id) => {
      if (viewId === id) setViewId(null);
      quiet(send({ type: 'DELETE_PROJECT', id }));
    },
    onMoveDrafts: (ids, projectId) => quiet(send({ type: 'MOVE_DRAFTS', ids, projectId })),
    onSetProjectTarget: (id, targetCwd, targetAccount, pinnedSession) =>
      quiet(send({ type: 'SET_PROJECT_TARGET', id, targetCwd, targetAccount, pinnedSession })),
    onDeleteHistory: (batchIds) => quiet(send({ type: 'DELETE_HISTORY', batchIds })),
    onSaveSettings: (patch) => {
      if (patch.theme) applyTheme(patch.theme);
      if (patch.token !== undefined) setTestResult(null);
      quiet(send({ type: 'SAVE_SETTINGS', settings: patch }));
    },
    onRescan: () => quiet(rescan()),
    onTest: () => {
      setTesting(true);
      void send<TestResult>({ type: 'TEST_CONNECTION' })
        .then(setTestResult)
        .catch((err: Error) => setTestResult({ ok: false, message: err.message }))
        .finally(() => {
          setTesting(false);
          void rescan();
        });
    },
    onOpenShortcuts: () => quiet(chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })),
    onReview: (batchId) => {
      setChecks({});
      setReviewId(batchId);
    },
    onCloseReview: () => setReviewId(null),
    onRecheck: (annId) => review && quiet(recheck(review.batchId, [annId])),
    onRecheckAll: () => review && quiet(recheck(review.batchId, review.annotations.filter((a) => isSpatial(a.kind) && a.pageUrl === pageUrl).map((a) => a.id))),
    onVerdict: (annId, verdict) => review && quiet(send({ type: 'SET_REVIEW', batchId: review.batchId, annId, verdict })),
    onFollowUp: async (annId, note) => {
      if (review) await send<HistoryEntry>({ type: 'FOLLOW_UP', batchId: review.batchId, annId, note, windowId: win() });
    },
  };

  return (
    <Panel
      state={state}
      tab={tab}
      bridgeState={bridgeState}
      defaultBridgeState={defaultBridgeState}
      missing={missing}
      bridges={scan?.bridges ?? []}
      project={project}
      target={target}
      scanning={scanning}
      testing={testing}
      testResult={testResult}
      active={active}
      now={now}
      loadShot={shotUrl}
      review={review ? { entry: review, checks } : null}
      notice={notice}
      page={{ log: pageLog, paused: pagePaused, preserve: pagePreserve }}
      chooser={
        choosing
          ? { sessions: candidates, count: choosing.kind === 'send' ? choosing.ids.length : choosing.kind === 'page' ? choosing.items.length : choosing.count }
          : null
      }
      actions={actions}
    />
  );
}
