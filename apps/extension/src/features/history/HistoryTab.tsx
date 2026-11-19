import { CopyIcon, EllipsisIcon, HistoryIcon, RotateCcwIcon, ScanEyeIcon, Trash2Icon } from 'lucide-react';
import type { HistoryEntry, HistoryStatus } from '@kalnote/shared/messages';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState, KindBadge, Spinner } from '@/components/common/primitives';
import { cn } from '@/lib/utils';

const STATUS: Record<HistoryStatus, { label: string; className: string }> = {
  sending: { label: 'Sending', className: 'bg-muted text-muted-foreground' },
  accepted: { label: 'Waiting', className: 'bg-gold-soft text-foreground' },
  injected: { label: 'In prompt', className: 'bg-gold-soft text-foreground' },
  received: { label: 'Working', className: 'bg-mint-soft text-foreground' },
  done: { label: 'Done', className: 'bg-mint text-on-brand' },
  failed: { label: 'Failed', className: 'bg-destructive/10 text-destructive' },
};

export function relativeTime(iso: string, now = Date.now()) {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function StatusBadge({ status }: { status: HistoryStatus }) {
  const s = STATUS[status];
  return (
    <span className={cn('inline-flex h-4.5 shrink-0 items-center gap-1 rounded px-1.5 text-[10px] font-medium', s.className)}>
      {status === 'sending' && <Spinner className='size-2.5' />}
      {s.label}
    </span>
  );
}

/** "2/3 checked" for a finished batch, or null before any note was reviewed. */
function reviewProgress(h: HistoryEntry): { checked: number; again: number; total: number } | null {
  const ids = new Set(h.annotations.map((a) => a.id));
  const marks = Object.entries(h.review ?? {}).filter(([id]) => ids.has(id));
  if (!marks.length) return null;
  return { checked: marks.length, again: marks.filter(([, v]) => v === 'again').length, total: ids.size };
}

export function HistoryTab({
  history,
  now,
  onCopy,
  onResend,
  onReview,
  onDelete,
}: {
  history: HistoryEntry[];
  now?: number;
  onCopy: (batchId: string) => void;
  onResend: (batchId: string) => void;
  onReview: (batchId: string) => void;
  onDelete: (batchIds: string[]) => void;
}) {
  if (history.length === 0) {
    return (
      <EmptyState
        className='h-full justify-center'
        icon={<HistoryIcon />}
        title='Nothing sent yet'
        body='Batches you send to Claude Code appear here with their delivery status.'
      />
    );
  }

  return (
    <div className='flex h-full flex-col'>
      <div className='text-muted-foreground mx-3 mt-3 flex h-4 items-center justify-between text-xs'>
        <span className='tabular-nums'>
          {history.length} batch{history.length === 1 ? '' : 'es'}
        </span>
        <button type='button' className='hover:text-foreground' onClick={() => onDelete(history.map((h) => h.batchId))}>
          Clear all
        </button>
      </div>
      <div className='mx-3 mt-2 mb-3 min-h-0 flex-1 overflow-y-auto rounded-lg border'>
        {history.map((h) => {
          const kinds = [...new Set(h.annotations.map((a) => a.kind))];
          const progress = reviewProgress(h);
          const reviewable = h.status === 'done' || h.status === 'received';
          return (
            <div key={h.batchId} className='hover:bg-muted/50 flex items-start gap-2.5 border-b px-2.5 py-2.5 last:border-0'>
              <div className='min-w-0 flex-1'>
                <div className='flex min-w-0 items-center gap-1.5'>
                  <StatusBadge status={h.status} />
                  <span className='truncate font-mono text-[11px] font-medium'>{h.project || '—'}</span>
                  <span className='text-muted-foreground ml-auto shrink-0 text-[11px]'>{relativeTime(h.submittedAt, now)}</span>
                </div>
                {h.projectName && (
                  <p className='text-muted-foreground mt-1 truncate text-[11px]' title={h.projectName}>
                    {h.projectName}
                  </p>
                )}
                <p className='mt-1 line-clamp-2 text-sm leading-snug'>
                  {h.summary ?? h.annotations[0]?.note}
                  {!h.summary && h.annotations.length > 1 && (
                    <span className='text-muted-foreground'> +{h.annotations.length - 1} more</span>
                  )}
                </p>
                {h.status === 'failed' && h.error && <p className='text-destructive mt-1 text-xs'>{h.error}</p>}
                <div className='mt-1.5 flex items-center gap-1'>
                  {kinds.map((k) => (
                    <KindBadge key={k} kind={k} />
                  ))}
                  <span className='text-muted-foreground ml-1 text-[11px] tabular-nums'>
                    {h.annotations.length} note{h.annotations.length === 1 ? '' : 's'}
                  </span>
                  {progress ? (
                    <button
                      type='button'
                      onClick={() => onReview(h.batchId)}
                      className={cn(
                        'ml-auto rounded px-1.5 text-[10px] font-medium tabular-nums',
                        progress.again ? 'bg-gold-soft' : progress.checked === progress.total ? 'bg-mint-soft' : 'bg-muted',
                      )}
                      title='Open the review'
                    >
                      {progress.checked}/{progress.total} checked{progress.again ? ` · ${progress.again} sent back` : ''}
                    </button>
                  ) : (
                    h.status === 'done' && (
                      <Button variant='link' size='xs' className='ml-auto h-auto px-0 text-[11px]' onClick={() => onReview(h.batchId)}>
                        Review
                      </Button>
                    )
                  )}
                </div>
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={<Button variant='ghost' size='icon-xs' aria-label='Batch actions' className='-mr-1' />}
                >
                  <EllipsisIcon />
                </DropdownMenuTrigger>
                <DropdownMenuContent align='end' className='w-44'>
                  {reviewable && (
                    <DropdownMenuItem onClick={() => onReview(h.batchId)}>
                      <ScanEyeIcon /> Review changes
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={() => onCopy(h.batchId)}>
                    <CopyIcon /> Copy as Markdown
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onResend(h.batchId)}>
                    <RotateCcwIcon /> Send again
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant='destructive' onClick={() => onDelete([h.batchId])}>
                    <Trash2Icon /> Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        })}
      </div>
    </div>
  );
}
