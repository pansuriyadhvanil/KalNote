import type { SVGProps } from 'react';
import { KALKI_PATH, KALKI_VIEWBOX } from '@/lib/kalki-logo';
import { cn } from '@/lib/utils';

/** The Kalki "K" mark. Inherits the text colour, so it follows the theme. */
export function KalkiMark({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox={KALKI_VIEWBOX} role='img' aria-label='Kalki' className={cn('size-5', className)} {...props}>
      <path d={KALKI_PATH} fill='currentColor' fillRule='evenodd' />
    </svg>
  );
}
