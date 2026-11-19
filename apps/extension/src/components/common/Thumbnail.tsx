import { useEffect, useState } from 'react';
import { CropIcon, GlobeIcon, MousePointerClickIcon, TerminalIcon, TextCursorIcon } from 'lucide-react';
import type { AnnotationKind } from '@kalnote/shared/schema';
import { cn } from '@/lib/utils';

export type ShotLoader = (id: string) => Promise<string | null>;

const ICON = { element: MousePointerClickIcon, text: TextCursorIcon, region: CropIcon, console: TerminalIcon, network: GlobeIcon };

/** 40px crop preview. Screenshots live in IndexedDB, so they are loaded
 *  lazily through `load`. Falls back to a kind icon when there's no shot. */
export function Thumbnail({
  id,
  kind,
  hasShot,
  load,
  className,
}: {
  id: string;
  kind: AnnotationKind;
  hasShot: boolean;
  load: ShotLoader;
  className?: string;
}) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!hasShot) return;
    let live = true;
    void load(id)
      .then((url) => live && setSrc(url))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [id, hasShot, load]);

  const Icon = ICON[kind];
  return (
    <div
      className={cn(
        'bg-muted text-muted-foreground flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md border',
        className,
      )}
    >
      {src ? <img src={src} alt='' className='size-full object-cover object-top' draggable={false} /> : <Icon className='size-4' />}
    </div>
  );
}
