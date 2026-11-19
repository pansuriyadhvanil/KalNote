import { ChevronDownIcon, EllipsisIcon, FolderIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import type { NoteProject } from '@pagenote/shared/messages';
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
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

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
 * or delete it.
 */
export function ProjectPicker({
  projects,
  counts,
  value,
  site,
  suggestedName,
  today,
  onSelect,
  onCreate,
  onCreateToday,
  onRename,
  onDelete,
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
  onSelect: (id: string) => void;
  onCreate: () => void;
  /** Make today's automatic project for this site (it doesn't exist yet). */
  onCreateToday: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const groups = projectGroups(projects, site, counts);
  const todayMissing = !!site && !projects.some((p) => p.auto && p.site === site && p.day === today);
  const label = value?.name ?? (site ? suggestedName : 'Choose a project');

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
