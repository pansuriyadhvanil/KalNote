import { ChevronDownIcon, EllipsisIcon, FolderIcon, PencilIcon, PlusIcon, SendIcon, Trash2Icon } from 'lucide-react';
import { GitBranchIcon } from 'lucide-react';
import { folderName, sessionLabel, type Bridge, type NoteProject } from '@kalnote/shared/messages';
import { pickSession, sessionKeyOf } from '@kalnote/shared/sessions';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

/** A running session as a menu/radio value: its session id (bridges before 0.4: its port). */
export const sessionKey = sessionKeyOf;

/** What a saved choice (folder + account, maybe pinned) points at now:
 *  the one session, or several (Send asks which), or none running. */
export function chosenSession(bridges: Bridge[], cwd: string | null, account: string | null | undefined, pinned?: string | null) {
  if (!cwd) return { one: null, several: false };
  const r = pickSession(bridges, { cwd, account, pinned });
  return { one: 'ok' in r ? r.ok : null, several: 'ambiguous' in r };
}

/** Whether another running session shares this one's folder and account (then picking it pins it). */
export const hasTwin = (bridges: Bridge[], b: Bridge) =>
  bridges.filter((x) => x.cwd === b.cwd && (x.account ?? 'default') === (b.account ?? 'default')).length > 1;

