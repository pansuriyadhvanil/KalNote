/**
 * Locator hints for an element or a text selection: what Claude needs to find
 * the real source. Ported from browser-annotations' bh-annotate.js (selectorFor,
 * isHashClass, attrsOf, nearestLabel, ordinalOf, stylesOf, ctxAround,
 * headingChain, flatText, findRange). Fixes: generated ids are never trusted,
 * flatText no longer runs a regex per character, and selection context is cut
 * from the nearby block instead of the whole body.
 */

const cssEsc = (s: string) => CSS.escape(s);

function isUnique(sel: string): boolean {
  try {
    return document.querySelectorAll(sel).length === 1;
  } catch {
    return false;
  }
}

/** className as a string (SVG elements expose SVGAnimatedString). */
const classOf = (el: Element) => el.getAttribute('class') ?? '';
const tokens = (s: string) => s.trim().split(/\s+/).filter(Boolean);
const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A class (or id) is "generated" when it won't appear literally in source. */
export function isHashClass(c: string): boolean {
  if (!c) return true;
  if (/^(css-|sc-|jsx-|svelte-|astro-|_)/.test(c)) return true; // emotion, styled-components, styled-jsx, svelte, astro
  if (/__[A-Za-z0-9_-]{4,}$/.test(c)) return true; // CSS modules: Foo_bar__9xQ2
  if (/^(?=[a-f0-9]*\d)[a-f0-9]{6,}$/i.test(c)) return true; // hex hash
  if (c.length <= 8 && /[A-Z]/.test(c) && /\d/.test(c)) return true; // minified: gNO89b
  if (/^:r[0-9a-z]+:$|^«r[0-9a-z]+»$|^radix-|^headlessui-/.test(c)) return true; // React useId, Radix, Headless UI
  return false;
}

const stableClasses = (el: Element) => tokens(classOf(el)).filter((c) => !isHashClass(c) && !c.includes(':'));
const stableId = (el: Element) => (el.id && !isHashClass(el.id) && !/\d{3,}/.test(el.id) ? el.id : '');

/** Shortest unique CSS path, preferring source-stable hooks (data-testid,
 *  stable id, stable class) over position. */
export function selectorFor(el: Element): string {
  const testid = el.getAttribute('data-testid');
  if (testid && isUnique(`[data-testid="${cssEsc(testid)}"]`)) return `[data-testid="${testid}"]`;
  const id = stableId(el);
  if (id && isUnique(`#${cssEsc(id)}`)) return `#${cssEsc(id)}`;

  const parts: string[] = [];
  let node: Element | null = el;
  while (node && node.nodeType === 1 && node !== document.documentElement) {
    const nid = stableId(node);
    if (nid && node !== el && isUnique(`#${cssEsc(nid)}`)) {
      parts.unshift(`#${cssEsc(nid)}`);
      break;
    }
    const tag = node.tagName.toLowerCase();
    const parent: Element | null = node.parentElement;
    const cls = stableClasses(node)[0];
    let part = cls ? `${tag}.${cssEsc(cls)}` : tag;
    if (parent) {
      const same = [...parent.children].filter((c) => c.matches(part));
      if (same.length > 1) {
        const nth = [...parent.children].filter((c) => c.tagName === node!.tagName).indexOf(node) + 1;
        part = `${tag}${cls ? `.${cssEsc(cls)}` : ''}:nth-of-type(${nth})`;
      }
    }
    parts.unshift(part);
    const candidate = parts.join(' > ');
    if (isUnique(candidate)) return candidate;
    node = parent;
  }
  return parts.join(' > ');
}

const ANCHOR_ATTRS = ['data-testid', 'data-test', 'data-cy', 'data-qa', 'name', 'for', 'href', 'aria-label', 'alt', 'placeholder', 'title', 'type', 'role'];
const NOISE_ATTR =
  /^(data-ved|jsaction|jsname|jscontroller|jsmodel|jsdata|jslog|jsshadow|ping|nonce|data-reactid|data-react-checksum|data-reactroot|data-kalnote-pick|data-v-[0-9a-f]{6,}|aria-(owns|controls|describedby|labelledby|activedescendant))$/;

function openTagOf(el: Element): string {
  let s = `<${el.tagName.toLowerCase()}`;
  const id = stableId(el);
  if (id) s += ` id="${id}"`;
  const cls = classOf(el);
  if (cls) s += ` class="${clip(norm(cls), 160)}"`;
  for (const name of ANCHOR_ATTRS) {
    const v = el.getAttribute(name);
    if (v !== null && !NOISE_ATTR.test(name)) s += ` ${name}="${clip(v, 80)}"`;
  }
  return `${clip(s, 480)}>`;
}

