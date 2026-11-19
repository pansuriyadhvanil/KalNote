import { AlertTriangleIcon, PlugZapIcon, KeyRoundIcon, FolderSearchIcon } from 'lucide-react';
import type { ErrorKind } from '@pagenote/shared/messages';
import { Button } from '@/components/ui/button';
import { EmptyState } from './primitives';

export const LAUNCH_COMMAND = 'claude --dangerously-load-development-channels server:pagenote';

/**
 * Full-pane message with a recovery action. Everything the panel can't do
 * funnels through here so the user always gets a next step, never a dead-end
 * string (Nivrity pattern: the error `kind` picks the screen).
 */
export function Notice({
  kind,
  message,
  onRetry,
  onOpenSettings,
}: {
  kind: ErrorKind;
  message?: string;
  onRetry?: () => void;
  onOpenSettings?: () => void;
}) {
  if (kind === 'bridge_offline') {
    return (
      <EmptyState
        icon={<PlugZapIcon />}
        title='Claude Code isn’t running'
        body={
          <>
            Start it in your project with the PageNote channel:
            <code className='bg-muted text-foreground mt-2 block rounded-md px-2 py-1.5 text-left font-mono text-[10.5px] break-all'>
              {LAUNCH_COMMAND}
            </code>
          </>
        }
      >
        {onRetry && (
          <Button size='sm' variant='outline' onClick={onRetry}>
            Retry
          </Button>
        )}
      </EmptyState>
    );
  }

  if (kind === 'bad_token' || kind === 'no_bridge_selected') {
    const token = kind === 'bad_token';
    return (
      <EmptyState
        icon={token ? <KeyRoundIcon /> : <FolderSearchIcon />}
        title={token ? 'Bridge token doesn’t match' : 'Pick a Claude Code project'}
        body={
          token
            ? 'Paste the token printed by `pagenote init` (or `npm run token`) into Settings.'
            : 'More than one Claude Code session is running. Choose which project receives your notes.'
        }
      >
        {onOpenSettings && (
          <Button size='sm' onClick={onOpenSettings}>
            Open Settings
          </Button>
        )}
      </EmptyState>
    );
  }

  return (
    <EmptyState
      icon={<AlertTriangleIcon />}
      title={kind === 'too_large' ? 'Batch too large' : 'Something went wrong'}
      body={message ?? (kind === 'too_large' ? 'Send fewer notes at once, or turn screenshots off in Settings.' : 'Please try again.')}
    >
      {onRetry && (
        <Button size='sm' variant='outline' onClick={onRetry}>
          Retry
        </Button>
      )}
    </EmptyState>
  );
}
