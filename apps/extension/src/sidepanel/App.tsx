import { useCallback, useEffect, useMemo, useState } from 'react';
import { toMarkdown } from '@pagenote/shared/markdown';
import { type Draft, type NoteProject, type PanelState } from '@pagenote/shared/messages';
import { send } from '@/lib/messaging';
import { shotUrl } from '@/lib/shots';
import { applyTheme } from '@/lib/theme';
import { Panel, type PanelActions, type Tab } from './Panel';
import { holdSplash } from './splash/runtime';

/** Clipboard copies: same Markdown Claude gets, plus the PageNote signature.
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

/**
 * Data container for the panel: everything that talks to the service worker
 * lives here, and Panel.tsx stays a pure view (so dev fixtures can render it).
 * The worker is the only storage writer; this re-reads on storage changes.
 */
export function App() {
  const [state, setState] = useState<PanelState | null>(null);
  const [tab, setTab] = useState<Tab>('notes');
  // The project the Notes tab shows; null follows the active site's current project.
  const [viewId, setViewId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const next = await send<PanelState>({ type: 'GET_STATE' });
    setState(next);
    applyTheme(next.settings.theme);
  }, []);

  // First load holds the splash so it hands off to real content, not a skeleton.
  useEffect(() => {
    const release = holdSplash();
    void refresh().finally(release);
  }, [refresh]);

  // The worker writes; we listen. Session area covers per-tab annotate mode.
  useEffect(() => {
    const onChange = () => {
      void refresh();
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, [refresh]);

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

  // A new site in the active tab shows that site's current project again.
  const site = state?.current.site;
  useEffect(() => setViewId(null), [site]);
  const project: NoteProject | null = useMemo(() => {
    const id = viewId ?? state?.current.projectId;
    return state?.projects.find((p) => p.id === id) ?? null;
  }, [viewId, state?.current.projectId, state?.projects]);

  const quiet = (p: Promise<unknown>) => void p.catch((err) => console.warn('[pagenote]', err));

  const actions: PanelActions = {
    onTabChange: setTab,
    onToggleMode: () => quiet(send({ type: 'SET_MODE', on: !state?.mode })),
    onFocus: (id) => quiet(send({ type: 'FOCUS_ANNOTATION', id })),
    onUpdate: (id, note) => quiet(send({ type: 'UPDATE_DRAFT', id, note })),
    onDelete: (ids) => quiet(send({ type: 'DELETE_DRAFTS', ids })),
    onCopyDrafts: (ids) => {
      const picked = state?.drafts.filter((d) => ids.includes(d.id)) ?? [];
      if (!picked.length) return;
      const n = picked.length;
      return copyNotes(
        picked,
        `kn_copy_${Date.now()}`,
        new Date().toISOString(),
        `PageNote · ${n} UI note${n === 1 ? '' : 's'}`,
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
    onSaveSettings: (patch) => {
      if (patch.theme) applyTheme(patch.theme);
      quiet(send({ type: 'SAVE_SETTINGS', settings: patch }));
    },
    onOpenShortcuts: () => quiet(chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })),
  };

  return (
    <Panel
      state={state}
      tab={tab}
      project={project}
      loadShot={shotUrl}
      actions={actions}
    />
  );
}
