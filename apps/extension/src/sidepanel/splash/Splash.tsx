import { useEffect, useRef, type CSSProperties } from 'react';
import { KALKI_PARTS, KALKI_PATH, KALKI_VIEWBOX } from '@/lib/kalki-logo';
import { cn } from '@/lib/utils';
import { isSplashRunning, SPLASH_DONE_EVENT, SPLASH_RELEASE_EVENT } from './runtime';
import './splash.css';

/**
 * Timeline (ms from first paint), shortened from splash-kit's 4.5s for a
 * narrow side panel:
 *    100–1750  the four petals of the K stroke in, 250ms apart (coral → gold)
 *   1000–1500  "KalNote" wordmark fades in
 *   1300–1800  forest fill fades in behind the outlines
 *   1600–2000  outlines fade out
 *   1700–2400  one sheen passes
 *   2400       the mark glides into the header slot (700ms) and the backdrop fades
 * Any click or key skips straight to the hand-off.
 */
const DRAW = { start: 100, stagger: 250, dur: 900 };
const EXIT_AT = 2400;
const EXIT_AT_REDUCED = 600;
const EXIT_MS = 700;
const MAX_WAIT_AT = 8000;

/** The sheen is masked to the mark itself, so it never brightens the empty
 *  space around or between the petals (visible on the dark background). */
const MARK_MASK = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${KALKI_VIEWBOX}"><path fill-rule="evenodd" d="${KALKI_PATH}"/></svg>`,
)}")`;

export function Splash({ preview = false }: { preview?: boolean }) {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (preview || !isSplashRunning()) return;
    return runController(root.current!);
  }, [preview]);

  return (
    <div ref={root} className={cn('splash', preview && 'is-preview')} aria-hidden>
      <div className='splash__bg' />
      <div className='splash__stage'>
        <div className='splash__logo'>
          <svg className='splash__fill' viewBox={KALKI_VIEWBOX}>
            <path d={KALKI_PATH} fill='currentColor' fillRule='evenodd' />
          </svg>
          <div className='splash__sheen' style={{ maskImage: MARK_MASK, WebkitMaskImage: MARK_MASK }} />
          <svg className='splash__lines' viewBox={KALKI_VIEWBOX}>
            <defs>
              <linearGradient id='kn-stroke' x1='0' y1='0' x2='1' y2='1'>
                <stop offset='0' stopColor='var(--coral)' />
                <stop offset='1' stopColor='var(--gold)' />
              </linearGradient>
            </defs>
            {KALKI_PARTS.map((d, i) => (
              <path
                key={i}
                d={d}
                pathLength={1}
                style={{ '--d': `${DRAW.start + i * DRAW.stagger}ms`, '--t': `${DRAW.dur}ms` } as CSSProperties}
              />
            ))}
          </svg>
        </div>
        <div className='splash__word'>KalNote</div>
        <div className='splash__wait' />
      </div>
    </div>
  );
}

/** Ported from splash-kit controller.tsx: waits for the animation and any
 *  holds, then glides the mark onto [data-logo-target]. */
function runController(splash: HTMLElement) {
  const logo = splash.querySelector<HTMLElement>('.splash__logo')!;
  const html = document.documentElement;
  html.dataset.splashControlled = '';

  let leaving = false;
  let doneTimer: ReturnType<typeof setTimeout> | undefined;

  const leave = () => {
    if (leaving) return;
    leaving = true;
    const target = document.querySelector('[data-logo-target]')?.getBoundingClientRect();
    const box = logo.getBoundingClientRect();
    if (target && target.width > 0 && box.width > 0) {
      const scale = target.width / box.width;
      const dx = target.left + target.width / 2 - (box.left + box.width / 2);
      const dy = target.top + target.height / 2 - (box.top + box.height / 2);
      logo.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
    } else {
      splash.classList.add('is-fading');
    }
    splash.classList.add('is-leaving');
    doneTimer = setTimeout(() => {
      html.dataset.splash = 'done';
      window.dispatchEvent(new Event(SPLASH_DONE_EVENT));
    }, EXIT_MS);
  };
  const skip = () => {
    splash.classList.add('is-skipped');
    leave();
  };

  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const elapsed = performance.now() - (window.__splashAt ?? 0);
  let played = false;
  const tryLeave = () => {
    if (!played || leaving) return;
    if ((window.__splashHolds ?? 0) > 0) {
      splash.classList.add('is-waiting');
      return;
    }
    leave();
  };

  const exitTimer = setTimeout(
    () => {
      played = true;
      tryLeave();
    },
    Math.max(0, (reduced ? EXIT_AT_REDUCED : EXIT_AT) - elapsed),
  );
  const maxTimer = setTimeout(leave, Math.max(0, MAX_WAIT_AT - elapsed));
  window.addEventListener(SPLASH_RELEASE_EVENT, tryLeave);
  window.addEventListener('pointerdown', skip);
  window.addEventListener('keydown', skip);

  return () => {
    delete html.dataset.splashControlled;
    clearTimeout(exitTimer);
    clearTimeout(maxTimer);
    clearTimeout(doneTimer);
    window.removeEventListener(SPLASH_RELEASE_EVENT, tryLeave);
    window.removeEventListener('pointerdown', skip);
    window.removeEventListener('keydown', skip);
  };
}
