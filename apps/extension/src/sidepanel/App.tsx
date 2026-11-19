import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toMarkdown } from '@kalnote/shared/markdown';
import {
  isChosenSession,
  KEYS,
  type Bridge,
  type DiscoverResult,
  type Draft,
  type HistoryEntry,
  type NoteProject,
  type PanelState,
  type RecheckResult,
  type Settings,
} from '@kalnote/shared/messages';
import type { BridgeState } from '@/components/common/BridgeStatus';
import type { CheckState } from '@/features/review/ReviewView';
import type { TestResult } from '@/features/settings/SettingsTab';
import { send } from '@/lib/messaging';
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

/** Where notes would go: a project's own session (`projectCwd`), else the Settings default. */
/**
 * Where notes would go, same rules as the worker's resolveTarget: a project's
 * own session, else the session chosen in Settings (folder + account), else
 * the only one running. A chosen session that isn't running blocks sending
 * (`missing` says which) rather than falling back to another.
 */
function bridgeStateOf(
  settings: Settings | undefined,
  scan: DiscoverResult | null,
  project: { cwd: string; account?: string | null } | null = null,
): { state: BridgeState; target: Bridge | null; missing: MissingSession | null } {
  const none = { target: null, missing: null };
  if (!settings?.token) return { state: 'no_token', ...none };
  if (!scan) return { state: 'scanning', ...none };
  if (scan.bridges.length === 0 && scan.unauthorized) return { state: 'bad_token', ...none };
  if (project) {
    const own = scan.bridges.find((b) => isChosenSession(b, project.cwd, project.account)) ?? null;
    if (own) return { state: 'online', target: own, missing: null };
    return { state: 'session_offline', target: null, missing: { cwd: project.cwd, account: project.account ?? null, from: 'project' } };
  }
  if (scan.bridges.length === 0) return { state: 'offline', ...none };
  if (settings.targetCwd) {
    const chosen = scan.bridges.find((b) => isChosenSession(b, settings.targetCwd, settings.targetAccount)) ?? null;
    if (chosen) return { state: 'online', target: chosen, missing: null };
    return { state: 'session_offline', target: null, missing: { cwd: settings.targetCwd, account: settings.targetAccount, from: 'settings' } };
  }
  if (scan.bridges.length === 1) return { state: 'online', target: scan.bridges[0]!, missing: null };
  return { state: 'choose', ...none };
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
  const firstLoad = useRef(true);

  const refresh = useCallback(async () => {
    const next = await send<PanelState>({ type: 'GET_STATE' });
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
    void refresh().finally(release);
    void rescan();
    void chrome.storage.session.get(KEYS.active).then((r) => setActiveId((r[KEYS.active] as string) ?? null));
  }, [refresh, rescan]);

  // The worker writes; we listen. Session area covers per-tab annotate mode.
  useEffect(() => {
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'session') {
        if (KEYS.active in changes) setActiveId((changes[KEYS.active]!.newValue as string) ?? null);
        // Frame maps and pending focus don't change what the panel shows.
        if (!Object.keys(changes).some((k) => k === KEYS.active || k.startsWith('mode:'))) return;
      }
      void refresh();
      if (area === 'local' && KEYS.settings in changes) void rescan();
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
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

  const { state: bridgeState, target, missing } = bridgeStateOf(
    state?.settings,
    scan,
    project?.targetCwd ? { cwd: project.targetCwd, account: project.targetAccount } : null,
  );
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
      const r = await send<RecheckResult | null>({ type: 'RECHECK', batchId, annId }).catch(() => null);
      setChecks((c) => ({ ...c, [annId]: r?.status ?? 'not_found' }));
    }
  }, []);

  const review = useMemo(() => (reviewId ? (state?.history.find((h) => h.batchId === reviewId) ?? null) : null), [reviewId, state?.history]);
  const pageUrl = state?.page.url ?? '';
  // Opening a review, or the page its notes are on: capture what's here and not captured yet.
  useEffect(() => {
    if (!review || !pageUrl) return;
    const todo = review.annotations.filter((a) => a.pageUrl === pageUrl && !review.afterShots?.[a.id] && !checksRef.current[a.id]);
    if (!todo.length) return;
    const t = setTimeout(() => void recheck(review.batchId, todo.map((a) => a.id)), 400); // let the page settle
    return () => clearTimeout(t);
    // Only on open / page change, not on every capture (`review` changes with each one).
  }, [reviewId, pageUrl]);

  const actions: PanelActions = {
    onTabChange: setTab,
    onToggleMode: () => quiet(send({ type: 'SET_MODE', on: !state?.mode })),
    onFocus: (id) => quiet(send({ type: 'FOCUS_ANNOTATION', id })),
    onUpdate: (id, note) => quiet(send({ type: 'UPDATE_DRAFT', id, note })),
    onDelete: (ids) => quiet(send({ type: 'DELETE_DRAFTS', ids })),
    onSend: (ids) => quiet(send<HistoryEntry>({ type: 'SEND_BATCH', ids })),
    onDismissActive: () => quiet(send({ type: 'SET_ACTIVE', batchId: null })),
    onRetry: (batchId) => quiet(send({ type: 'RETRY', batchId })),
    onResend: (batchId) => {
      setTab('notes');
      quiet(send({ type: 'RESEND', batchId }));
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
      quiet(send({ type: 'SELECT_PROJECT', id }));
    },
    onCreateProject: (site, name, opts) => {
      quiet(
        send<NoteProject>({ type: 'CREATE_PROJECT', site, name, auto: opts?.auto }).then(async (p) => {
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
    onSetProjectTarget: (id, targetCwd, targetAccount) => quiet(send({ type: 'SET_PROJECT_TARGET', id, targetCwd, targetAccount })),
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
    onRecheckAll: () => review && quiet(recheck(review.batchId, review.annotations.filter((a) => a.pageUrl === pageUrl).map((a) => a.id))),
    onVerdict: (annId, verdict) => review && quiet(send({ type: 'SET_REVIEW', batchId: review.batchId, annId, verdict })),
    onFollowUp: async (annId, note) => {
      if (review) await send<HistoryEntry>({ type: 'FOLLOW_UP', batchId: review.batchId, annId, note });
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
      actions={actions}
    />
  );
}
