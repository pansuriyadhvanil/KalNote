import type { Bridge } from '@kalnote/shared/messages';
import { cn } from '@/lib/utils';

/** `session_offline`: the viewed project has its own Claude Code session and it isn't running. */
/** `ambiguous`: several sessions run where the notes go; Send asks which. */
export type BridgeState = 'scanning' | 'online' | 'offline' | 'bad_token' | 'no_token' | 'choose' | 'session_offline' | 'ambiguous';

const LABEL: Record<BridgeState, string> = {
  scanning: 'Looking for Claude Code…',
  online: 'Connected',
  offline: 'Claude Code offline',
  bad_token: 'Token rejected',
  no_token: 'Not paired',
  choose: 'Choose a session',
  session_offline: 'Session not running',
  ambiguous: 'Several sessions',
};

const DOT: Record<BridgeState, string> = {
  scanning: 'bg-gold animate-pulse',
  online: 'bg-mint ring-2 ring-mint/30',
  offline: 'bg-muted-foreground/50',
  bad_token: 'bg-destructive',
  no_token: 'bg-gold',
  choose: 'bg-gold',
  session_offline: 'bg-muted-foreground/50',
  ambiguous: 'bg-mint ring-2 ring-mint/30',
};

/** Header pill: connection dot + target session. Clicking opens Settings. */
export function BridgeStatus({
  state,
  bridge,
  onClick,
}: {
  state: BridgeState;
  bridge?: Bridge | null;
  onClick?: () => void;
}) {
  const account = bridge?.account && bridge.account !== 'default' ? ` · ${bridge.account}` : '';
  const label = state === 'online' && bridge ? `${bridge.project}${account}` : LABEL[state];
  const title =
    state === 'online' && bridge
      ? `${bridge.cwd} · port ${bridge.port}${bridge.channelConfirmed ? ' · channel confirmed' : ''}`
      : LABEL[state];
  return (
    <button
      type='button'
      onClick={onClick}
      title={title}
      className='hover:bg-accent text-muted-foreground hover:text-foreground flex max-w-[55%] min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors'
    >
      <span className={cn('size-2 shrink-0 rounded-full', DOT[state])} aria-hidden />
      <span className={cn('truncate', state === 'online' && 'text-foreground font-mono')}>{label}</span>
    </button>
  );
}
