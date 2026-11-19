/**
 * A runnable `curl` for a captured request, so Claude (or you) can replay it.
 * Pure and import-free (tested in packages/shared/test/redact.test.ts).
 * Pass a redacted request (redact.ts) unless the user chose to show values.
 */

/** POSIX single-quoting: safe for any byte string. */
const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** Headers the browser sets itself; replaying them adds noise, not meaning. */
const SKIP = /^(content-length|host|connection|accept-encoding|sec-[\w-]+|user-agent|origin|referer)$/i;

export function toCurl(r: { method: string; url: string; requestHeaders?: Record<string, string>; requestBody?: string }): string {
  const lines = [`curl ${q(r.url)}`];
  const method = r.method.toUpperCase();
  if (method !== 'GET') lines.push(`-X ${method}`);
  for (const [k, v] of Object.entries(r.requestHeaders ?? {})) if (!SKIP.test(k)) lines.push(`-H ${q(`${k}: ${v}`)}`);
  if (r.requestBody) lines.push(`--data-raw ${q(r.requestBody)}`);
  return lines.join(' \\\n  ');
}
