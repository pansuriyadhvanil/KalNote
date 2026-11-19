import { XIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { CopyButton } from './CopyButton';
import { BarShell } from './primitives';

/** Pinned above the panel's bottom edge while notes are selected. */
export function SelectionBar({
  selectedCount,
  onCopy,
  onClear,
}: {
  selectedCount: number;
  /** Copy the selection as Markdown. */
  onCopy: () => Promise<void> | void;
  onClear: () => void;
}) {
  if (selectedCount === 0) return null;

  return (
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
    </BarShell>
  );
}
