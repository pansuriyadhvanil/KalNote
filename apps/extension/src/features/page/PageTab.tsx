import { useMemo, useState, type ReactNode } from 'react';
import {
  CircleXIcon,
  EraserIcon,
  InfoIcon,
  ListPlusIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  SearchIcon,
  SendIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import type { PageConsole, PageItem, PageRequest } from '@kalnote/shared/messages';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { BarShell, EmptyState, FilterChip, LoadingButton } from '@/components/common/primitives';
import { cn } from '@/lib/utils';
import { NetworkDetail } from './NetworkDetail';
import { clock, failed, formatBytes, shortUrl, StatusPill } from './parts';

export type PageView = 'console' | 'network';

/** What the panel has gathered from the active tab (newest last). Entries with
 *  a negative id are "page reloaded" markers (Keep across reloads). */
export type PageLogState = {
  status: 'loading' | 'ok' | 'no_recorder' | 'locked';
  /** false: only errors are recorded (Settings → Console & network). */
  capture: boolean;
  console: PageConsole[];
  network: PageRequest[];
};

export type PageTabProps = {
  log: PageLogState;
  pageOrigin?: string;
  paused: boolean;
  preserve: boolean;
  onPause: (paused: boolean) => void;
  onPreserve: (keep: boolean) => void;
  onClear: () => void;
  /** Why Send can't go now (no session…), or null. Add to notes always works. */
  blockedReason: string | null;
  onSend: (items: PageItem[], note: string) => void;
  onAdd: (items: PageItem[], note: string) => void;
  onOpenSettings: () => void;
  /** The batch bar (sending / waiting / done), shown while nothing is selected. */
  tracking?: ReactNode;
  /** Fixtures only. */
  initialView?: PageView;
  initialSelected?: number[];
  initialDetail?: number;
};

type ConsoleGroup = { first: PageConsole; count: number; ids: number[] };

/** Repeats in a row fold into one line with a count, like DevTools. */
function groupConsole(list: PageConsole[]): ConsoleGroup[] {
  const out: ConsoleGroup[] = [];
  for (const c of list) {
    const prev = out[out.length - 1];
    if (prev && c.id > 0 && prev.first.id > 0 && prev.first.level === c.level && prev.first.message === c.message && prev.first.origin === c.origin) {
      prev.count++;
      prev.ids.push(c.id);
    } else out.push({ first: c, count: 1, ids: [c.id] });
  }
  return out;
}

type LevelFilter = 'errors' | 'warnings' | 'logs';
const levelOf = (l: PageConsole['level']): LevelFilter => (l === 'error' ? 'errors' : l === 'warn' ? 'warnings' : 'logs');
type NetFilter = 'failed' | 'fetch' | 'xhr';

/**
 * The page's console and network, as KalNote recorded them in this tab (in
 * memory only). Pick what matters and send it to Claude Code, alone or added
 * to the project's notes to go with UI notes. Pure view: the panel feeds it.
 */
export function PageTab(p: PageTabProps) {
  const [view, setView] = useState<PageView>(p.initialView ?? 'console');
  const [levels, setLevels] = useState<Set<LevelFilter>>(() => new Set(['errors', 'warnings', 'logs']));
  const [net, setNet] = useState<Set<NetFilter>>(() => new Set());
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Set<number>>(() => new Set(p.initialSelected));
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const [detail, setDetail] = useState<number | null>(p.initialDetail ?? null);
  const [revealed, setRevealed] = useState<Set<number>>(() => new Set());
  const [note, setNote] = useState('');

  const q = query.trim().toLowerCase();
  const groups = useMemo(() => {
    const shown = p.log.console.filter((c) => c.id < 0 || (levels.has(levelOf(c.level)) && (!q || c.message.toLowerCase().includes(q) || c.source?.toLowerCase().includes(q))));
    return groupConsole(shown);
  }, [p.log.console, levels, q]);
  const requests = useMemo(
    () =>
      p.log.network.filter((r) => {
        if (r.id < 0) return true;
        if (net.has('failed') && !failed(r)) return false;
        if ((net.has('fetch') || net.has('xhr')) && !net.has(r.type)) return false;
        return !q || r.url.toLowerCase().includes(q) || r.method.toLowerCase() === q;
      }),
    [p.log.network, net, q],
  );

  const counts = useMemo(() => {
    const c = { errors: 0, warnings: 0, logs: 0, failed: 0, fetch: 0, xhr: 0 };
    for (const x of p.log.console) if (x.id > 0) c[levelOf(x.level)]++;
    for (const r of p.log.network) {
      if (r.id < 0) continue;
      c[r.type]++;
      if (failed(r)) c.failed++;
    }
    return c;
  }, [p.log.console, p.log.network]);

  // Selection survives filtering, but only counts what still exists.
  const live = useMemo(() => {
    const ids = new Set<number>();
    for (const g of groupConsole(p.log.console)) if (g.first.id > 0) ids.add(g.first.id);
    for (const r of p.log.network) if (r.id > 0) ids.add(r.id);
    return ids;
  }, [p.log.console, p.log.network]);
  const selected = [...picked].filter((id) => live.has(id));

  const toggle = <T,>(set: Set<T>, v: T) => {
    const next = new Set(set);
    if (next.has(v)) next.delete(v);
    else next.add(v);
    return next;
  };

  const items = (): PageItem[] => {
    const out: PageItem[] = [];
    for (const g of groupConsole(p.log.console)) if (picked.has(g.first.id)) out.push({ kind: 'console', entry: g.first, count: g.count });
    for (const r of p.log.network) if (picked.has(r.id) && !r.pending) out.push({ kind: 'network', entry: r, reveal: revealed.has(r.id) });
    return out;
  };
  const done = () => {
    setPicked(new Set());
    setNote('');
  };

  const detailEntry = detail === null ? null : (p.log.network.find((r) => r.id === detail) ?? null);

  const segmented = (
    <div role='radiogroup' aria-label='Console or network' className='bg-muted grid h-8 grid-cols-2 rounded-lg p-[3px]'>
      {(['console', 'network'] as const).map((v) => (
        <button
          key={v}
          type='button'
          role='radio'
          aria-checked={view === v}
          onClick={() => setView(v)}
          className={cn(
            'text-muted-foreground hover:text-foreground inline-flex items-center justify-center gap-1.5 rounded-md text-xs font-medium capitalize transition-colors',
            view === v && 'bg-background text-foreground shadow-sm dark:bg-input/40',
          )}
        >
          {v}
          <span className='tabular-nums opacity-70'>{v === 'console' ? counts.errors + counts.warnings + counts.logs : counts.fetch + counts.xhr}</span>
          {v === 'console' && counts.errors > 0 && <span className='bg-destructive size-1.5 rounded-full' aria-label={`${counts.errors} errors`} />}
          {v === 'network' && counts.failed > 0 && <span className='bg-destructive size-1.5 rounded-full' aria-label={`${counts.failed} failed`} />}
        </button>
      ))}
    </div>
  );

  if (p.log.status !== 'ok') {
    return (
      <div className='flex h-full flex-col p-3'>
        {segmented}
        <EmptyState
          className='my-auto'
          icon={p.log.status === 'loading' ? <RefreshCwIcon className='animate-spin' /> : <InfoIcon />}
          title={
            p.log.status === 'loading'
              ? 'Connecting to the page…'
              : p.log.status === 'locked'
                ? 'Chrome doesn’t allow recording this page.'
                : 'Reload the page to start recording'
          }
          body={
            p.log.status === 'no_recorder'
              ? 'KalNote records the console and requests from the moment a page loads. This page was open before KalNote was installed or updated.'
              : undefined
          }
        />
      </div>
    );
  }

  const rows = view === 'console' ? groups.length : requests.length;
  return (
    <div className='flex h-full flex-col'>
      <div className='space-y-2 px-3 pt-3'>
        {segmented}
        <div className='flex items-center gap-1.5'>
          <div className='relative min-w-0 flex-1'>
            <SearchIcon className='text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2' />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={view === 'console' ? 'Filter messages' : 'Filter URLs or method'}
              aria-label='Filter'
              className='h-7 pl-7 text-xs'
            />
          </div>
          <Button variant='ghost' size='icon-sm' onClick={() => p.onPause(!p.paused)} aria-pressed={p.paused} title={p.paused ? 'Resume recording view' : 'Pause (keep what’s shown)'}>
            {p.paused ? <PlayIcon /> : <PauseIcon />}
          </Button>
          <Button variant='ghost' size='icon-sm' onClick={p.onClear} title='Clear what’s shown'>
            <EraserIcon />
          </Button>
        </div>
        <div className='flex items-center gap-1 overflow-x-auto pb-0.5'>
          {view === 'console'
            ? (
                [
                  ['errors', 'Errors'],
                  ['warnings', 'Warnings'],
                  ['logs', 'Logs'],
                ] as const
              ).map(([k, label]) => (
                <FilterChip key={k} active={levels.has(k)} count={counts[k]} onClick={() => setLevels((s) => toggle(s, k))}>
                  {label}
                </FilterChip>
              ))
            : (
                [
                  ['failed', 'Failed'],
                  ['fetch', 'Fetch'],
                  ['xhr', 'XHR'],
                ] as const
              ).map(([k, label]) => (
                <FilterChip key={k} active={net.has(k)} count={counts[k]} onClick={() => setNet((s) => toggle(s, k))}>
                  {label}
                </FilterChip>
              ))}
          <label className='text-muted-foreground ml-auto flex shrink-0 items-center gap-1.5 pl-2 text-[11px] whitespace-nowrap'>
            <Checkbox checked={p.preserve} onCheckedChange={(v) => p.onPreserve(!!v)} /> Keep across reloads
          </label>
        </div>
        {!p.log.capture && (
          <p className='bg-muted text-muted-foreground rounded-md px-2.5 py-1.5 text-[11px]'>
            Only errors are recorded.{' '}
            <button type='button' className='text-foreground underline underline-offset-2' onClick={p.onOpenSettings}>
              Record everything
            </button>
          </p>
        )}
        {p.paused && <p className='bg-gold-soft rounded-md px-2.5 py-1.5 text-[11px]'>Paused: new entries are recorded but not shown.</p>}
      </div>

      <div className='mx-3 mt-2 min-h-0 flex-1 overflow-y-auto rounded-lg border'>
        {rows === 0 ? (
          <p className='text-muted-foreground p-6 text-center text-xs'>
            {view === 'console' ? (p.log.console.length ? 'Nothing matches these filters.' : 'Nothing logged on this page yet.') : p.log.network.length ? 'Nothing matches these filters.' : 'No fetch or XHR requests yet.'}
          </p>
        ) : view === 'console' ? (
          groups.map((g) =>
            g.first.id < 0 ? (
              <Marker key={g.first.id} at={g.first.at} />
            ) : (
              <ConsoleRow
                key={g.first.id}
                group={g}
                selected={picked.has(g.first.id)}
                expanded={expanded.has(g.first.id)}
                onSelect={() => setPicked((s) => toggle(s, g.first.id))}
                onExpand={() => setExpanded((s) => toggle(s, g.first.id))}
              />
            ),
          )
        ) : (
          requests.map((r) =>
            r.id < 0 ? (
              <Marker key={r.id} at={r.at} />
            ) : (
              <NetworkRow key={r.id} entry={r} origin={p.pageOrigin} selected={picked.has(r.id)} onSelect={() => setPicked((s) => toggle(s, r.id))} onOpen={() => setDetail(r.id)} />
            ),
          )
        )}
      </div>

      <div className='px-3 pt-2 pb-3'>
        {selected.length > 0 ? (
          <BarShell className='flex-col items-stretch gap-2'>
            <div className='flex items-center gap-1.5'>
              <span className='pl-1 text-xs font-medium tabular-nums'>{selected.length} selected</span>
              <Button variant='ghost' size='icon-xs' onClick={done} aria-label='Clear selection' title='Clear selection'>
                <XIcon />
              </Button>
              <Input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={4000}
                placeholder='What’s wrong? (optional)'
                aria-label='Note for Claude'
                className='h-7 min-w-0 flex-1 text-xs'
              />
            </div>
            <div className='grid grid-cols-2 gap-1.5'>
              <Button
                size='sm'
                variant='outline'
                className='text-xs'
                onClick={() => {
                  p.onAdd(items(), note.trim());
                  done();
                }}
                title='Add to this project’s notes, to send later with other notes'
              >
                <ListPlusIcon className='size-3.5' /> Add to notes
              </Button>
              <LoadingButton
                size='sm'
                className='text-xs'
                disabled={!!p.blockedReason}
                title={p.blockedReason ?? 'Send to Claude Code now'}
                onClick={() => {
                  p.onSend(items(), note.trim());
                  done();
                }}
              >
                <SendIcon className='size-3.5' /> Send to Claude
              </LoadingButton>
            </div>
            {p.blockedReason && <p className='text-muted-foreground text-center text-[11px]'>{p.blockedReason}</p>}
          </BarShell>
        ) : (
          (p.tracking ?? null)
        )}
      </div>

      <NetworkDetail
        entry={detailEntry}
        revealed={detail !== null && revealed.has(detail)}
        onReveal={(on) =>
          detail !== null &&
          setRevealed((s) => {
            const next = new Set(s);
            if (on) next.add(detail);
            else next.delete(detail);
            return next;
          })
        }
        onClose={() => setDetail(null)}
      />
    </div>
  );
}

function Marker({ at }: { at: number }) {
  return (
    <div className='bg-muted/60 text-muted-foreground flex items-center gap-2 border-b px-2.5 py-1 text-[10.5px]'>
      <RefreshCwIcon className='size-3' /> Page reloaded · {clock(at)}
    </div>
  );
}

const LEVEL = {
  error: { icon: CircleXIcon, row: 'bg-destructive/5', text: 'text-destructive' },
  warn: { icon: TriangleAlertIcon, row: 'bg-gold-soft/50', text: 'text-foreground' },
  info: { icon: InfoIcon, row: '', text: 'text-foreground' },
  log: { icon: null, row: '', text: 'text-foreground' },
  debug: { icon: null, row: '', text: 'text-muted-foreground' },
} as const;

function ConsoleRow({
  group,
  selected,
  expanded,
  onSelect,
  onExpand,
}: {
  group: ConsoleGroup;
  selected: boolean;
  expanded: boolean;
  onSelect: () => void;
  onExpand: () => void;
}) {
  const c = group.first;
  const s = LEVEL[c.level];
  const Icon = s.icon;
  return (
    <div data-selected={selected || undefined} className={cn('data-selected:bg-muted flex items-start gap-2 border-b px-2.5 py-1.5 last:border-0', s.row)}>
      <div className='pt-0.5'>
        <Checkbox checked={selected} onCheckedChange={onSelect} aria-label='Select this message' />
      </div>
      <button type='button' className='min-w-0 flex-1 text-left' onClick={onExpand} aria-expanded={expanded}>
        <span className={cn('flex items-start gap-1.5 font-mono text-[11px] leading-snug', s.text)}>
          {Icon ? <Icon className='mt-px size-3 shrink-0' /> : <span className='w-3 shrink-0' />}
          <span className={cn('min-w-0 break-words', !expanded && 'line-clamp-2')}>{c.message}</span>
          {group.count > 1 && <span className='bg-foreground/10 ml-auto shrink-0 rounded-full px-1.5 text-[10px] tabular-nums'>×{group.count}</span>}
        </span>
        <span className='text-muted-foreground mt-0.5 flex min-w-0 gap-1.5 pl-4.5 text-[10px]'>
          <span className='shrink-0 tabular-nums'>{clock(c.at)}</span>
          {c.origin !== 'console' && <span className='shrink-0'>{c.origin === 'uncaught' ? 'uncaught' : 'unhandled rejection'}</span>}
          {c.source && <span className='truncate font-mono'>{c.source}</span>}
        </span>
        {expanded && c.stack && (
          <pre className='bg-muted mt-1 ml-4.5 max-h-40 overflow-auto rounded p-1.5 font-mono text-[10px] leading-relaxed whitespace-pre-wrap'>{c.stack}</pre>
        )}
      </button>
    </div>
  );
}

function NetworkRow({
  entry,
  origin,
  selected,
  onSelect,
  onOpen,
}: {
  entry: PageRequest;
  origin?: string;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
}) {
  return (
    <div
      data-selected={selected || undefined}
      className={cn('data-selected:bg-muted hover:bg-muted/50 flex items-center gap-2 border-b px-2.5 py-1.5 last:border-0', failed(entry) && 'bg-destructive/5')}
    >
      <Checkbox checked={selected} onCheckedChange={onSelect} aria-label='Select this request' disabled={entry.pending} />
      <button type='button' className='flex min-w-0 flex-1 items-center gap-1.5 text-left' onClick={onOpen} title={entry.url}>
        <span className='w-9 shrink-0 font-mono text-[10px] font-semibold'>{entry.method}</span>
        <span className='min-w-0 flex-1 truncate font-mono text-[11px]'>{shortUrl(entry.url, origin)}</span>
        <StatusPill entry={entry} />
        <span className='text-muted-foreground w-12 shrink-0 text-right text-[10px] tabular-nums'>
          {entry.durationMs !== undefined ? `${entry.durationMs} ms` : ''}
        </span>
        <span className='text-muted-foreground hidden w-11 shrink-0 text-right text-[10px] tabular-nums min-[400px]:inline'>
          {entry.size !== undefined ? formatBytes(entry.size) : ''}
        </span>
      </button>
    </div>
  );
}
