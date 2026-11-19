import type { ReactNode } from 'react';
import { EyeIcon, EyeOffIcon } from 'lucide-react';
import type { PageRequest } from '@kalnote/shared/messages';
import { toCurl } from '@kalnote/shared/curl';
import { redactRequest } from '@kalnote/shared/redact';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/common/CopyButton';
import { formatBytes, StatusPill } from './parts';

/** JSON shown indented; anything else as it came. */
function pretty(body: string): string {
  const t = body.trim();
  if (!t.startsWith('{') && !t.startsWith('[')) return body;
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return body;
  }
}

function Section({ title, children, empty }: { title: string; children?: ReactNode; empty?: boolean }) {
  return (
    <section className='space-y-1'>
      <h3 className='text-muted-foreground text-[10px] font-semibold tracking-wide uppercase'>{title}</h3>
      {empty ? <p className='text-muted-foreground text-xs'>None</p> : children}
    </section>
  );
}

function Headers({ headers }: { headers?: Record<string, string> }) {
  const rows = Object.entries(headers ?? {});
  if (!rows.length) return <p className='text-muted-foreground text-xs'>None</p>;
  return (
    <dl className='bg-muted grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-2 gap-y-0.5 rounded-md p-2 font-mono text-[10.5px]'>
      {rows.map(([k, v]) => (
        <div key={k} className='contents'>
          <dt className='text-muted-foreground truncate'>{k}</dt>
          <dd className='break-all'>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Body({ text, truncated }: { text?: string; truncated?: boolean }) {
  if (!text) return <p className='text-muted-foreground text-xs'>None</p>;
  return (
    <>
      <pre className='bg-muted max-h-56 overflow-auto rounded-md p-2 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap break-all'>{pretty(text)}</pre>
      {truncated && <p className='text-muted-foreground text-[10.5px]'>Cut at 50 KB.</p>}
    </>
  );
}

/**
 * One request in full: what went out, what came back, and a replay. Secrets
 * (auth headers, cookies, token-looking fields) show as <redacted> until
 * "Show values"; what you send to Claude follows the same switch.
 */
export function NetworkDetail({
  entry,
  revealed,
  onReveal,
  onClose,
}: {
  entry: PageRequest | null;
  revealed: boolean;
  onReveal: (on: boolean) => void;
  onClose: () => void;
}) {
  const shown = entry ? (revealed ? entry : redactRequest(entry)) : null;
  return (
    <Dialog open={!!entry} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className='max-h-[90vh] max-w-[calc(100%-1rem)] gap-3 overflow-y-auto p-3'>
        {shown && (
          <>
            <DialogHeader className='gap-1 pr-6'>
              <DialogTitle className='flex min-w-0 items-center gap-1.5 text-sm'>
                <span className='font-mono'>{shown.method}</span>
                <StatusPill entry={shown} />
              </DialogTitle>
              <DialogDescription className='font-mono text-[10.5px] break-all'>{shown.url}</DialogDescription>
              <p className='text-muted-foreground text-[11px]'>
                {shown.type === 'xhr' ? 'XHR' : 'fetch'}
                {shown.durationMs !== undefined && ` · ${shown.durationMs} ms`}
                {shown.size !== undefined && ` · ${formatBytes(shown.size)}`}
                {` · ${new Date(shown.at).toLocaleTimeString()}`}
              </p>
            </DialogHeader>

            <div className='flex flex-wrap items-center gap-1.5'>
              <Button size='xs' variant={revealed ? 'secondary' : 'outline'} onClick={() => onReveal(!revealed)} aria-pressed={revealed}>
                {revealed ? <EyeOffIcon /> : <EyeIcon />} {revealed ? 'Hide values' : 'Show values'}
              </Button>
              <CopyButton variant='outline' size='xs' label='Copy as cURL' title='Copy a curl command that replays this request' onCopy={() => navigator.clipboard.writeText(toCurl(shown))} />
              {shown.responseBody && (
                <CopyButton variant='outline' size='xs' label='Copy response' title='Copy the response body' onCopy={() => navigator.clipboard.writeText(shown.responseBody!)} />
              )}
            </div>
            {!revealed && (
              <p className='text-muted-foreground text-[11px] leading-relaxed'>
                Auth headers, cookies and token-looking values show as &lt;redacted&gt;, and are sent to Claude that way unless you show them.
              </p>
            )}

            {shown.error && (
              <p className='bg-destructive/10 text-destructive rounded-md px-2 py-1.5 text-xs'>{shown.error}</p>
            )}
            <Section title='Request headers'>
              <Headers headers={shown.requestHeaders} />
            </Section>
            <Section title='Request body'>
              <Body text={shown.requestBody} />
            </Section>
            <Section title='Response headers'>
              <Headers headers={shown.responseHeaders} />
            </Section>
            <Section title='Response body'>
              <Body text={shown.responseBody} truncated={shown.truncated} />
            </Section>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
