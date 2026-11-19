import { useEffect, useState, type ReactNode } from 'react';
import {
  CameraIcon,
  ChevronLeftIcon,
  CircleCheckIcon,
  ExternalLinkIcon,
  ImageOffIcon,
  RefreshCwIcon,
  SearchXIcon,
  ThumbsUpIcon,
  Undo2Icon,
} from 'lucide-react';
import {
  afterShotKey,
  isSpatial,
  type Draft,
  type HistoryEntry,
  type HistoryStatus,
  type RecheckResult,
  type ReviewVerdict,
} from '@kalnote/shared/messages';
import { StatusBadge } from '@/features/history/HistoryTab';
import type { PageLogState } from '@/features/page/PageTab';
import { failed } from '@/features/page/parts';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Kbd, KindBadge, LoadingButton, Spinner } from '@/components/common/primitives';
import { NoteBadges } from '@/components/common/NoteBadges';
import type { ShotLoader } from '@/components/common/Thumbnail';
import { locatorHint } from '@/features/notes/NoteRow';
import { cn } from '@/lib/utils';

/** Per-note state the container tracks while the review is open. */
export type CheckState = 'checking' | RecheckResult['status'];

export type ReviewViewProps = {
  entry: HistoryEntry;
  /** The active tab's page (notes on other pages can't be captured until it's opened). */
  pageUrl: string;
  loadShot: ShotLoader;
  /** Last capture attempt per annotation id (absent: never tried this session). */
  checks: Record<string, CheckState>;
  /** Delivery status of the follow-up sent for a note, by annotation id. */
  followUpStatus?: Record<string, HistoryStatus>;
  /** The active tab's console + network, to check console/network notes against. */
  pageLog?: PageLogState;
  onBack: () => void;
  onRecheck: (annId: string) => void;
  onRecheckAll: () => void;
  onVerdict: (annId: string, verdict: ReviewVerdict | null) => void;
  onFollowUp: (annId: string, note: string) => Promise<void>;
  /** Show the note on its page (navigates there first if needed). */
  onShow: (annId: string) => void;
};

/**
 * "Did it work?": every note of a finished batch with how it looked when you
 * wrote it and how it looks now, side by side. You mark each one right, or
 * say what's still wrong and it goes back to Claude as a follow-up with the
 * new crop. Nothing here claims Claude fixed anything; you decide.
 */
export function ReviewView(p: ReviewViewProps) {
  const { entry } = p;
  const total = entry.annotations.length;
  const checked = Object.keys(entry.review ?? {}).filter((id) => entry.annotations.some((a) => a.id === id)).length;
  const onThisPage = entry.annotations.filter((a) => a.pageUrl === p.pageUrl).length;
  const anyChecking = Object.values(p.checks).includes('checking');

  return (
    <div className='flex h-full flex-col'>
      <div className='border-b px-3 pt-2.5 pb-3'>
        <div className='flex items-center gap-1'>
          <Button variant='ghost' size='icon-sm' className='-ml-1.5' onClick={p.onBack} aria-label='Back to notes'>
            <ChevronLeftIcon />
          </Button>
          <h2 className='flex-1 text-sm font-semibold tracking-tight'>Review changes</h2>
          <span className='text-muted-foreground text-xs tabular-nums'>
            {checked} of {total} checked
          </span>
        </div>
        <div className='bg-muted mt-2 h-1 overflow-hidden rounded-full' aria-hidden>
          <div className='bg-mint h-full rounded-full transition-[width]' style={{ width: `${total ? (checked / total) * 100 : 0}%` }} />
        </div>
        {entry.summary && (
          <p className='text-muted-foreground mt-2.5 text-xs leading-relaxed'>
            <span className='text-foreground font-medium'>Claude says:</span> {entry.summary}
          </p>
        )}
        <div className='mt-2.5 flex items-center gap-2'>
          <p className='text-muted-foreground min-w-0 flex-1 text-[11px] leading-snug'>
            {onThisPage
              ? 'After crops are taken from the page as it looks right now.'
              : 'These notes are on another page. Open it to capture how they look now.'}
          </p>
          {onThisPage > 0 && (
            <LoadingButton size='xs' variant='outline' loading={anyChecking} onClick={p.onRecheckAll}>
              <RefreshCwIcon /> Re-capture
            </LoadingButton>
          )}
        </div>
      </div>

      <div className='min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3'>
        {entry.annotations.map((a, i) => (
          <ReviewCard key={a.id} n={i + 1} note={a} {...p} />
        ))}
      </div>
    </div>
  );
}

