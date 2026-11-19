import { useEffect, useState } from 'react';
import { GitBranchIcon } from 'lucide-react';
import { sessionLabel, type Bridge } from '@kalnote/shared/messages';
import { sessionKeyOf } from '@kalnote/shared/sessions';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

const clock = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '');

/**
 * Several Claude Code sessions run where these notes go (same folder and
 * account): which one gets them. Never guessed. "Remember" pins the choice on
 * the project until that session ends.
 */
export function SessionChooser({
  open,
  sessions,
  count,
  onChoose,
  onClose,
}: {
  open: boolean;
  /** Newest first (pickSession's order). */
  sessions: Bridge[];
  /** Notes about to go, for the title. */
  count: number;
  onChoose: (sessionId: string, remember: boolean) => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [remember, setRemember] = useState(true);
  useEffect(() => {
    if (open) setPicked(sessions[0] ? sessionKeyOf(sessions[0]) : null);
  }, [open, sessions]);

  const where = sessions[0] ? sessionLabel(sessions[0].cwd, sessions[0].account && sessions[0].account !== 'default' ? sessions[0].account : null) : '';
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className='max-w-[calc(100%-2rem)] sm:max-w-sm'>
        <DialogHeader>
          <DialogTitle>Which Claude session?</DialogTitle>
          <DialogDescription>
            {sessions.length} sessions are running in <span className='text-foreground font-mono'>{where}</span>. Send{' '}
            {count === 1 ? 'this note' : `these ${count} notes`} to:
          </DialogDescription>
        </DialogHeader>
        <div role='radiogroup' aria-label='Claude Code session' className='overflow-hidden rounded-lg border'>
          {sessions.map((s) => {
            const key = sessionKeyOf(s);
            const on = picked === key;
            return (
              <button
                key={key}
                type='button'
                role='radio'
                aria-checked={on}
                onClick={() => setPicked(key)}
                className={cn('hover:bg-muted/50 flex w-full items-center gap-2.5 border-b px-3 py-2.5 text-left last:border-0', on && 'bg-muted')}
              >
                <span className={cn('flex size-4 shrink-0 items-center justify-center rounded-full border', on && 'border-foreground')} aria-hidden>
                  {on && <span className='bg-foreground size-2 rounded-full' />}
                </span>
                <span className='min-w-0 flex-1'>
                  <span className='flex items-center gap-1.5 text-xs font-medium'>
                    {s.branch ? (
                      <>
                        <GitBranchIcon className='size-3 shrink-0' />
                        <span className='truncate font-mono'>{s.branch}</span>
                      </>
                    ) : (
                      <span className='truncate font-mono'>{s.project}</span>
                    )}
                    {s.channelConfirmed && <span className='bg-mint-soft rounded px-1 text-[10px]'>channel</span>}
                  </span>
                  <span className='text-muted-foreground block truncate text-[11px]'>
                    {s.startedAt ? `Started ${clock(s.startedAt)}` : `Port ${s.port}`}
                    {s.account && s.account !== 'default' ? ` · ${s.account}` : ''}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
        <label className='flex items-center gap-2 text-xs'>
          <Checkbox checked={remember} onCheckedChange={(v) => setRemember(!!v)} />
          Remember for this project while it runs
        </label>
        <DialogFooter className='flex-col sm:flex-row-reverse sm:justify-start'>
          <Button disabled={!picked} onClick={() => picked && onChoose(picked, remember)}>
            Send
          </Button>
          <Button variant='outline' onClick={onClose}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
