import type { RawLog } from '@kalnote/shared/diff';

/**
 * Page-world recorder: runs in the page's own JS world at document_start
 * (manifest `world: "MAIN"`), so it sees what the page logs. It keeps the last
 * few console errors, uncaught errors, unhandled rejections and failed
 * requests in a closure (no page globals) and hands a copy to the isolated
 * content script when asked, through a synchronous DOM event pair:
 *
 *   isolated → `kalnote:logs?`   page world → `kalnote:logs` (detail: JSON string)
 *
 * Strings cross the world boundary; objects in `detail` don't. Everything here
 * is page-controlled, so the receiver treats it as untrusted (dedupeLogs).
 *
 * ponytail: wrapping console.error makes DevTools show this file as the caller
 * of page errors. Source maps / ignore-listing can't fix that from an extension.
 */
(() => {
  const MAX = 30;
  const buf: RawLog[] = [];
  const push = (e: RawLog) => {
    buf.push(e);
    if (buf.length > MAX) buf.shift();
  };

  const str = (v: unknown): string => {
    if (v instanceof Error) return `${v.name}: ${v.message}`;
    if (typeof v === 'string') return v;
    try {
      return JSON.stringify(v) ?? String(v);
    } catch {
      return String(v);
    }
  };

  /** console-style "%s" formatting, as React's warnings use it. */
  const format = (args: unknown[]): string => {
    const [first, ...rest] = args;
    if (typeof first !== 'string' || !/%[sdifoOc]/.test(first)) return args.map(str).join(' ');
    let i = 0;
    const out = first.replace(/%[sdifoOc]/g, (m) => (m === '%c' ? (i++, '') : i < rest.length ? str(rest[i++]) : m));
    return [out, ...rest.slice(i).map(str)].join(' ');
  };

  /** Query strings can carry tokens: keep only the path (and origin if foreign). */
  const strip = (u: string): string => {
    try {
      const x = new URL(u, location.href);
      return x.origin === location.origin ? x.pathname : x.origin + x.pathname;
    } catch {
      return u.split(/[?#]/)[0] ?? u;
    }
  };

  const stackOf = (v: unknown) => (v instanceof Error && typeof v.stack === 'string' ? v.stack : undefined);

  const origError = console.error;
  console.error = function (this: unknown, ...args: unknown[]) {
    try {
      push({ kind: 'console', message: format(args), stack: stackOf(args.find((a) => a instanceof Error)), at: Date.now() });
    } catch {
      /* never break the page's logging */
    }
    return origError.apply(this, args);
  };

  addEventListener(
    'error',
    (e: Event) => {
      if (e instanceof ErrorEvent) {
        push({
          kind: 'error',
          message: e.message || str(e.error),
          ...(e.filename ? { source: `${strip(e.filename)}:${e.lineno}:${e.colno}` } : {}),
          stack: stackOf(e.error),
          at: Date.now(),
        });
        return;
      }
      // A resource that failed to load (img, script, link): error events on elements don't bubble, hence capture.
      const t = e.target as (Element & { src?: string; href?: string }) | null;
      const url = t?.src || t?.href;
      if (t instanceof Element && url) push({ kind: 'network', message: `Failed to load <${t.tagName.toLowerCase()}>`, method: 'GET', url: strip(url), at: Date.now() });
    },
    true,
  );

  addEventListener('unhandledrejection', (e) => {
    push({ kind: 'rejection', message: str(e.reason), stack: stackOf(e.reason), at: Date.now() });
  });

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = async function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      // Reading the request must never be what breaks the page's fetch.
      let method = 'GET';
      let url = '';
      try {
        const req = input as { method?: unknown; url?: unknown; href?: unknown };
        method = String(init?.method ?? (typeof req === 'object' && typeof req.method === 'string' ? req.method : 'GET')).toUpperCase();
        url = typeof input === 'string' ? input : String(req.href ?? req.url ?? '');
      } catch {
        /* keep defaults */
      }
      try {
        const res = await origFetch.call(this as typeof globalThis, input, init);
        if (res.status >= 400) push({ kind: 'network', method, url: strip(url), status: res.status, message: res.statusText, at: Date.now() });
        return res;
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') push({ kind: 'network', method, url: strip(url), message: str(err), at: Date.now() });
        throw err;
      }
    } as typeof fetch;
  }

  const xhrInfo = new WeakMap<XMLHttpRequest, { method: string; url: string; aborted: boolean }>();
  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    xhrInfo.set(this, { method: String(method).toUpperCase(), url: String(url), aborted: false });
    this.addEventListener('abort', () => {
      const i = xhrInfo.get(this);
      if (i) i.aborted = true;
    });
    this.addEventListener('loadend', () => {
      const i = xhrInfo.get(this);
      if (!i || i.aborted || (this.status > 0 && this.status < 400)) return;
      push({ kind: 'network', method: i.method, url: strip(i.url), ...(this.status ? { status: this.status } : {}), message: this.status ? this.statusText : 'network error', at: Date.now() });
    });
    return (origOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof XMLHttpRequest.prototype.open;

  document.addEventListener('kalnote:logs?', () => {
    document.dispatchEvent(new CustomEvent('kalnote:logs', { detail: JSON.stringify(buf) }));
  });
})();