function ReviewCard({
  n,
  note,
  entry,
  pageUrl,
  loadShot,
  checks,
  followUpStatus,
  pageLog,
  onRecheck,
  onVerdict,
  onFollowUp,
  onShow,
}: ReviewViewProps & { n: number; note: Draft }) {
  const verdict = entry.review?.[note.id] ?? null;
  const followUp = entry.followUps?.[note.id];
  const followStatus = followUpStatus?.[note.id];
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [zoom, setZoom] = useState<'before' | 'after' | null>(null);
  const afterAt = entry.afterShots?.[note.id];
  const afterKey = afterAt ? `${afterShotKey(note.id)}@${afterAt}` : null;
  const check = checks[note.id];
  const here = note.pageUrl === pageUrl;

  const send = async () => {
    const v = text.trim();
    if (!v) return;
    setSending(true);
    try {
      await onFollowUp(note.id, v);
      setWriting(false);
      setText('');
    } finally {
      setSending(false);
    }
  };

  return (
    <article
      className={cn(
        'rounded-lg border p-2.5 transition-colors',
        verdict === 'ok' && 'border-mint bg-mint-soft/40',
        verdict === 'again' && 'border-gold bg-gold-soft/40',
      )}
    >
      <header className='flex min-w-0 items-center gap-1.5'>
        <span className='bg-foreground text-background flex size-4.5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold tabular-nums'>
          {n}
        </span>
        <KindBadge kind={note.kind} />
        <button
          type='button'
          className='text-muted-foreground hover:text-foreground min-w-0 flex-1 truncate text-left font-mono text-[10.5px]'
          title='Show on page'
          onClick={() => onShow(note.id)}
        >
          {locatorHint(note)}
        </button>
      </header>
      <p className='mt-1.5 line-clamp-3 text-sm leading-snug break-words'>{note.note}</p>
      <NoteBadges note={note} className='mt-1.5' />

      {!isSpatial(note.kind) ? (
        <SinceFix result={sinceFix(note, pageLog, Date.parse(entry.updatedAt) || 0)} onOpen={() => onShow(note.id)} />
      ) : (
      <div className='mt-2.5 grid grid-cols-2 gap-2'>
        <Shot label='Before' shotKey={note.hasShot ? note.id : null} load={loadShot} onZoom={() => setZoom('before')} empty={<Empty icon={<ImageOffIcon />} text='No screenshot' />} />
        <Shot
          label='After'
          shotKey={afterKey}
          load={loadShot}
          onZoom={() => setZoom('after')}
          busy={check === 'checking'}
          empty={
            check === 'checking' ? (
              <Empty icon={<Spinner />} text='Capturing…' />
            ) : !here || check === 'other_page' ? (
              <Empty icon={<ExternalLinkIcon />} text='On another page'>
                <Button size='xs' variant='outline' onClick={() => onShow(note.id)}>
                  Open page
                </Button>
              </Empty>
            ) : check === 'not_found' ? (
              <Empty icon={<SearchXIcon />} text='Not found on the page'>
                <Button size='xs' variant='outline' onClick={() => onRecheck(note.id)}>
                  Try again
                </Button>
              </Empty>
            ) : check === 'locked_page' ? (
              <Empty icon={<ImageOffIcon />} text='Can’t capture this tab' />
            ) : (
              <Empty icon={<CameraIcon />} text='Not captured yet'>
                <Button size='xs' variant='outline' onClick={() => onRecheck(note.id)}>
                  Capture
                </Button>
              </Empty>
            )
          }
        />
      </div>
      )}

      {writing ? (
        <div className='mt-2.5 space-y-1.5'>
          <Textarea
            autoFocus
            rows={3}
            value={text}
            maxLength={4000}
            placeholder='What’s still wrong? Claude gets this, your earlier note and the new crop.'
            className='min-h-20 text-sm'
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send();
              if (e.key === 'Escape') setWriting(false);
            }}
          />
          <div className='flex items-center gap-1.5'>
            <LoadingButton size='xs' loading={sending} disabled={!text.trim()} onClick={() => void send()}>
              Send follow-up
            </LoadingButton>
            <Button size='xs' variant='ghost' onClick={() => setWriting(false)}>
              Cancel
            </Button>
            <span className='text-muted-foreground ml-auto flex items-center gap-1 text-[10px]'>
              <Kbd>Ctrl</Kbd>
              <Kbd>Enter</Kbd>
            </span>
          </div>
        </div>
      ) : verdict === 'ok' ? (
        <div className='mt-2.5 flex items-center gap-1.5 text-xs font-medium'>
          <CircleCheckIcon className='size-3.5' /> Looks right
          <Button size='xs' variant='ghost' className='text-muted-foreground ml-auto' onClick={() => onVerdict(note.id, null)}>
            Undo
          </Button>
        </div>
      ) : verdict === 'again' && followUp ? (
        <div className='mt-2.5 flex items-center gap-1.5 text-xs font-medium'>
          <Undo2Icon className='size-3.5 shrink-0' />
          <span className='min-w-0 truncate'>{followStatus === 'failed' ? 'Follow-up didn’t send' : 'Follow-up sent'}</span>
          {followStatus && <StatusBadge status={followStatus} />}
          <Button size='xs' variant='ghost' className='text-muted-foreground ml-auto' onClick={() => setWriting(true)}>
            {followStatus === 'failed' ? 'Try again' : 'Send another'}
          </Button>
        </div>
      ) : (
        <div className='mt-2.5 grid grid-cols-2 gap-2'>
          <Button size='sm' variant='outline' onClick={() => onVerdict(note.id, 'ok')}>
            <ThumbsUpIcon /> Looks right
          </Button>
          <Button size='sm' variant='outline' onClick={() => setWriting(true)}>
            <Undo2Icon /> Still wrong
          </Button>
        </div>
      )}

      <Dialog open={!!zoom} onOpenChange={(open) => !open && setZoom(null)}>
        <DialogContent className='max-w-[calc(100%-1.5rem)] gap-3 p-3'>
          <DialogTitle className='text-sm'>
            Note {n} · {zoom === 'after' ? 'after' : 'before'}
          </DialogTitle>
          <div className='bg-muted grid grid-cols-2 rounded-lg p-[3px]' role='radiogroup' aria-label='Which crop'>
            {(['before', 'after'] as const).map((v) => (
              <button
                key={v}
                type='button'
                role='radio'
                aria-checked={zoom === v}
                disabled={v === 'after' && !afterKey}
                onClick={() => setZoom(v)}
                className={cn(
                  'text-muted-foreground rounded-md py-1 text-xs font-medium capitalize disabled:opacity-40',
                  zoom === v && 'bg-background text-foreground shadow-sm',
                )}
              >
                {v}
              </button>
            ))}
          </div>
          <BigShot shotKey={zoom === 'after' ? afterKey : note.hasShot ? note.id : null} load={loadShot} />
        </DialogContent>
      </Dialog>
    </article>
  );
}

