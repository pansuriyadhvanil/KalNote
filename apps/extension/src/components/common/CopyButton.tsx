import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { CheckIcon, CopyIcon, TriangleAlertIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';

type State = 'idle' | 'copied' | 'failed';

/** Copy action with inline feedback: the icon turns into a check for a moment,
 *  so no toast is needed. `onCopy` does the clipboard write and may throw. */
export function CopyButton({
  onCopy,
  label,
  title = 'Copy as Markdown',
  ...props
}: Omit<ComponentProps<typeof Button>, 'onClick' | 'children'> & {
  onCopy: () => Promise<void> | void;
  label?: string;
}) {
  const [state, setState] = useState<State>('idle');
  const timer = useRef<number>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const run = async () => {
    try {
      await onCopy();
      setState('copied');
    } catch {
      setState('failed');
    }
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 1600);
  };

  const Icon = state === 'copied' ? CheckIcon : state === 'failed' ? TriangleAlertIcon : CopyIcon;
  const status = state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : null;
  // Icon-only buttons keep their size; labelled ones swap the label.
  const text = label ? (status ?? label) : undefined;
  return (
    <Button
      {...props}
      title={status ?? title}
      aria-label={label ? undefined : title}
      onClick={(e) => {
        e.stopPropagation();
        void run();
      }}
    >
      <Icon />
      {text && <span aria-live='polite'>{text}</span>}
    </Button>
  );
}