function nearestLabel(el: Element): string {
  const aria = el.getAttribute('aria-label');
  if (aria) return clip(norm(aria), 200);
  const by = el.getAttribute('aria-labelledby');
  if (by) {
    const l = document.getElementById(by.split(/\s+/)[0]!);
    if (l) return clip(norm(l.textContent), 200);
  }
  const ph = el.getAttribute('placeholder');
  if (ph) return clip(norm(ph), 200);
  const labels = (el as HTMLInputElement).labels;
  if (labels?.length) return clip(norm(labels[0]!.textContent), 200);
  const wrap = el.closest('label');
  return wrap ? clip(norm(wrap.textContent), 200) : '';
}

function ordinalOf(el: Element): string {
  const first = stableClasses(el)[0];
  const sel = el.tagName.toLowerCase() + (first ? `.${cssEsc(first)}` : '');
  try {
    const all = [...document.querySelectorAll(sel)];
    if (all.length > 1) return `${all.indexOf(el) + 1} of ${all.length} matching ${sel}`;
  } catch {
    /* invalid selector */
  }
  return '';
}

const STYLE_KEYS = ['font-size', 'font-weight', 'line-height', 'color', 'background-color', 'padding', 'margin', 'gap', 'border-radius', 'display', 'position'];

function stylesOf(el: Element): Record<string, string> {
  const cs = getComputedStyle(el);
  const out: Record<string, string> = {};
  for (const k of STYLE_KEYS) {
    const v = cs.getPropertyValue(k);
    if (v && !['normal', 'auto', '0px', 'none', 'static', 'rgba(0, 0, 0, 0)'].includes(v)) out[k] = clip(v, 100);
  }
  return out;
}

/** Wider set for "make this match that": everything that makes two elements look alike. */
const COMPARE_KEYS = [
  'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-transform', 'text-align', 'color',
  'background-color', 'background-image', 'padding', 'margin', 'gap', 'width', 'height', 'min-height',
  'border', 'border-radius', 'box-shadow', 'opacity', 'display', 'align-items', 'justify-content', 'flex-direction',
];

/** Computed values of COMPARE_KEYS, unfiltered, so two elements line up key for key. */
export function compareStyles(el: Element): Record<string, string> {
  const cs = getComputedStyle(el);
  return Object.fromEntries(COMPARE_KEYS.map((k) => [k, clip(cs.getPropertyValue(k), 100)]));
}

/** Greppable anchors in priority order (most source-stable first). */
function findByOf(el: Element, label: string, text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const testid = el.getAttribute('data-testid') ?? el.getAttribute('data-test') ?? el.getAttribute('data-cy') ?? el.getAttribute('data-qa');
  if (testid) out.testid = clip(testid, 300);
  const name = el.getAttribute('name');
  if (name) out.name = clip(name, 300);
  const aria = el.getAttribute('aria-label');
  if (aria) out.ariaLabel = clip(norm(aria), 300);
  const id = stableId(el);
  if (id) out.id = id;
  if (label && label !== aria) out.label = label;
  if (text) out.text = clip(text, 120);
  const cls = stableClasses(el).slice(0, 3).join(' ');
  if (cls) out.cls = clip(cls, 300);
  return out;
}

export type ElementHints = {
  selector: string;
  findBy: Record<string, string>;
  tag: string;
  openTag: string;
  elementText?: string;
  label?: string;
  ordinal?: string;
  styles: Record<string, string>;
};

export function describeElement(el: Element): ElementHints {
  const text = clip(norm((el as HTMLElement).innerText ?? el.textContent), 300);
  const label = nearestLabel(el);
  const ordinal = ordinalOf(el);
  return {
    selector: clip(selectorFor(el), 1000),
    findBy: findByOf(el, label, text),
    tag: el.tagName.toLowerCase(),
    openTag: openTagOf(el),
    ...(text ? { elementText: text } : {}),
    ...(label ? { label } : {}),
    ...(ordinal ? { ordinal } : {}),
    styles: stylesOf(el),
  };
}

/** Re-finds an element captured earlier (after reload / re-render). */
export function resolveElement(hints: { selector?: string; findBy?: Record<string, string> }): Element | null {
  const tries: string[] = [];
  if (hints.findBy?.testid) tries.push(`[data-testid="${cssEsc(hints.findBy.testid)}"]`);
  if (hints.findBy?.id) tries.push(`#${cssEsc(hints.findBy.id)}`);
  if (hints.selector) tries.push(hints.selector);
  for (const sel of tries) {
    try {
      const el = document.querySelector(sel);
      if (el) return el;
    } catch {
      /* stale selector */
    }
  }
  return null;
}

