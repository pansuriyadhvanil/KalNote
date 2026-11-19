import { appFrame, cleanSourcePath, mapUrlOf, originalPosition, parseStack, type SourceMap } from '@kalnote/shared/sourcemap';

/**
 * React 19 dropped `_debugSource`, so component file:line comes from the
 * fiber's `_debugStack` instead: the first app frame is where the JSX element
 * was written, as a position in the dev server's transformed module. This maps
 * it back through that module's source map (Vite inlines one; webpack/Next and
 * Turbopack point at a .map file). The service worker's host permissions let
 * it fetch dev-server modules without CORS.
 */

const TIMEOUT_MS = 1500;
const MAX_CACHED = 40;
/** Module URL → its source map (or null when it has none). HMR changes the URL's ?t=, so stale maps age out. */
const cache = new Map<string, Promise<SourceMap | null>>();

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), credentials: 'omit' });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.text();
}

function decodeDataUrl(url: string): string {
  const comma = url.indexOf(',');
  const head = url.slice(0, comma);
  const body = url.slice(comma + 1);
  if (!/;base64$/i.test(head)) return decodeURIComponent(body);
  return new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)));
}

async function loadMap(moduleUrl: string): Promise<SourceMap | null> {
  if (!/^https?:/.test(moduleUrl)) return null; // webpack-internal:// and friends aren't fetchable
  const ref = mapUrlOf(await fetchText(moduleUrl));
  if (!ref) return null;
  const json = ref.startsWith('data:') ? decodeDataUrl(ref) : await fetchText(new URL(ref, moduleUrl).href);
  return JSON.parse(json) as SourceMap;
}

function mapFor(moduleUrl: string): Promise<SourceMap | null> {
  let hit = cache.get(moduleUrl);
  if (!hit) {
    hit = loadMap(moduleUrl).catch(() => null);
    cache.set(moduleUrl, hit);
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
  }
  return hit;
}

/** `src/components/Card.tsx:42` for a React 19 `_debugStack`, or null when it has no app frame. */
export async function fileFromStack(stack: string): Promise<string | null> {
  const frame = appFrame(parseStack(stack));
  if (!frame) return null;
  const map = await mapFor(frame.url);
  const pos = map ? originalPosition(map, frame.line, frame.col) : null;
  // Without a map the bundled line is a little off, but the file is right.
  return pos ? `${cleanSourcePath(pos.source, frame.url)}:${pos.line}` : `${cleanSourcePath(frame.url)}:${frame.line}`;
}
