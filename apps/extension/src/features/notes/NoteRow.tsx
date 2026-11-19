import { useState } from 'react';
import { PencilIcon, Trash2Icon } from 'lucide-react';
import type { Draft } from '@kalnote/shared/messages';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { Kbd, KindBadge } from '@/components/common/primitives';
import { Thumbnail, type ShotLoader } from '@/components/common/Thumbnail';
import { CopyButton } from '@/components/common/CopyButton';
import { NoteBadges } from '@/components/common/NoteBadges';
import { cn } from '@/lib/utils';

/** One-line locator shown under the badge: the most greppable thing we have. */
export function locatorHint(d: Draft): string {
  if (d.kind === 'network' && d.network) {
    const r = d.network;
    let path = r.url;
    try {
      path = new URL(r.url).pathname;
    } catch {
      /* keep as is */
    }
    return `${r.method} ${path} → ${r.error ? 'failed' : (r.status ?? '…')}`;
  }
  if (d.kind === 'console' && d.console) return d.console.message.split('\n')[0]!;
  if (d.kind === 'text' && d.quote) return `“${d.quote}”`;
  if (d.kind === 'region') return `${Math.round(d.rect.w)}×${Math.round(d.rect.h)} region${d.tag ? ` · <${d.tag}>` : ''}`;
  const first = d.findBy ? Object.values(d.findBy)[0] : undefined;
  return first ?? d.selector ?? (d.tag ? `<${d.tag}>` : 'element');
}

export function NoteRow({
  draft,
  selected,
  loadShot,
  onSelect,
  onFocus,
  onUpdate,
  onDelete,
  onCopy,
}: {
  draft: Draft;
  selected: boolean;
  loadShot: ShotLoader;
  onSelect: (on: boolean) => void;
  onFocus: () => void;
  /** `rev`: the note's version when editing began, so an edit made meanwhile in another window isn't overwritten. */
  onUpdate: (note: string, rev?: number) => void;
  onDelete: () => void;
  onCopy: () => Promise<void> | void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(draft.note);
  const [editRev, setEditRev] = useState(draft.rev ?? 0);
  // Start from the latest text (another window may have edited it), and remember which version.
  const startEditing = () => {
    setValue(draft.note);
    setEditRev(draft.rev ?? 0);
    setEditing(true);
  };

  const save = () => {
    const v = value.trim();
    if (v && v !== draft.note) onUpdate(v, editRev);
    setEditing(false);
  };

  return (
    <div
      data-selected={selected || undefined}
      className={cn(
        'group/row data-selected:bg-muted hover:bg-muted/50 relative flex cursor-pointer items-start gap-2.5 border-b px-2.5 py-2.5 transition-colors last:border-0',
        editing && 'cursor-default',
      )}
      onClick={() => !editing && onFocus()}
      title={editing ? undefined : draft.kind === 'console' || draft.kind === 'network' ? 'Open the Page tab' : 'Show on page'}
    >
      <div className='pt-0.5' onClick={(e) => e.stopPropagation()}>
        <Checkbox checked={selected} onCheckedChange={(v) => onSelect(!!v)} aria-label='Select note' />
      </div>
      <Thumbnail id={draft.id} kind={draft.kind} hasShot={draft.hasShot} load={loadShot} />

      <div className='min-w-0 flex-1'>
        <div className='flex min-w-0 items-center gap-1.5'>
          <KindBadge kind={draft.kind} />
          <span className='text-muted-foreground truncate font-mono text-[10.5px]'>{locatorHint(draft)}</span>
        </div>

        {editing ? (
          <div className='mt-1.5 space-y-1.5' onClick={(e) => e.stopPropagation()}>
            <Textarea
              autoFocus
              value={value}
              rows={4}
              className='min-h-24 text-sm'
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save();
                if (e.key === 'Escape') {
                  setValue(draft.note);
                  setEditing(false);
                }
              }}
            />
            <div className='flex items-center gap-1.5'>
              <Button size='xs' onClick={save} disabled={!value.trim()}>
                Save
              </Button>
              <Button
                size='xs'
                variant='ghost'
                onClick={() => {
                  setValue(draft.note);
                  setEditing(false);
                }}
              >
                Cancel
              </Button>
              <span className='text-muted-foreground ml-auto flex items-center gap-1 text-[10px]'>
                <Kbd>Ctrl</Kbd>
                <Kbd>Enter</Kbd>
              </span>
            </div>
          </div>
        ) : (
          <>
            <p className='mt-1 line-clamp-2 text-sm leading-snug break-words'>{draft.note}</p>
            <NoteBadges note={draft} className='mt-1.5' />
          </>
        )}
      </div>

      {!editing && (
        <div
          className='bg-background/90 absolute top-1.5 right-1.5 flex gap-0.5 rounded-md opacity-0 shadow-xs transition-opacity group-hover/row:opacity-100 focus-within:opacity-100'
          onClick={(e) => e.stopPropagation()}
        >
          <Button variant='ghost' size='icon-xs' aria-label='Edit note' onClick={startEditing}>
            <PencilIcon />
          </Button>
          <CopyButton variant='ghost' size='icon-xs' title='Copy this note as Markdown' onCopy={onCopy} />
          <Button variant='ghost' size='icon-xs' aria-label='Delete note' onClick={onDelete}>
            <Trash2Icon />
          </Button>
        </div>
      )}
    </div>
  );
}