// ---------- text selections (W3C TextQuoteSelector style) ----------

function blockOf(node: Node): Element {
  let el: Element | null = node.nodeType === 1 ? (node as Element) : node.parentElement;
  while (el && el !== document.body) {
    const d = getComputedStyle(el).display;
    if (d && !d.startsWith('inline') && d !== 'contents') return el;
    el = el.parentElement;
  }
  return document.body;
}

export type TextHints = { quote: string; prefix: string; suffix: string; headings: string[] };

export function describeSelection(range: Range): TextHints {
  // Context comes from a couple of blocks around the selection, not the whole body.
  const scope = blockOf(range.commonAncestorContainer).parentElement ?? document.body;
  let prefix = '';
  let suffix = '';
  try {
    const r = document.createRange();
    r.setStart(scope, 0);
    r.setEnd(range.startContainer, range.startOffset);
    prefix = norm(r.toString()).slice(-60);
    r.setStart(range.endContainer, range.endOffset);
    r.setEnd(scope, scope.childNodes.length);
    suffix = norm(r.toString()).slice(0, 60);
  } catch {
    /* detached */
  }

  // Heading chain: nearest preceding h1..h6 at each shallower level.
  const chain: string[] = [];
  let level = 7;
  const heads = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(
    (h) => range.startContainer.compareDocumentPosition(h) & (Node.DOCUMENT_POSITION_PRECEDING | Node.DOCUMENT_POSITION_CONTAINS),
  );
  for (let i = heads.length - 1; i >= 0 && level > 1; i--) {
    const l = Number(heads[i]!.tagName[1]);
    if (l < level) {
      chain.unshift(clip(norm(heads[i]!.textContent), 200));
      level = l;
    }
  }

  return { quote: clip(norm(range.toString()), 2000), prefix, suffix, headings: chain.slice(-6) };
}

type Flat = { text: string; nodes: Text[]; offsets: number[] };

/** Whitespace-normalised page text with a char → (node, offset) map, built
 *  once per resolve pass. */
function flatText(): Flat {
  let text = '';
  const nodes: Text[] = [];
  const offsets: number[] = [];
  let lastWs = true;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      const tag = n.parentElement?.tagName;
      return tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE' ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    },
  });
  // One entry per emitted char: which node and offset it came from.
  const mapNode: number[] = [];
  while (walker.nextNode()) {
    const n = walker.currentNode as Text;
    const d = n.data;
    const ni = nodes.push(n) - 1;
    for (let i = 0; i < d.length; i++) {
      const c = d.charCodeAt(i);
      const ws = c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 160;
      if (ws) {
        if (lastWs) continue;
        text += ' ';
        lastWs = true;
      } else {
        text += d[i];
        lastWs = false;
      }
      mapNode.push(ni);
      offsets.push(i);
    }
  }
  return { text, nodes: mapNode.map((i) => nodes[i]!), offsets };
}

let flatCache: Flat | null = null;

/** Live Range for a stored quote, disambiguated by prefix/suffix. Call
 *  `resetTextIndex()` when the DOM may have changed. */
export function findRange(a: { quote?: string; prefix?: string; suffix?: string }): Range | null {
  const q = norm(a.quote);
  if (!q) return null;
  const flat = (flatCache ??= flatText());
  const hits: number[] = [];
  for (let i = flat.text.indexOf(q); i !== -1 && hits.length < 50; i = flat.text.indexOf(q, i + 1)) hits.push(i);
  if (!hits.length) return null;

  let pick = hits[0]!;
  if (hits.length > 1) {
    const pre = norm(a.prefix).slice(-20);
    const suf = norm(a.suffix).slice(0, 20);
    let best = -1;
    for (const ix of hits) {
      let s = 0;
      if (pre && flat.text.slice(Math.max(0, ix - pre.length - 2), ix).includes(pre)) s += 2;
      if (suf && flat.text.slice(ix + q.length, ix + q.length + suf.length + 2).includes(suf)) s += 2;
      if (s > best) {
        best = s;
        pick = ix;
      }
    }
  }
  const end = pick + q.length - 1;
  const sn = flat.nodes[pick];
  const en = flat.nodes[end];
  if (!sn || !en) return null;
  try {
    const r = document.createRange();
    r.setStart(sn, flat.offsets[pick]!);
    r.setEnd(en, flat.offsets[end]! + 1);
    return r;
  } catch {
    return null;
  }
}

export function resetTextIndex() {
  flatCache = null;
}