function useShot(shotKey: string | null, load: ShotLoader) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    setSrc(null);
    if (!shotKey) return;
    let live = true;
    void load(shotKey)
      .then((url) => live && setSrc(url))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [shotKey, load]);
  return src;
}

function Shot({
  label,
  shotKey,
  load,
  empty,
  busy,
  onZoom,
}: {
  label: string;
  shotKey: string | null;
  load: ShotLoader;
  empty: ReactNode;
  busy?: boolean;
  onZoom: () => void;
}) {
  const src = useShot(shotKey, load);
  return (
    <figure className='min-w-0'>
      <figcaption className='text-muted-foreground mb-1 text-[10px] font-semibold tracking-wide uppercase'>{label}</figcaption>
      <div className='bg-muted relative flex h-24 items-center justify-center overflow-hidden rounded-md border'>
        {src ? (
          <button type='button' className='size-full cursor-zoom-in' onClick={onZoom} aria-label={`Enlarge the ${label.toLowerCase()} crop`}>
            <img src={src} alt='' className={cn('size-full object-contain', busy && 'opacity-40')} draggable={false} />
          </button>
        ) : (
          empty
        )}
        {src && busy && <Spinner className='absolute' />}
      </div>
    </figure>
  );
}

function BigShot({ shotKey, load }: { shotKey: string | null; load: ShotLoader }) {
  const src = useShot(shotKey, load);
  return (
    <div className='bg-muted flex max-h-[70vh] min-h-32 items-center justify-center overflow-auto rounded-md border'>
      {src ? <img src={src} alt='' className='max-w-full' draggable={false} /> : <Empty icon={<ImageOffIcon />} text='No crop' />}
    </div>
  );
}