/** "⎇ main · 10:42": tells two sessions in one folder apart. */
export function SessionMeta({ bridge }: { bridge: Bridge }) {
  const at = bridge.startedAt ? new Date(bridge.startedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '';
  if (!bridge.branch && !at) return null;
  return (
    <span className='text-muted-foreground flex min-w-0 shrink items-center gap-1 text-[10px]'>
      {bridge.branch && (
        <>
          <GitBranchIcon className='size-2.5 shrink-0' />
          <span className='truncate font-mono'>{bridge.branch}</span>
        </>
      )}
      {at && <span className='shrink-0 tabular-nums'>{bridge.branch ? `· ${at}` : at}</span>}
    </span>
  );
}

/** "work" badge, so two sessions in the same folder can be told apart. */
export function AccountBadge({ account }: { account?: string }) {
  if (!account || account === 'default') return null;
  return <span className='bg-muted text-muted-foreground shrink-0 rounded px-1 text-[10px] font-medium'>{account}</span>;
}

const newestFirst = (a: NoteProject, b: NoteProject) => Date.parse(b.createdAt) - Date.parse(a.createdAt);

/** This site's projects first, then other sites' projects that still hold notes. */
export function projectGroups(projects: NoteProject[], site: string, counts: Record<string, number>, exclude?: string) {
  const bySite = new Map<string, NoteProject[]>();
  for (const p of [...projects].sort(newestFirst)) {
    if (p.id === exclude || (p.site !== site && !counts[p.id])) continue;
    bySite.set(p.site, [...(bySite.get(p.site) ?? []), p]);
  }
  return [...bySite.entries()].sort(([a], [b]) => (a === site ? -1 : b === site ? 1 : a.localeCompare(b)));
}

function ProjectItems({ groups, counts, today }: { groups: [string, NoteProject[]][]; counts: Record<string, number>; today: string }) {
  return groups.map(([site, list], i) => (
    <DropdownMenuGroup key={site}>
      {i > 0 && <DropdownMenuSeparator />}
      <DropdownMenuLabel className='truncate'>{site || 'Other'}</DropdownMenuLabel>
      {list.map((p) => (
        <DropdownMenuRadioItem key={p.id} value={p.id} className='gap-2'>
          <span className='min-w-0 flex-1 truncate'>{p.name}</span>
          {p.auto && p.day === today && <span className='bg-mint-soft rounded px-1 text-[10px] font-medium'>today</span>}
          <span className='text-muted-foreground text-[11px] tabular-nums'>{counts[p.id] ?? 0}</span>
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuGroup>
  ));
}

/**
 * The Notes tab's project bar: which project is shown (and receives this
 * site's new notes), a switcher with "+ New project", and a ⋯ menu to rename,
 * pick its Claude Code session, or delete it.
 */
export function ProjectPicker({
  projects,
  counts,
  value,
  site,
  suggestedName,
  today,
  bridges,
  onSelect,
  onCreate,
  onCreateToday,
  onRename,
  onDelete,
  onSetTarget,
}: {
  projects: NoteProject[];
  /** Unsent notes per project id. */
  counts: Record<string, number>;
  /** The project shown; null when this site's project for today doesn't exist yet. */
  value: NoteProject | null;
  /** Active tab's site ('' on pages that can't be annotated). */
  site: string;
  /** Name today's automatic project will get. */
  suggestedName: string;
  /** Local YYYY-MM-DD. */
  today: string;
  /** Running Claude Code sessions, for "Send notes to". */
  bridges: Bridge[];
  onSelect: (id: string) => void;
  onCreate: () => void;
  /** Make today's automatic project for this site (it doesn't exist yet). */
  onCreateToday: () => void;
  onRename: () => void;
  onDelete: () => void;
  /** `pinned`: one of several sessions in that folder + account. */
  onSetTarget: (cwd: string | null, account: string | null, pinned: string | null) => void;
}) {
  const groups = projectGroups(projects, site, counts);
  const todayMissing = !!site && !projects.some((p) => p.auto && p.site === site && p.day === today);
  const label = value?.name ?? (site ? suggestedName : 'Choose a project');
  const target = value?.targetCwd ?? null;
  const targetAccount = value?.targetAccount ?? null;
  const { one: running, several } = chosenSession(bridges, target, targetAccount, value?.pinnedSession);
  const pinned = !!(running && value?.pinnedSession && sessionKey(running) === value.pinnedSession);

  return (
    <div className='flex items-center gap-1'>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant='outline' size='sm' className='h-8 min-w-0 flex-1 justify-start gap-1.5 px-2 font-normal' />}
        >
          <FolderIcon className='text-muted-foreground' />
          <span className='min-w-0 flex-1 truncate text-left text-xs font-medium'>{label}</span>
          {value?.auto && value.day === today && (
            <span className='bg-mint-soft rounded px-1 text-[10px] font-medium'>today</span>
          )}
          {!value && site && <span className='text-muted-foreground text-[10px]'>new</span>}
          {target && (
            <span className='text-muted-foreground max-w-[30%] truncate font-mono text-[10px]' title={target}>
              → {sessionLabel(target, targetAccount)}
            </span>
          )}
          <ChevronDownIcon className='text-muted-foreground' />
        </DropdownMenuTrigger>
        <DropdownMenuContent align='start' className='max-h-80 w-(--anchor-width) min-w-64'>
          <DropdownMenuRadioGroup value={value?.id ?? ''} onValueChange={(v) => onSelect(String(v))}>
            <ProjectItems groups={groups} counts={counts} today={today} />
          </DropdownMenuRadioGroup>
          {todayMissing && (
            <DropdownMenuItem onClick={onCreateToday}>
              <FolderIcon /> <span className='truncate'>{suggestedName}</span>
            </DropdownMenuItem>
          )}
          {(groups.length > 0 || todayMissing) && <DropdownMenuSeparator />}
          <DropdownMenuItem disabled={!site} onClick={onCreate}>
            <PlusIcon /> New project{site ? ` for ${site}` : ''}…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant='ghost' size='icon-sm' aria-label='Project actions' disabled={!value} />}
        >
          <EllipsisIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align='end' className='w-56'>
          <DropdownMenuItem onClick={onRename}>
            <PencilIcon /> Rename…
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <SendIcon /> Send notes to
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className='w-64'>
              <DropdownMenuRadioGroup
                value={!target ? '' : running && (pinned || !hasTwin(bridges, running)) ? sessionKey(running) : several ? 'several' : 'missing'}
                onValueChange={(v) => {
                  if (v === 'missing' || v === 'several') return;
                  const b = bridges.find((x) => sessionKey(x) === v);
                  // One of two sessions in the same folder: stick to that one.
                  onSetTarget(b?.cwd ?? null, b ? (b.account ?? 'default') : null, b && hasTwin(bridges, b) ? sessionKey(b) : null);
                }}
              >
                <DropdownMenuRadioItem value=''>Default session (Settings)</DropdownMenuRadioItem>
                {bridges.map((b) => (
                  <DropdownMenuRadioItem key={sessionKey(b)} value={sessionKey(b)} title={`${b.cwd} · port ${b.port}`}>
                    <span className='flex min-w-0 flex-1 flex-col'>
                      <span className='truncate font-mono text-xs'>{b.project}</span>
                      <SessionMeta bridge={b} />
                    </span>
                    <AccountBadge account={b.account} />
                  </DropdownMenuRadioItem>
                ))}
                {target && several && (
                  <DropdownMenuRadioItem value='several' title={target}>
                    <span className='min-w-0 flex-1 truncate font-mono text-xs'>{sessionLabel(target, targetAccount)}</span>
                    <span className='text-muted-foreground text-[10px]'>any · asks on send</span>
                  </DropdownMenuRadioItem>
                )}
                {target && !running && !several && (
                  <DropdownMenuRadioItem value='missing' title={target}>
                    <span className={cn('min-w-0 flex-1 truncate font-mono text-xs')}>{sessionLabel(target, targetAccount)}</span>
                    <span className='text-muted-foreground text-[10px]'>not running</span>
                  </DropdownMenuRadioItem>
                )}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant='destructive' onClick={onDelete}>
            <Trash2Icon /> Delete project…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** "Move to…" for selected notes: every other project, plus a new one. */
export function MoveToMenu({
  projects,
  counts,
  site,
  current,
  today,
  onMove,
  onMoveToNew,
}: {
  projects: NoteProject[];
  counts: Record<string, number>;
  site: string;
  /** The project the notes are in now (not offered). */
  current: string | null;
  today: string;
  onMove: (projectId: string) => void;
  onMoveToNew: () => void;
}) {
  const groups = projectGroups(projects, site, counts, current ?? undefined);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className='hover:text-foreground flex items-center gap-0.5'>
        Move to <ChevronDownIcon className='size-3' />
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end' className='max-h-80 w-64'>
        <DropdownMenuRadioGroup value='' onValueChange={(v) => onMove(String(v))}>
          <ProjectItems groups={groups} counts={counts} today={today} />
        </DropdownMenuRadioGroup>
        {groups.length > 0 && <DropdownMenuSeparator />}
        <DropdownMenuItem onClick={onMoveToNew}>
          <PlusIcon /> New project…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
