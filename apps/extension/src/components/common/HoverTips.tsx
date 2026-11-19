import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

const SHOW_MS = 350;
const GAP = 6;
const EDGE = 8;

type Tip = { text: string; anchor: Element; id: number };

/**
 * The panel's tooltips: any element's `title` shows as a coral pill under it
 * (above when there's no room), on hover after a short delay or at once on
 * keyboard focus. Mounted once; components keep using plain `title`.
 *
 * The first time an element is hovered its `title` moves to `data-tip`, which
 * stops the browser's own tooltip. An element with no other name (icon-only
 * buttons) keeps the text as its aria-label. React only rewrites `title` when
 * the value changes, and then it is moved again on the next hover.
 */
export function HoverTips() {
  const [tip, setTip] = useState<Tip | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer = 0;
    let current: Element | null = null;
    let seq = 0;

    const hide = () => {
      clearTimeout(timer);
      current = null;
      setTip(null);
    };

    const textOf = (el: Element): string | null => {
      const title = el.getAttribute('title');
      if (title) {
        el.setAttribute('data-tip', title);
        el.removeAttribute('title');
        const named = el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') || !!el.textContent?.trim();
        if (!named) el.setAttribute('aria-label', title);
      }
      return el.getAttribute('data-tip') || null;
    };

    const arm = (el: Element | null, delay: number) => {
      if (el === current) return;
      hide();
      const text = el && textOf(el);
      if (!el || !text) return;
      current = el;
      timer = window.setTimeout(() => el.isConnected && setTip({ text, anchor: el, id: ++seq }), delay);
    };

    const anchorOf = (t: EventTarget | null) => (t instanceof Element ? t.closest('[title], [data-tip]') : null);
    const onOver = (e: PointerEvent) => arm(anchorOf(e.target), SHOW_MS);
    const onFocus = (e: FocusEvent) => {
      const el = anchorOf(e.target);
      if (el && el.matches(':focus-visible')) arm(el, 0);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && hide();

    document.addEventListener('pointerover', onOver);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', hide);
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('keydown', onKey);
    document.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', hide);
      document.removeEventListener('pointerdown', hide, true);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('scroll', hide, true);
      window.removeEventListener('blur', hide);
    };
  }, []);

  // Below the anchor, centred, kept inside the panel; above it if it would fall off the bottom.
  useLayoutEffect(() => {
    const el = box.current;
    if (!tip || !el) return;
    const a = tip.anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const below = a.bottom + GAP;
    const top = below + h <= window.innerHeight - EDGE ? below : Math.max(EDGE, a.top - GAP - h);
    const left = Math.min(Math.max(EDGE, a.left + a.width / 2 - w / 2), vw - w - EDGE);
    el.style.top = `${top}px`;
    el.style.left = `${left}px`;
    el.dataset.multiline = String(h > 30);
    el.dataset.ready = 'true';
  }, [tip]);

  if (!tip) return null;
  return (
    <div
      key={tip.id}
      ref={box}
      role='tooltip'
      data-ready='false'
      className={cn(
        'bg-tip text-tip-foreground pointer-events-none fixed top-0 left-0 z-[100] max-w-64 rounded-full px-3 py-1 text-xs leading-snug font-medium whitespace-pre-line shadow-md',
        'data-[multiline=true]:rounded-xl data-[ready=false]:invisible data-[ready=true]:animate-in data-[ready=true]:fade-in-0 data-[ready=true]:zoom-in-95',
      )}
    >
      {tip.text}
    </div>
  );
}