function Empty({ icon, text, children }: { icon: ReactNode; text: string; children?: ReactNode }) {
  return (
    <div className='text-muted-foreground flex flex-col items-center gap-1.5 px-1 text-center text-[10.5px] [&_svg]:size-3.5'>
      {icon}
      <span>{text}</span>
      {children}
    </div>
  );
}

type FixCheck = { tone: 'ok' | 'bad' | 'idle'; text: string };

/**
 * A console/network note after Claude's fix, from what the page did since:
 * the newest same request (method + path) and whether it still fails, or
 * whether the same message came back. Nothing since: use the page first.
 */
export function sinceFix(note: Draft, log: PageLogState | undefined, since: number): FixCheck {
  if (!log || log.status !== 'ok') {
    return { tone: 'idle', text: log?.status === 'no_recorder' ? 'Reload the page to check this.' : 'Open the page this came from to check it.' };
  }
  const time = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  if (note.network) {
    const want = note.network;
    const key = (url: string) => {
      try {
        const u = new URL(url);
        return u.origin + u.pathname;
      } catch {
        return url.split(/[?#]/)[0] ?? url;
      }
    };
    const same = log.network.filter((r) => r.id > 0 && !r.pending && r.at > since && r.method === want.method && key(r.url) === key(want.url));
    const last = same[same.length - 1];
    if (!last) return { tone: 'idle', text: `${want.method} ${key(want.url).replace(/^https?:\/\/[^/]+/, '')} hasn’t run since Claude finished. Use the page to trigger it.` };
    if (failed(last)) return { tone: 'bad', text: `Still ${last.error ? 'failing' : last.status}${last.statusText ? ` ${last.statusText}` : ''} · ${time(last.at)}` };
    return { tone: 'ok', text: `Now ${last.status}${last.statusText ? ` ${last.statusText}` : ''} · ${time(last.at)}` };
  }
  if (note.console) {
    const want = note.console;
    const n = log.console.filter((c) => c.id > 0 && c.at > since && c.level === want.level && c.message === want.message).length;
    return n ? { tone: 'bad', text: `Seen ×${n} since Claude finished` } : { tone: 'ok', text: 'Not seen since Claude finished' };
  }
  return { tone: 'idle', text: '' };
}

function SinceFix({ result, onOpen }: { result: FixCheck; onOpen: () => void }) {
  return (
    <div
      className={cn(
        'mt-2.5 flex items-center gap-2 rounded-md border px-2.5 py-2 text-xs',
        result.tone === 'ok' && 'border-mint bg-mint-soft/50',
        result.tone === 'bad' && 'border-destructive/40 bg-destructive/5 text-destructive',
      )}
    >
      <span className='min-w-0 flex-1'>
        <span className='text-muted-foreground block text-[10px] font-semibold tracking-wide uppercase'>Since Claude’s fix</span>
        {result.text}
      </span>
      <Button size='xs' variant='outline' onClick={onOpen}>
        Page tab
      </Button>
    </div>
  );
}
