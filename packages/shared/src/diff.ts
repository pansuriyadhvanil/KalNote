/**
 * Pure helpers for "make this match that" and page-error capture. No imports,
 * so `node --test` runs this file as-is (packages/shared/test).
 */

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

/** Properties whose computed value differs: prop → [this element, reference]. */
export function styleDiff(a: Record<string, string>, b: Record<string, string>, max = 30): Record<string, [string, string]> {
  const out: Record<string, [string, string]> = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[k] ?? '';
    const y = b[k] ?? '';
    if (x === y) continue;
    out[k] = [clip(x || 'none', 100), clip(y || 'none', 100)];
    if (Object.keys(out).length >= max) break;
  }
  return out;
}

/** What the page-world recorder buffers (main-world.ts). `at` is Date.now(). */
export type RawLog = {
  kind: 'error' | 'rejection' | 'console' | 'network';
  message: string;
  source?: string;
  stack?: string;
  method?: string;
  url?: string;
  status?: number;
  at: number;
};

const KINDS = new Set(['error', 'rejection', 'console', 'network']);

/** Wire shape (schema.ts LogEntry), restated so this file stays import-free. */
export type FoldedLog = Omit<RawLog, 'at'> & { count: number; agoMs: number };

/**
 * Entries from the last `windowMs`, identical ones folded with a count,
 * newest first, at most `max`. Strings are clipped to the wire limits.
 */
export function dedupeLogs(raw: unknown, now: number, windowMs = 120_000, max = 15): FoldedLog[] {
  const groups = new Map<string, FoldedLog & { at: number }>();
  // The buffer comes from the page's own JS world: anything could be in it.
  for (const r of Array.isArray(raw) ? (raw as RawLog[]) : []) {
    if (!r || !KINDS.has(r.kind) || typeof r.message !== 'string' || typeof r.at !== 'number') continue;
    if (now - r.at > windowMs || r.at > now) continue;
    for (const k of ['source', 'stack', 'method', 'url'] as const) if (r[k] !== undefined && typeof r[k] !== 'string') delete r[k];
    if (r.status !== undefined && !Number.isInteger(r.status)) delete r.status;
    const key = [r.kind, r.message, r.method ?? '', r.url ?? '', r.status ?? ''].join('\u0000');
    const g = groups.get(key);
    if (g) {
      g.count++;
      if (r.at > g.at) g.at = r.at;
      continue;
    }
    groups.set(key, {
      kind: r.kind,
      message: clip(r.message, 500),
      ...(r.source ? { source: clip(r.source, 300) } : {}),
      ...(r.stack ? { stack: clip(r.stack, 1500) } : {}),
      ...(r.method ? { method: clip(r.method, 10) } : {}),
      ...(r.url ? { url: clip(r.url, 500) } : {}),
      ...(r.status !== undefined ? { status: r.status } : {}),
      count: 1,
      agoMs: 0,
      at: r.at,
    });
  }
  return [...groups.values()]
    .sort((x, y) => y.at - x.at)
    .slice(0, max)
    .map(({ at, ...g }) => ({ ...g, agoMs: Math.max(0, Math.round(now - at)) }));
}
