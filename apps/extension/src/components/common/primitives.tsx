import type { ComponentProps, ReactNode } from 'react';
import { Loader2Icon } from 'lucide-react';
import type { AnnotationKind } from '@kalnote/shared/schema';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** Small app-level building blocks shared by every screen. */

export function Spinner({ className }: { className?: string }) {
  return <Loader2Icon className={cn('size-3.5 animate-spin', className)} aria-hidden />;
}

/** Button that keeps its width while loading: label and spinner share one grid
 *  cell and only visibility flips, so the layout never jumps (Nivrity pattern). */
export function LoadingButton({
  loading,
  children,
  disabled,
  ...props
}: ComponentProps<typeof Button> & { loading?: boolean }) {
  return (
    <Button disabled={disabled || loading} aria-busy={loading || undefined} {...props}>
      <span className='grid place-items-center [grid-template-areas:stack]'>
        <span className={cn('inline-flex items-center gap-1.5 [grid-area:stack]', loading && 'invisible')}>{children}</span>
        {loading && <Spinner className='[grid-area:stack]' />}
      </span>
    </Button>
  );
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        'bg-muted text-muted-foreground inline-flex h-4.5 items-center rounded border px-1 font-mono text-[10px] leading-none font-medium',
        className,
      )}
    >
      {children}
    </kbd>
  );
}

/** Dashed when off, solid + filled when on (Nivrity filter chips). */
export function FilterChip({
  active,
  children,
  count,
  onClick,
}: {
  active: boolean;
  children: ReactNode;
  count?: number;
  onClick: () => void;
}) {
  return (
    <button
      type='button'
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'hover:bg-accent inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
        active ? 'bg-accent border-solid' : 'text-muted-foreground border-dashed',
      )}
    >
      {children}
      {count !== undefined && <span className='text-muted-foreground tabular-nums'>{count}</span>}
    </button>
  );
}

const KIND_STYLE: Record<AnnotationKind, { label: string; className: string }> = {
  element: { label: 'Element', className: 'bg-coral-soft text-foreground' },
  text: { label: 'Text', className: 'bg-mint-soft text-foreground' },
  region: { label: 'Region', className: 'bg-gold-soft text-foreground' },
  console: { label: 'Console', className: 'bg-destructive/10 text-destructive' },
  network: { label: 'Network', className: 'bg-sky-500/12 text-sky-800 dark:text-sky-300' },
};

export function KindBadge({ kind, className }: { kind: AnnotationKind; className?: string }) {
  const s = KIND_STYLE[kind];
  return (
    <span
      className={cn('inline-flex h-4.5 shrink-0 items-center rounded px-1.5 text-[10px] font-medium', s.className, className)}
    >
      {s.label}
    </span>
  );
}

/** Centred message with an optional action (empty states, errors, locks). */
export function EmptyState({
  icon,
  title,
  body,
  children,
  className,
}: {
  icon?: ReactNode;
  title: string;
  body?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-center gap-3 p-6 text-center', className)}>
      {icon && (
        <div className='bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-full [&_svg]:size-4.5'>
          {icon}
        </div>
      )}
      <div>
        <p className='text-sm font-medium'>{title}</p>
        {body && <div className='text-muted-foreground mt-1 text-xs leading-relaxed'>{body}</div>}
      </div>
      {children}
    </div>
  );
}

/** Pinned action bar container (Nivrity SelectionBar shell). */
export function BarShell({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('bg-background flex items-center gap-2 rounded-lg border p-2 shadow-sm', className)}>
      {children}
    </div>
  );
}
