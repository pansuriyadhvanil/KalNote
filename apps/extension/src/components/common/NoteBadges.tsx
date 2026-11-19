import { AppWindowIcon, CornerDownRightIcon, GitCompareArrowsIcon, TriangleAlertIcon } from 'lucide-react';
import type { Annotation } from '@kalnote/shared/schema';
import { cn } from '@/lib/utils';

type Extras = Pick<Annotation, 'logs' | 'reference' | 'styleDiff' | 'frameUrl' | 'followUp'>;

const base = 'inline-flex h-4.5 shrink-0 items-center gap-1 rounded px-1.5 text-[10px] font-medium [&_svg]:size-2.5';

/** One line of tooltip per logged error, the way the composer shows them. */
export function logSummary(logs: NonNullable<Annotation['logs']>): string {
  return logs
    .map((l) => {
      const what = l.kind === 'network' ? `${l.method ?? 'GET'} ${l.url ?? ''} → ${l.status ?? 'failed'}` : l.message;
      return `${l.count > 1 ? `×${l.count} ` : ''}${what}`;
    })
    .join('\n');
}

/** What a note carries besides its text: page errors, a reference to match,
 *  the iframe it was made in, and whether it is a follow-up. Renders nothing
 *  for a plain note. */
export function NoteBadges({ note, className }: { note: Extras; className?: string }) {
  const errors = note.logs?.reduce((n, l) => n + l.count, 0) ?? 0;
  const diffs = Object.keys(note.styleDiff ?? {}).length;
  if (!errors && !note.reference && !note.frameUrl && !note.followUp) return null;
  return (
    <span className={cn('flex flex-wrap items-center gap-1', className)}>
      {note.followUp && (
        <span className={cn(base, 'bg-muted text-foreground')} title={`Follow-up on: ${note.followUp.previousNote}`}>
          <CornerDownRightIcon /> Follow-up
        </span>
      )}
      {errors > 0 && (
        <span className={cn(base, 'bg-destructive/10 text-destructive')} title={logSummary(note.logs!)}>
          <TriangleAlertIcon /> {errors} error{errors === 1 ? '' : 's'}
        </span>
      )}
      {note.reference && (
        <span
          className={cn(base, 'bg-sky-500/12 text-sky-800 dark:text-sky-300')}
          title={`Match ${note.reference.selector ?? note.reference.tag ?? 'element'}${diffs ? ` · ${diffs} style difference${diffs === 1 ? '' : 's'}` : ''}`}
        >
          <GitCompareArrowsIcon /> Match{diffs ? ` · ${diffs}` : ''}
        </span>
      )}
      {note.frameUrl && (
        <span className={cn(base, 'bg-muted text-muted-foreground')} title={`Inside iframe ${note.frameUrl}`}>
          <AppWindowIcon /> iframe
        </span>
      )}
    </span>
  );
}
