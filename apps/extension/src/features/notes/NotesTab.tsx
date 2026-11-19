import { useMemo, useState } from 'react';
import { MousePointerClickIcon, ZapIcon } from 'lucide-react';
import type { AnnotationKind } from '@kalnote/shared/schema';
import {
  autoProjectName,
  localDay,
  type Bridge,
  type CurrentProject,
  type Draft,
  type HistoryEntry,
  type NoteProject,
} from '@kalnote/shared/messages';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState, FilterChip, Kbd } from '@/components/common/primitives';
import { ProjectDialog, uniqueName, type ProjectDialogState } from '@/components/common/ProjectDialog';
import { MoveToMenu, ProjectPicker } from '@/components/common/ProjectPicker';
import { SelectionBar } from '@/components/common/SelectionBar';
import type { ShotLoader } from '@/components/common/Thumbnail';
import { NoteRow } from './NoteRow';

type Filter = 'all' | 'page' | AnnotationKind;

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'page', label: 'Page' },
  { key: 'element', label: 'Element' },
  { key: 'text', label: 'Text' },
  { key: 'region', label: 'Region' },
  { key: 'console', label: 'Console' },
  { key: 'network', label: 'Network' },
];

function pathOf(url: string) {
  try {
    const u = new URL(url);
    return u.host + (u.pathname === '/' ? '' : u.pathname) + u.search + (u.hash.startsWith('#/') ? u.hash : '');
  } catch {
    return url;
  }
}

export type NotesTabProps = {
  /** Every draft; the tab shows the ones in `project`. */
  drafts: Draft[];
  pageUrl: string;
  mode: boolean;
  /** Live mode: notes are sent as soon as they're saved. */
  live?: boolean;
  active: HistoryEntry | null;
  blockedReason: string | null;
  now?: number;
  loadShot: ShotLoader;
  projects: NoteProject[];
  current: CurrentProject;
  /** The project shown; null when this site's project for today doesn't exist yet. */
  project: NoteProject | null;
  /** Running Claude Code sessions, for a project's "Send notes to". */
  bridges: Bridge[];
  onToggleMode: () => void;
  onFocus: (id: string) => void;
  onUpdate: (id: string, note: string, rev?: number) => void;
  onDelete: (ids: string[]) => void;
  onSend: (ids: string[]) => void;
  /** Copies notes as signed Markdown; rejects if the clipboard write fails. */
  onCopy: (ids: string[]) => Promise<void> | void;
  onDismissActive: () => void;
  onRetry: (batchId: string) => void;
  onReview: (batchId: string) => void;
  onOpenSettings: () => void;
  onSelectProject: (id: string) => void;
  /** `auto`: today's automatic project for the site. `moveIds`: notes to move into it. */
  onCreateProject: (site: string, name: string, opts?: { auto?: boolean; moveIds?: string[] }) => void;
  onRenameProject: (id: string, name: string) => void;
  onDeleteProject: (id: string) => void;
  onMoveDrafts: (ids: string[], projectId: string) => void;
  onSetProjectTarget: (id: string, cwd: string | null, account: string | null, pinned?: string | null) => void;
  /** Fixtures only: start with these selected / this filter / this dialog open. */
  initialSelected?: string[];
  initialFilter?: Filter;
  initialDialog?: ProjectDialogState;
};

