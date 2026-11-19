import type { SVGProps } from 'react';
import { LOGO_PATH, LOGO_VIEWBOX } from '@/lib/logo-mark';
import { cn } from '@/lib/utils';

/** The logo mark. Inherits the text colour, so it follows the theme. */
export function LogoMark({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox={LOGO_VIEWBOX} role='img' aria-label='PageNote' className={cn('size-5', className)} {...props}>
      <path d={LOGO_PATH} fill='currentColor' fillRule='evenodd' />
    </svg>
  );
}
