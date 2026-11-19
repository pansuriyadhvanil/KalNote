import type { PageRequest } from '@kalnote/shared/messages';
import { Spinner } from '@/components/common/primitives';
import { cn } from '@/lib/utils';

export const failed = (r: Pick<PageRequest, 'status' | 'error'>) => !!r.error || (r.status ?? 0) >= 400;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** "200", "404", "failed", or a spinner while in flight. */
export function StatusPill({ entry }: { entry: Pick<PageRequest, 'status' | 'error' | 'pending'> }) {
  if (entry.pending) return <Spinner className='size-3' />;
  const s = entry.status ?? 0;
  const label = entry.error ? (entry.error === 'aborted' ? 'aborted' : 'failed') : String(s);
  return (
    <span
      className={cn(
        'inline-flex h-4.5 shrink-0 items-center rounded px-1.5 font-mono text-[10px] font-semibold tabular-nums',
        failed(entry) ? 'bg-destructive/10 text-destructive' : s >= 300 ? 'bg-muted text-muted-foreground' : 'bg-mint-soft text-foreground',
      )}
    >
      {label}
    </span>
  );
}

/** The path (plus host when it's another origin), for a one-line row. */
export function shortUrl(url: string, pageOrigin?: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname + u.search;
    return pageOrigin && u.origin === pageOrigin ? path : `${u.host}${path}`;
  } catch {
    return url;
  }
}

export const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
