import { CircleCheckIcon, ScanEyeIcon, SendIcon, TriangleAlertIcon, XIcon } from 'lucide-react';
import type { HistoryEntry } from '@kalnote/shared/messages';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { CopyButton } from './CopyButton';
import { BarShell, LoadingButton, Spinner } from './primitives';

/** After this long with no ack, explain the hook fallback. */
export const WAIT_HINT_MS = 20_000;

/**
 * Pinned above the panel's bottom edge, and the panel's only "toast". It tracks
 * one batch from Send to Claude's acknowledgement. It never claims Claude has
 * the batch on the bridge's 202 alone; only the ack tool moves it past
 * "waiting".
 */
export function SelectionBar({
  active,
  selectedCount,
  blockedReason,
  now = Date.now(),
  onSend,
  onCopy,
  onClear,
  onDismiss,
  onRetry,
  onReview,
  onOpenSettings,
}: {
  active: HistoryEntry | null;
  selectedCount: number;
  /** Why Send is disabled (bridge offline, no token…), or null when it can send. */
  blockedReason: string | null;
  now?: number;
  onSend: () => void;
  /** Copy the selection as Markdown. Works even when Claude Code is offline. */
  onCopy: () => Promise<void> | void;
  onClear: () => void;
  onDismiss: () => void;
  onRetry: (batchId: string) => void;
  /** Open Review for a finished batch: before/after crops, and follow-ups. */
  onReview: (batchId: string) => void;
  onOpenSettings: () => void;
}) {
  // A fresh selection takes the bar back (except mid-send); the earlier batch
  // keeps tracking in History.
  if (active && (selectedCount === 0 || active.status === 'sending')) {
    const n = active.annotations.length;
    const notes = `${n} note${n === 1 ? '' : 's'}`;

    switch (active.status) {
      case 'sending':
        return (
          <BarShell>
            <Spinner className='text-muted-foreground shrink-0' />
            <span className='flex-1 text-xs font-medium'>Sending {notes} to {active.project || 'Claude Code'}…</span>
          </BarShell>
        );

      case 'accepted':
      case 'injected': {
        const waitedLong = now - Date.parse(active.submittedAt) > WAIT_HINT_MS;
        return (
          <BarShell className='items-start'>
            <span className='bg-gold mt-1.5 size-2 shrink-0 animate-pulse rounded-full' aria-hidden />
            <div className='min-w-0 flex-1 text-xs'>
              <div className='font-medium'>
                {active.status === 'injected' ? 'Attached to your prompt' : 'Delivered to the bridge'} · waiting for Claude
              </div>
              <div className='text-muted-foreground mt-0.5 leading-relaxed'>
                {active.status === 'injected'
                  ? `${notes} went into ${active.project} with your last prompt.`
                  : waitedLong
                    ? 'No reply yet. If channels are off in that session, the notes attach to your next prompt in Claude Code.'
                    : `${notes} queued for ${active.project}.`}
              </div>
            </div>
            <DismissButton onClick={onDismiss} />
          </BarShell>
        );
      }

      case 'received':
        return (
          <BarShell>
            <span className='bg-mint ring-mint/30 size-2 shrink-0 rounded-full ring-2' aria-hidden />
            <span className='min-w-0 flex-1 truncate text-xs font-medium'>Claude acknowledged · working on {notes}</span>
            <DismissButton onClick={onDismiss} />
          </BarShell>
        );

      case 'done':
        return (
          <BarShell className='flex-col items-stretch gap-2'>
            <div className='flex items-start gap-2'>
              <CircleCheckIcon className='text-foreground mt-px size-4 shrink-0' />
              <div className='min-w-0 flex-1 text-xs'>
                <div className='font-medium'>Claude finished {notes}</div>
                {active.summary && <div className='text-muted-foreground mt-0.5 line-clamp-3 leading-relaxed'>{active.summary}</div>}
              </div>
              <DismissButton onClick={onDismiss} />
            </div>
            {/* Claude saying "done" isn't proof: look at it before moving on. */}
            <Button size='sm' className='w-full text-xs' onClick={() => onReview(active.batchId)}>
              <ScanEyeIcon className='size-3.5' /> Review changes
            </Button>
          </BarShell>
        );

      case 'failed':
        return (
          <BarShell className='items-start'>
            <TriangleAlertIcon className='text-destructive mt-px size-4 shrink-0' />
            <p className='text-destructive min-w-0 flex-1 text-xs leading-relaxed'>{active.error ?? 'Sending failed.'}</p>
            <div className='flex shrink-0 gap-1'>
              {active.errorKind === 'bad_token' || active.errorKind === 'no_bridge_selected' ? (
                <Button size='sm' onClick={onOpenSettings}>
                  Settings
                </Button>
              ) : (
                <Button size='sm' variant='outline' onClick={() => onRetry(active.batchId)}>
                  {active.errorKind === 'ambiguous_session' ? 'Choose session' : 'Retry'}
                </Button>
              )}
              <DismissButton onClick={onDismiss} />
            </div>
          </BarShell>
        );
    }
  }

  if (selectedCount === 0) return null;

  return (
    <div className='space-y-1.5'>
      <BarShell className='gap-1.5'>
        <span className='pl-1 text-xs font-medium whitespace-nowrap tabular-nums'>{selectedCount} selected</span>
        <Button variant='ghost' size='icon-xs' onClick={onClear} aria-label='Clear selection' title='Clear selection'>
          <XIcon />
        </Button>
        <Separator orientation='vertical' className='mx-0.5 h-5' />
        <CopyButton
          variant='outline'
          size='sm'
          className='ml-auto text-xs'
          label='Copy'
          title={`Copy ${selectedCount} note${selectedCount === 1 ? '' : 's'} as Markdown`}
          onCopy={onCopy}
        />
        <LoadingButton
          size='sm'
          className='text-xs'
          disabled={!!blockedReason}
          onClick={onSend}
          title={blockedReason ?? 'Send to Claude Code'}
        >
          <SendIcon className='size-3.5' /> Send to Claude
        </LoadingButton>
      </BarShell>
      {blockedReason && (
        <button
          type='button'
          onClick={onOpenSettings}
          className='text-muted-foreground hover:text-foreground block w-full text-center text-[11px] underline-offset-2 hover:underline'
        >
          {blockedReason}
        </button>
      )}
    </div>
  );
}

function DismissButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant='ghost' size='icon-sm' className='-my-1 shrink-0' onClick={onClick} aria-label='Dismiss'>
      <XIcon />
    </Button>
  );
}
