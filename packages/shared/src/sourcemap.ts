/**
 * Just enough source-map support to turn a React 19 `_debugStack` frame (a
 * position in the dev server's transformed module) into `src/File.tsx:42`.
 * No imports, so `node --test` runs this file as-is (packages/shared/test).
 */

export type Frame = { url: string; line: number; col: number };

/** V8 stack lines: "    at fn (url:12:5)" or "    at url:12:5". */
export function parseStack(stack: string): Frame[] {
  const out: Frame[] = [];
  for (const raw of stack.split('\n')) {
    const m = /^\s*at (?:.*? \()?(.+?):(\d+):(\d+)\)?\s*$/.exec(raw);
    if (m) out.push({ url: m[1]!, line: Number(m[2]), col: Number(m[3]) });
  }
  return out;
}

/** React's own frames (jsxDEV, the runtime) and dependencies are never the answer. */
const NOT_APP = /node_modules|\/\.vite\/deps\/|react-dom|react-jsx|jsx-dev-runtime|\/@react-refresh|\/_next\/static\/chunks\/(?:framework|main|webpack)/;

/** The first frame that belongs to the app: where the JSX element was written. */
export function appFrame(frames: Frame[]): Frame | null {
  return frames.find((f) => /^(https?:|webpack-internal:|file:)/.test(f.url) && !NOT_APP.test(f.url)) ?? null;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));

/** Segment: [generatedColumn, sourceIndex, sourceLine, sourceColumn], all 0-based and absolute. */
export type Segment = [number, number, number, number];

/** Decodes a v3 `mappings` string into segments per generated line. */
export function decodeMappings(mappings: string): Segment[][] {
  const lines: Segment[][] = [];
  let src = 0;
  let srcLine = 0;
  let srcCol = 0;
  for (const line of mappings.split(';')) {
    const segs: Segment[] = [];
    let genCol = 0;
    for (const seg of line.split(',')) {
      if (!seg) continue;
      const v: number[] = [];
      let value = 0;
      let shift = 0;
      for (const ch of seg) {
        const d = B64_INDEX.get(ch);
        if (d === undefined) break;
        value += (d & 31) << shift;
        if (d & 32) {
          shift += 5;
        } else {
          v.push(value & 1 ? -(value >>> 1) : value >>> 1);
          value = 0;
          shift = 0;
        }
      }
      genCol += v[0] ?? 0;
      if (v.length >= 4) {
        src += v[1]!;
        srcLine += v[2]!;
        srcCol += v[3]!;
        segs.push([genCol, src, srcLine, srcCol]);
      }
    }
    lines.push(segs);
  }
  return lines;
}

export type SourceMap = {
  sources?: string[];
  sourceRoot?: string;
  mappings?: string;
  /** Indexed maps (Turbopack, some bundlers). */
  sections?: { offset: { line: number; column: number }; map: SourceMap }[];
};

/** Original position for a 1-based generated line/column, or null. */
export function originalPosition(map: SourceMap, line: number, col: number): { source: string; line: number; col: number } | null {
  if (map.sections?.length) {
    let hit: (typeof map.sections)[number] | undefined;
    for (const s of map.sections) {
      const { line: l, column: c } = s.offset;
      if (l < line - 1 || (l === line - 1 && c <= col - 1)) hit = s;
    }
    if (!hit) return null;
    const dl = hit.offset.line;
    return originalPosition(hit.map, line - dl, line - 1 === dl ? col - hit.offset.column : col);
  }
  if (!map.mappings || !map.sources) return null;
  const segs = decodeMappings(map.mappings)[line - 1];
  if (!segs?.length) return null;
  let best: Segment | undefined;
  for (const s of segs) if (s[0] <= col - 1) best = s;
  best ??= segs[0];
  const source = map.sources[best![1]];
  if (source === undefined) return null;
  return { source: (map.sourceRoot ?? '') + source, line: best![2] + 1, col: best![3] + 1 };
}

/** The `sourceMappingURL` a module declares (last one wins), or null. */
export function mapUrlOf(code: string): string | null {
  const all = [...code.matchAll(/\/\/[#@]\s*sourceMappingURL=(\S+)/g)];
  return all.length ? all[all.length - 1]![1]! : null;
}

/**
 * A path Claude can find in the repo: drops the dev server origin, bundler
 * schemes (`webpack://_N_E/`, `webpack-internal:///(app)/`), query strings and
 * a leading `./`.
 */
export function cleanSourcePath(source: string, base?: string): string {
  let s = source
    .replace(/^webpack-internal:\/\/\/(\([^)]*\)\/)?/, '')
    .replace(/^webpack:\/\/[^/]*\//, '')
    .replace(/^turbopack:\/\/\/(\[project\]\/)?/, '');
  // A dev-server URL, or a path relative to the module (Vite: "App.tsx"): keep the URL path.
  const relative = !/^(\/|[a-zA-Z]:[\\/]|file:)/.test(s);
  if (/^https?:/.test(s) || (relative && base && /^https?:/.test(base))) {
    try {
      s = new URL(s, base).pathname;
    } catch {
      /* keep as is */
    }
  }
  s = s.replace(/^file:\/\/\/?/, '').replace(/[?#].*$/, '').replace(/^\.\//, '');
  try {
    s = decodeURIComponent(s);
  } catch {
    /* keep as is */
  }
  // "/src/App.tsx" from a dev server is repo-relative; real absolute paths stay.
  return /^\/(Users|home|private|var|opt|mnt|srv|root)\//.test(s) ? s : s.replace(/^\/+/, '');
}