export function NotesTab(p: NotesTabProps) {
  const [filter, setFilter] = useState<Filter>(p.initialFilter ?? 'all');
  const [picked, setPicked] = useState<Set<string>>(() => new Set(p.initialSelected));
  const [dialog, setDialog] = useState<ProjectDialogState>(p.initialDialog ?? null);
  const today = localDay(p.now ? new Date(p.now) : new Date());

  // Unsent notes per project, and the shown project's notes.
  const perProject = useMemo(() => {
    const c: Record<string, number> = {};
    for (const d of p.drafts) c[d.projectId] = (c[d.projectId] ?? 0) + 1;
    return c;
  }, [p.drafts]);
  const drafts = useMemo(() => (p.project ? p.drafts.filter((d) => d.projectId === p.project!.id) : []), [p.drafts, p.project]);

  // Drop selections whose drafts were sent, deleted, moved, or are in another project.
  const selected = useMemo(() => new Set(drafts.filter((d) => picked.has(d.id)).map((d) => d.id)), [drafts, picked]);

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: drafts.length, page: 0, element: 0, text: 0, region: 0, console: 0, network: 0 };
    for (const d of drafts) {
      c[d.kind]++;
      if (d.pageUrl === p.pageUrl) c.page++;
    }
    return c;
  }, [drafts, p.pageUrl]);

  const visible = useMemo(
    () => drafts.filter((d) => (filter === 'all' ? true : filter === 'page' ? d.pageUrl === p.pageUrl : d.kind === filter)),
    [drafts, p.pageUrl, filter],
  );

  // Group by page, current page first, then most recent activity.
  const groups = useMemo(() => {
    const m = new Map<string, Draft[]>();
    for (const d of visible) m.set(d.pageUrl, [...(m.get(d.pageUrl) ?? []), d]);
    return [...m.entries()].sort(([a, da], [b, db]) => {
      if (a === p.pageUrl) return -1;
      if (b === p.pageUrl) return 1;
      const la = Math.max(...da.map((d) => Date.parse(d.createdAt)));
      const lb = Math.max(...db.map((d) => Date.parse(d.createdAt)));
      return lb - la;
    });
  }, [visible, p.pageUrl]);

  const setMany = (ids: string[], on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const allVisibleSelected = visible.length > 0 && visible.every((d) => selected.has(d.id));
  const hiddenCount = drafts.length - visible.length;
  const site = p.current.site || p.project?.site || '';
  const newName = () => uniqueName(site ? autoProjectName(site, today) : 'New project', p.projects);

  const projectBar = (
    <div className='px-3 pt-3'>
      <ProjectPicker
        projects={p.projects}
        counts={perProject}
        value={p.project}
        site={p.current.site}
        suggestedName={p.current.suggestedName}
        today={today}
        bridges={p.bridges}
        onSelect={p.onSelectProject}
        onCreate={() => setDialog({ kind: 'create', site: p.current.site, name: newName() })}
        onCreateToday={() => p.onCreateProject(p.current.site, p.current.suggestedName, { auto: true })}
        onRename={() => p.project && setDialog({ kind: 'rename', project: p.project })}
        onDelete={() => {
          if (!p.project) return;
          const n = perProject[p.project.id] ?? 0;
          // Only ask when notes would be lost.
          if (n) setDialog({ kind: 'delete', project: p.project, count: n });
          else p.onDeleteProject(p.project.id);
        }}
        onSetTarget={(cwd, account, pinned) => p.project && p.onSetProjectTarget(p.project.id, cwd, account, pinned)}
      />
      <ProjectDialog
        state={dialog}
        onClose={() => setDialog(null)}
        onCreate={(s, name, moveIds) => {
          p.onCreateProject(s, name, { moveIds });
          if (moveIds) setPicked(new Set());
        }}
        onRename={p.onRenameProject}
        onDelete={p.onDeleteProject}
      />
    </div>
  );

  const bar = (
    <SelectionBar
      active={p.active}
      selectedCount={selected.size}
      blockedReason={p.blockedReason}
      now={p.now}
      onSend={() => {
        p.onSend([...selected]);
        setPicked(new Set());
      }}
      onCopy={() => p.onCopy([...selected])}
      onClear={() => setPicked(new Set())}
      onDismiss={p.onDismissActive}
      onRetry={p.onRetry}
      onReview={p.onReview}
      onOpenSettings={p.onOpenSettings}
    />
  );

  if (drafts.length === 0) {
    const name = p.project?.name ?? p.current.suggestedName;
    return (
      <div className='flex h-full flex-col'>
        {projectBar}
        <EmptyState
          className='my-auto'
          icon={p.live ? <ZapIcon /> : <MousePointerClickIcon />}
          title={p.live ? 'Live mode is on' : 'No notes yet'}
          body={
            <>
              Turn on <span className='text-foreground font-medium'>Annotate</span>, then click an element, select text, or
              Shift-drag a region on the page.
              {p.live ? (
                ' Each note goes to Claude Code the moment you save it; this bar shows how it’s going.'
              ) : name ? (
                <>
                  {' '}
                  Notes go into <span className='text-foreground font-medium'>{name}</span> until you send them.
                </>
              ) : (
                ' Notes stay here until you send them.'
              )}
            </>
          }
        >
          {!p.mode && (
            <Button size='sm' onClick={p.onToggleMode}>
              Start annotating <Kbd className='bg-primary-foreground/15 text-primary-foreground border-transparent'>Alt+Shift+K</Kbd>
            </Button>
          )}
        </EmptyState>
        {p.active && <div className='px-3 pb-3'>{bar}</div>}
      </div>
    );
  }

  return (
    <div className='flex h-full flex-col'>
      {projectBar}

      <div className='flex gap-1 overflow-x-auto px-3 pt-2 pb-0.5'>
        {FILTERS.filter((f) => (f.key !== 'console' && f.key !== 'network') || counts[f.key] > 0).map((f) => (
          <FilterChip key={f.key} active={filter === f.key} count={counts[f.key]} onClick={() => setFilter(f.key)}>
            {f.label}
          </FilterChip>
        ))}
      </div>

      <div className='text-muted-foreground mx-3 mt-2 flex h-4 items-center justify-between text-xs'>
        <span className='tabular-nums'>
          {visible.length} note{visible.length === 1 ? '' : 's'}
          {groups.length > 1 ? ` on ${groups.length} pages` : ''}
        </span>
        <div className='flex items-center gap-3'>
          {selected.size > 0 && (
            <MoveToMenu
              projects={p.projects}
              counts={perProject}
              site={site}
              current={p.project?.id ?? null}
              today={today}
              onMove={(id) => {
                p.onMoveDrafts([...selected], id);
                setPicked(new Set());
              }}
              onMoveToNew={() => setDialog({ kind: 'create', site, name: newName(), moveIds: [...selected] })}
            />
          )}
          <button
            type='button'
            className='hover:text-foreground disabled:opacity-50'
            disabled={visible.length === 0}
            onClick={() => setMany(visible.map((d) => d.id), !allVisibleSelected)}
          >
            {allVisibleSelected ? 'Deselect all' : 'Select all'}
          </button>
        </div>
      </div>

      {allVisibleSelected && hiddenCount > 0 && (
        <div className='bg-muted mx-3 mt-2 rounded-md px-2.5 py-1.5 text-xs'>
          All {visible.length} in this view selected.{' '}
          <button
            type='button'
            className='font-medium underline underline-offset-2'
            onClick={() => setMany(drafts.map((d) => d.id), true)}
          >
            Select all {drafts.length} notes
          </button>
        </div>
      )}

      <div className='mx-3 mt-2 min-h-0 flex-1 overflow-y-auto rounded-lg border'>
        {visible.length === 0 ? (
          <p className='text-muted-foreground p-6 text-center text-xs'>No notes match this filter.</p>
        ) : (
          groups.map(([url, list]) => {
            const ids = list.map((d) => d.id);
            const n = ids.filter((id) => selected.has(id)).length;
            return (
              <section key={url}>
                <header className='bg-muted sticky top-0 z-10 flex items-center gap-2 border-b px-2.5 py-1.5'>
                  <Checkbox
                    checked={n === ids.length}
                    indeterminate={n > 0 && n < ids.length}
                    onCheckedChange={(v) => setMany(ids, !!v)}
                    aria-label='Select all notes on this page'
                  />
                  <div className='min-w-0 flex-1'>
                    <div className='truncate text-xs font-medium'>
                      {list[0]?.pageTitle || pathOf(url)}
                      {url === p.pageUrl && <span className='text-muted-foreground font-normal'> · this page</span>}
                    </div>
                    <div className='text-muted-foreground truncate font-mono text-[10px]'>{pathOf(url)}</div>
                  </div>
                  <span className='text-muted-foreground text-[11px] tabular-nums'>{list.length}</span>
                </header>
                {list.map((d) => (
                  <NoteRow
                    key={d.id}
                    draft={d}
                    selected={selected.has(d.id)}
                    loadShot={p.loadShot}
                    onSelect={(on) => setMany([d.id], on)}
                    onFocus={() => p.onFocus(d.id)}
                    onUpdate={(note, rev) => p.onUpdate(d.id, note, rev)}
                    onDelete={() => p.onDelete([d.id])}
                    onCopy={() => p.onCopy([d.id])}
                  />
                ))}
              </section>
            );
          })
        )}
      </div>

      <div className='px-3 pt-2 pb-3'>{bar}</div>
    </div>
  );
}
