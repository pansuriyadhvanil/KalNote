import { useSyncExternalStore } from 'react';

/**
 * Splash state lives on <html data-splash>: "run" while it plays, "done"
 * after the hand-off, absent when it isn't playing at all. Ported from
 * splash-kit (lib/splash.ts + hooks/use-splash-done.ts). The kit's inline
 * boot script can't run under MV3 CSP, so `startSplash()` is called from
 * main.tsx before the first render instead.
 */
export const SPLASH_DONE_EVENT = 'splash:done';
export const SPLASH_RELEASE_EVENT = 'splash:release';

const SEEN_KEY = 'kalnote.splashSeen';

/** Full splash on the first open after install/update, or with ?splash=1. */
export function startSplash(version: string) {
  let seen: string | null = null;
  try {
    seen = localStorage.getItem(SEEN_KEY);
  } catch {
    /* storage blocked: treat as seen, skip the splash */
    seen = version;
  }
  const forced = new URLSearchParams(location.search).has('splash');
  if (seen === version && !forced) return;
  document.documentElement.dataset.splash = 'run';
  window.__splashAt = performance.now();
  window.addEventListener(
    SPLASH_DONE_EVENT,
    () => {
      try {
        localStorage.setItem(SEEN_KEY, version);
      } catch {
        /* ignore */
      }
    },
    { once: true },
  );
}

export const isSplashRunning = () => document.documentElement.dataset.splash === 'run';

/** Keeps the splash up after its animation until `release` is called (the
 *  controller still exits after a safety limit). */
export function holdSplash(): () => void {
  if (!isSplashRunning()) return () => {};
  window.__splashHolds = (window.__splashHolds ?? 0) + 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    window.__splashHolds = Math.max(0, (window.__splashHolds ?? 1) - 1);
    window.dispatchEvent(new Event(SPLASH_RELEASE_EVENT));
  };
}

function subscribe(onChange: () => void) {
  window.addEventListener(SPLASH_DONE_EVENT, onChange);
  return () => window.removeEventListener(SPLASH_DONE_EVENT, onChange);
}

/** True once the splash has handed off, or immediately when it isn't playing. */
export function useSplashDone() {
  return useSyncExternalStore(subscribe, () => !isSplashRunning());
}

declare global {
  interface Window {
    __splashAt?: number;
    __splashHolds?: number;
  }
}
