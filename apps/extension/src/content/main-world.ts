import type { RawLog } from '@kalnote/shared/diff';
import type { PageConsole, PageLog, PageRequest } from '@kalnote/shared/messages';

/**
 * Page-world recorder: runs in the page's own JS world at document_start
 * (manifest `world: "MAIN"`, every frame), so it sees what the page logs and
 * requests. Everything stays in this closure (no page globals) and in this
 * tab's memory; nothing is stored. The isolated content script asks through
 * synchronous DOM event pairs (strings cross the world boundary, objects
 * don't), and treats every answer as untrusted:
 *
 *   `kalnote:logs?`  → `kalnote:logs`  last errors + failed requests (attached to UI notes)
 *   `kalnote:log?`   → `kalnote:log`   Page tab: console + network newer than `since`
 *   `kalnote:config`                   { capture }: record everything, or errors only
 *
 * ponytail: wrapping console methods makes DevTools show this file as the
 * caller of page logs. Source maps / ignore-listing can't fix that from an extension.
 */
(() => {
  // ---------- shared helpers ----------

  const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

  /** A value as text, bounded: huge objects are cut off, not walked whole. */
  const str = (v: unknown): string => {
    if (v instanceof Error) return `${v.name}: ${v.message}`;
    if (typeof v === 'string') return v;
    if (v === undefined) return 'undefined';
    if (typeof v === 'function') return `ƒ ${v.name || 'anonymous'}()`;
    if (v instanceof Element) return `<${v.tagName.toLowerCase()}${v.id ? `#${v.id}` : ''}>`;
    try {
      let keys = 0;
      const seen = new WeakSet<object>();
      const s = JSON.stringify(v, (_k, x: unknown) => {
        if (++keys > 300) return undefined;
        if (x && typeof x === 'object') {
          if (seen.has(x)) return '[circular]';
          seen.add(x);
        }
        return typeof x === 'bigint' ? `${x}n` : x;
      });
      return clip(s ?? String(v), 4000);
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

  /** For the errors-only path: query strings can carry tokens, keep the path. */
  const strip = (u: string): string => {
    try {
      const x = new URL(u, location.href);
      return x.origin === location.origin ? x.pathname : x.origin + x.pathname;
    } catch {
      return u.split(/[?#]/)[0] ?? u;
    }
  };

  const absolute = (u: string) => {
    try {
      return new URL(u, location.href).href;
    } catch {
      return u;
    }
  };

  const stackOf = (v: unknown) => (v instanceof Error && typeof v.stack === 'string' ? v.stack : undefined);

  // ---------- errors only (UI notes' "page errors", since 0.3) ----------

  const errs: RawLog[] = [];
  const pushErr = (e: RawLog) => {
    errs.push(e);
    if (errs.length > 30) errs.shift();
  };

  // ---------- Page tab: console + network (0.5) ----------

  const CONSOLE_MAX = 500;
  const NETWORK_MAX = 300;
  const BODY_MAX = 50_000;
  const READ_MAX = 1_000_000;
  const pageId = Math.random().toString(36).slice(2, 10);
  let capture = true;
  let seq = 0;
  let nextId = 0;
  const cons: PageConsole[] = [];
  const reqs: PageRequest[] = [];

  const pushConsole = (e: Omit<PageConsole, 'id' | 'seq' | 'at'>) => {
    if (!capture && e.level !== 'error') return;
    cons.push({ ...e, message: clip(e.message, 4000), ...(e.stack ? { stack: clip(e.stack, 4000) } : {}), id: ++nextId, seq: ++seq, at: Date.now() });
    if (cons.length > CONSOLE_MAX) cons.shift();
  };

  const startRequest = (r: Pick<PageRequest, 'type' | 'method' | 'url' | 'requestHeaders' | 'requestBody'>): PageRequest | null => {
    if (!capture) return null;
    const e: PageRequest = { ...r, id: ++nextId, seq: ++seq, at: Date.now(), pending: true };
    reqs.push(e);
    if (reqs.length > NETWORK_MAX) reqs.shift();
    return e;
  };
  /** Finished (or failed): bump `seq` so the panel picks up the change. */
  const finish = (e: PageRequest | null, patch: Partial<PageRequest>) => {
    if (!e) return;
    Object.assign(e, patch, { pending: false, seq: ++seq, durationMs: Math.max(0, Math.round(Date.now() - e.at)) });
  };

  const headerRecord = (h: Headers | Record<string, string> | [string, string][] | undefined | null): Record<string, string> | undefined => {
    if (!h) return undefined;
    const out: Record<string, string> = {};
    try {
      const entries = h instanceof Headers ? [...h.entries()] : Array.isArray(h) ? h : Object.entries(h);
      for (const [k, v] of entries.slice(0, 80)) out[String(k).toLowerCase()] = clip(String(v), 4000);
    } catch {
      return undefined;
    }
    return Object.keys(out).length ? out : undefined;
  };

  /** A request body as text: strings and form data as they are, binary as a size. */
  const bodyText = (b: unknown): string | undefined => {
    if (b === undefined || b === null) return undefined;
    if (typeof b === 'string') return clip(b, BODY_MAX);
    if (b instanceof URLSearchParams) return clip(b.toString(), BODY_MAX);
    if (b instanceof FormData) return `[FormData: ${[...b.keys()].slice(0, 30).join(', ')}]`;
    if (b instanceof Blob) return `[${b.type || 'binary'}, ${b.size} bytes]`;
    if (b instanceof ArrayBuffer || ArrayBuffer.isView(b)) return `[binary, ${(b as ArrayBuffer).byteLength} bytes]`;
    return '[stream]';
  };

  const textual = (type: string | null) =>
    !!type && /json|text\/|xml|javascript|x-www-form-urlencoded|graphql/i.test(type) && !/event-stream|ndjson|stream/i.test(type);

  /** Reads at most BODY_MAX characters of a cloned response, then lets go (never buffers a whole stream). */
  async function readBody(res: Response): Promise<{ body: string; truncated: boolean } | null> {
    const len = Number(res.headers.get('content-length') ?? NaN);
    if (!textual(res.headers.get('content-type')) || len > READ_MAX || !res.body) return null;
    const reader = res.clone().body!.getReader();
    const dec = new TextDecoder();
    let body = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        body += dec.decode(value, { stream: true });
        if (body.length > BODY_MAX) {
          void reader.cancel().catch(() => {});
          return { body: body.slice(0, BODY_MAX), truncated: true };
        }
      }
      return { body: body + dec.decode(), truncated: false };
    } catch {
      return null;
    }
  }

  // ---------- console ----------

  for (const level of ['error', 'warn', 'info', 'log', 'debug'] as const) {
    const orig = console[level];
    if (typeof orig !== 'function') continue;
    console[level] = function (this: unknown, ...args: unknown[]) {
      try {
        const message = format(args);
        const stack = stackOf(args.find((a) => a instanceof Error));
        if (level === 'error') pushErr({ kind: 'console', message, stack, at: Date.now() });
        pushConsole({ level, origin: 'console', message, ...(stack ? { stack } : {}) });
      } catch {
        /* never break the page's logging */
      }
      return orig.apply(this, args);
    };
  }

  addEventListener(
    'error',
    (e: Event) => {
      if (e instanceof ErrorEvent) {
        const message = e.message || str(e.error);
        const source = e.filename ? `${strip(e.filename)}:${e.lineno}:${e.colno}` : undefined;
        const stack = stackOf(e.error);
        pushErr({ kind: 'error', message, ...(source ? { source } : {}), stack, at: Date.now() });
        pushConsole({ level: 'error', origin: 'uncaught', message, ...(source ? { source } : {}), ...(stack ? { stack } : {}) });
        return;
      }
      // A resource that failed to load (img, script, link): error events on elements don't bubble, hence capture.
      const t = e.target as (Element & { src?: string; href?: string }) | null;
      const url = t?.src || t?.href;
      if (t instanceof Element && url) {
        pushErr({ kind: 'network', message: `Failed to load <${t.tagName.toLowerCase()}>`, method: 'GET', url: strip(url), at: Date.now() });
        pushConsole({ level: 'error', origin: 'console', message: `Failed to load <${t.tagName.toLowerCase()}> ${absolute(url)}` });
      }
    },
    true,
  );

  addEventListener('unhandledrejection', (e) => {
    const message = str(e.reason);
    const stack = stackOf(e.reason);
    pushErr({ kind: 'rejection', message, stack, at: Date.now() });
    pushConsole({ level: 'error', origin: 'rejection', message: `Uncaught (in promise) ${message}`, ...(stack ? { stack } : {}) });
  });

  // ---------- fetch ----------

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = async function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      // Reading the request must never be what breaks the page's fetch.
      let method = 'GET';
      let url = '';
      let entry: PageRequest | null = null;
      try {
        const req = input as { method?: unknown; url?: unknown; href?: unknown; headers?: unknown };
        method = String(init?.method ?? (typeof req === 'object' && typeof req.method === 'string' ? req.method : 'GET')).toUpperCase();
        url = typeof input === 'string' ? input : String(req.href ?? req.url ?? '');
        const headers = headerRecord((init?.headers ?? (typeof req === 'object' ? req.headers : undefined)) as Headers | undefined);
        const body = bodyText(init?.body);
        entry = startRequest({ type: 'fetch', method, url: absolute(url), ...(headers ? { requestHeaders: headers } : {}), ...(body !== undefined ? { requestBody: body } : {}) });
      } catch {
        /* keep defaults */
      }
      try {
        const res = await origFetch.call(this as typeof globalThis, input, init);
        try {
          if (res.status >= 400) pushErr({ kind: 'network', method, url: strip(url), status: res.status, message: res.statusText, at: Date.now() });
          if (entry) {
            const e = entry;
            const responseHeaders = headerRecord(res.headers);
            const size = Number(res.headers.get('content-length') ?? NaN);
            const done = { status: res.status, statusText: res.statusText, ...(responseHeaders ? { responseHeaders } : {}), ...(Number.isFinite(size) ? { size } : {}) };
            void readBody(res).then((b) => finish(e, b ? { ...done, responseBody: b.body, ...(b.truncated ? { truncated: true } : {}), size: done.size ?? b.body.length } : done));
          }
        } catch {
          /* recording failed; the page still gets its response */
        }
        return res;
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') pushErr({ kind: 'network', method, url: strip(url), message: str(err), at: Date.now() });
        finish(entry, { error: (err as Error)?.name === 'AbortError' ? 'aborted' : clip(str(err), 500) });
        throw err;
      }
    } as typeof fetch;
  }

  // ---------- XMLHttpRequest ----------

  type XhrInfo = { method: string; url: string; aborted: boolean; headers: Record<string, string>; entry: PageRequest | null };
  const xhrInfo = new WeakMap<XMLHttpRequest, XhrInfo>();
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;

  XMLHttpRequest.prototype.setRequestHeader = function (this: XMLHttpRequest, name: string, value: string) {
    const i = xhrInfo.get(this);
    if (i && Object.keys(i.headers).length < 80) i.headers[String(name).toLowerCase()] = clip(String(value), 4000);
    return origSetHeader.call(this, name, value);
  };

  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    xhrInfo.set(this, { method: String(method).toUpperCase(), url: String(url), aborted: false, headers: {}, entry: null });
    this.addEventListener('abort', () => {
      const i = xhrInfo.get(this);
      if (i) i.aborted = true;
    });
    this.addEventListener('loadend', () => {
      const i = xhrInfo.get(this);
      if (!i) return;
      try {
        if (!i.aborted && (this.status === 0 || this.status >= 400)) {
          pushErr({ kind: 'network', method: i.method, url: strip(i.url), ...(this.status ? { status: this.status } : {}), message: this.status ? this.statusText : 'network error', at: Date.now() });
        }
        if (!i.entry) return;
        if (i.aborted || this.status === 0) {
          finish(i.entry, { error: i.aborted ? 'aborted' : 'network error' });
          return;
        }
        const responseHeaders: Record<string, string> = {};
        for (const line of this.getAllResponseHeaders().trim().split(/[\r\n]+/).slice(0, 80)) {
          const at = line.indexOf(':');
          if (at > 0) responseHeaders[line.slice(0, at).trim().toLowerCase()] = clip(line.slice(at + 1).trim(), 4000);
        }
        let body: string | undefined;
        const rt = this.responseType;
        if ((rt === '' || rt === 'text') && textual(this.getResponseHeader('content-type'))) body = this.responseText;
        else if (rt === 'json') body = str(this.response);
        finish(i.entry, {
          status: this.status,
          statusText: this.statusText,
          ...(Object.keys(responseHeaders).length ? { responseHeaders } : {}),
          ...(body !== undefined ? { responseBody: clip(body, BODY_MAX), size: body.length, ...(body.length > BODY_MAX ? { truncated: true } : {}) } : {}),
        });
      } catch {
        /* never break the page's request */
      }
    });
    return (origOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof XMLHttpRequest.prototype.open;

  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    const i = xhrInfo.get(this);
    try {
      if (i) {
        const text = bodyText(body instanceof Document ? '[document]' : body);
        const headers = Object.keys(i.headers).length ? { ...i.headers } : undefined;
        i.entry = startRequest({ type: 'xhr', method: i.method, url: absolute(i.url), ...(headers ? { requestHeaders: headers } : {}), ...(text !== undefined ? { requestBody: text } : {}) });
      }
    } catch {
      /* recording failed; the request still goes */
    }
    return origSend.call(this, body);
  };

  // ---------- answering the content script ----------

  document.addEventListener('kalnote:logs?', () => {
    document.dispatchEvent(new CustomEvent('kalnote:logs', { detail: JSON.stringify(errs) }));
  });

  document.addEventListener('kalnote:log?', (e) => {
    let since = 0;
    try {
      const q = JSON.parse(String((e as CustomEvent).detail ?? '{}')) as { since?: number; pageId?: string };
      // Another page instance's cursor means nothing here: start over.
      since = q.pageId === pageId ? Number(q.since) || 0 : 0;
    } catch {
      /* start over */
    }
    const log: PageLog = { pageId, capture, console: cons.filter((c) => c.seq > since), network: reqs.filter((r) => r.seq > since) };
    document.dispatchEvent(new CustomEvent('kalnote:log', { detail: JSON.stringify(log) }));
  });

  document.addEventListener('kalnote:config', (e) => {
    try {
      const c = JSON.parse(String((e as CustomEvent).detail ?? '{}')) as { capture?: unknown };
      if (typeof c.capture === 'boolean') capture = c.capture;
    } catch {
      /* ignore */
    }
  });
})();
