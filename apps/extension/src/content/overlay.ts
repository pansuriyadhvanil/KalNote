import { completion, pageKey, type Draft, type DraftInput } from '@pagenote/shared/messages';
import type { AnnotationKind, Rect, SourceHint } from '@pagenote/shared/schema';
import css from './overlay.css?inline';
import { describeElement, describeSelection, findRange, resetTextIndex, resolveElement } from './locate';

/** What the overlay needs from the extension (implemented in index.ts). */
export type OverlayApi = {
  capture: (rect: Rect) => Promise<string | null>;
  sourceHint: (el: Element) => Promise<SourceHint | null>;
  save: (draft: DraftInput, shotId: string | null) => Promise<Draft | null>;
  /** Earlier notes in the project a new note here goes into, newest first. */
  suggestions: () => string[];
  exit: () => void;
};

type Pick =
  | { kind: 'element'; el: Element }
  | { kind: 'text'; range: Range }
  | { kind: 'region'; rect: Rect; el: Element | null };

/** A scroll offset that moves a picked target; `el: null` is the window. */
type Scroll = { el: Element | null; x: number; y: number };

const BLOCKED =['click', 'auxclick', 'dblclick', 'contextmenu', 'dragstart', 'submit'] as const;
const frames = (n = 2) => new Promise<void>((r) => (n <= 0 ? r() : requestAnimationFrame(() => frames(n - 1).then(r))));
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string) => {
  const e = document.createElement(tag);
  e.className = cls;
  return e;
};

/**
 * All in-page UI: hover box, region drag, composer, pins, spotlight. Lives in
 * a closed shadow root on a custom element under <html>, so page CSS can't
 * restyle it and our clicks are told apart with composedPath(), which also
 * covers SVG icons inside our UI (noter's isAnnotatorEl bug).
 *
 * While annotating, capture-phase listeners on window keep clicks, drags and
 * context menus from reaching the page. Mousedown keeps its default so text
 * can still be selected; Shift+drag cancels it to draw a region.
 */
export class Overlay {
  private host: HTMLElement | null = null;
  private layer!: HTMLDivElement;
  private hoverBox!: HTMLDivElement;
  private tag!: HTMLDivElement;
  private regionBox!: HTMLDivElement;
  private pickedBox!: HTMLDivElement;
  private pill!: HTMLDivElement;
  private pins!: HTMLDivElement;
  private composer: HTMLDivElement | null = null;

  private active = false;
  /** A pick in flight or a composer open: no hover box. */
  private busy = false;
  /** A pick in flight (capture + hints): presses wait for it. */
  private picking = false;
  private drafts: Draft[] = [];
  private live = new Map<string, Element | Range>();
  private hoverEl: Element | null = null;
  private pointer: { x: number; y: number } | null = null;
  private down: { x: number; y: number; region: boolean } | null = null;
  /** The target the composer is about, outlined until save or cancel. Its
   *  rect is frozen at pick time and only moved by scrolling. */
  private picked: { p: Pick; rect: Rect; scrolls: Scroll[] } | null = null;
  /** Composer top relative to the picked target's top, fixed when it opens. */
  private composerDy = 0;
  private raf = 0;
  private mo: MutationObserver | null = null;
  private moTimer = 0;
  private sheet: CSSStyleSheet | null = null;

  constructor(private api: OverlayApi) {}

  // ---------- lifecycle ----------

  private mount() {
    if (this.host?.isConnected) return;
    this.host = document.createElement('pagenote-root');
    this.host.style.cssText = 'all:initial !important;position:fixed !important;inset:0 !important;pointer-events:none !important;z-index:2147483647 !important;';
    const root = this.host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = css;
    this.layer = el('div', 'layer');
    this.pins = el('div', '');
    this.hoverBox = el('div', 'hover');
    this.tag = el('div', 'tag');
    this.regionBox = el('div', 'region');
    this.pickedBox = el('div', 'picked');
    this.pill = this.buildPill();
    for (const n of [this.hoverBox, this.tag, this.regionBox, this.pickedBox, this.pill]) n.hidden = true;
    this.layer.append(this.pins, this.pickedBox, this.hoverBox, this.tag, this.regionBox, this.pill);
    root.append(style, this.layer);
    // Presses on our own UI (pill, composer, pins) must not bubble out to the
    // page as events on the host: they'd trip "click outside to close" handlers.
    for (const t of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu']) {
      root.addEventListener(t, (e) => e.stopPropagation());
    }
    document.documentElement.append(this.host);
  }

  setMode(on: boolean) {
    if (on === this.active) return;
    this.active = on;
    if (on) {
      this.mount();
      this.listen(true);
      this.pill.hidden = false;
      this.mo = new MutationObserver(() => {
        clearTimeout(this.moTimer);
        this.moTimer = window.setTimeout(() => {
          resetTextIndex();
          this.paintHighlights();
          this.schedule();
        }, 250);
      });
      this.mo.observe(document.body, { childList: true, subtree: true, characterData: true });
      this.paintHighlights();
      this.schedule();
    } else {
      this.listen(false);
      this.mo?.disconnect();
      this.mo = null;
      this.closeComposer();
      this.down = null;
      this.busy = false;
      if (this.host) {
        this.hoverBox.hidden = this.tag.hidden = this.regionBox.hidden = this.pickedBox.hidden = this.pill.hidden = true;
        this.pins.replaceChildren();
      }
      CSS.highlights?.delete('pagenote');
    }
  }

  /** Drafts for the current page (index.ts filters by pageKey). */
  setDrafts(drafts: Draft[]) {
    const ids = new Set(drafts.map((d) => d.id));
    for (const id of this.live.keys()) if (!ids.has(id)) this.live.delete(id);
    this.drafts = drafts;
    if (this.active) {
      this.paintHighlights();
      this.schedule();
    }
  }

  /** SPA route change: drop page-bound state. */
  pageChanged() {
    this.closeComposer();
    this.busy = false;
    this.live.clear();
    resetTextIndex();
  }

  destroy() {
    this.focusGen++;
    this.clearSpotlight();
    this.setMode(false);
    this.host?.remove();
    this.host = null;
    if (this.sheet) document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== this.sheet);
  }

  // ---------- events ----------

  private listen(add: boolean) {
    const opts = { capture: true, passive: false } as const;
    const bind = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void, o: AddEventListenerOptions = opts) =>
      add ? window.addEventListener(type, fn, o) : window.removeEventListener(type, fn, o);
    bind('pointermove', this.onMove);
    bind('pointerdown', this.onDown);
    bind('mousedown', this.swallow);
    bind('pointerup', this.onUp);
    bind('mouseup', this.swallow);
    bind('keydown', this.onKey);
    bind('keyup', this.onKeyUp);
    bind('mouseout', this.onLeave);
    for (const t of BLOCKED) bind(t, this.block);
    bind('scroll', this.schedule, { capture: true, passive: true });
    bind('resize', this.schedule, { passive: true });
  }

  private fromUI(e: Event) {
    return !!this.host && e.composedPath().includes(this.host);
  }

  /** Clicks, drags, menus and submits never reach the page while annotating. */
  private block = (e: Event) => {
    if (this.fromUI(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  /** Page handlers don't see the press, but its default (text selection) runs. */
  private swallow = (e: Event) => {
    if (!this.fromUI(e)) e.stopImmediatePropagation();
  };

  /** Pointer left the page (e.g. into the side panel): drop the stale hover box. */
  private onLeave = (e: MouseEvent) => {
    if (e.relatedTarget || this.down) return;
    this.hoverEl = null;
    this.pointer = null;
    this.paintHover();
  };

  private onMove = (e: PointerEvent) => {
    // An open composer hides the hover box, but a region drag still draws.
    if (this.fromUI(e) || (this.busy && !this.down)) return;
    this.pointer = { x: e.clientX, y: e.clientY };
    if (this.down?.region) {
      this.showRegion(this.regionRect(e));
      return;
    }
    // Shift means region mode: no element outline while it's held.
    const target = e.shiftKey ? null : this.targetAt(e.clientX, e.clientY);
    if (target !== this.hoverEl) {
      this.hoverEl = target;
      this.paintHover();
    }
  };

  private onDown = (e: PointerEvent) => {
    if (this.fromUI(e)) return;
    e.stopImmediatePropagation();
    // With a composer open this still picks: the new target takes over the
    // composer and its text (see pick()).
    if (this.picking || e.button !== 0) return;
    const region = e.shiftKey;
    if (region) e.preventDefault(); // no text selection while drawing a region
    this.down = { x: e.clientX, y: e.clientY, region };
  };

  private onUp = (e: PointerEvent) => {
    if (this.fromUI(e)) return;
    e.stopImmediatePropagation();
    const down = this.down;
    this.down = null;
    if (!down || this.picking) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);

    if (down.region) {
      this.regionBox.hidden = true;
      const r = this.regionRect(e, down);
      if (r.w >= 8 && r.h >= 8) {
        void this.pick({ kind: 'region', rect: r, el: this.targetAt(r.x + r.w / 2, r.y + r.h / 2) });
        return;
      }
    }

    const sel = getSelection();
    if (moved > 3 && sel && !sel.isCollapsed && sel.toString().trim().length >= 2) {
      const range = sel.getRangeAt(0).cloneRange();
      if (!(this.host && range.intersectsNode(this.host))) {
        void this.pick({ kind: 'text', range });
        return;
      }
    }

    if (moved < 6) {
      // The element under the release point, not the last hover: a pointer that
      // left the viewport would otherwise annotate a stale target.
      const target = this.targetAt(e.clientX, e.clientY);
      if (target) void this.pick({ kind: 'element', el: target });
    }
  };

  private onKey = (e: KeyboardEvent) => {
    if (this.fromUI(e)) return; // the composer handles its own keys
    if (e.key === 'Shift' && this.hoverEl) {
      this.hoverEl = null;
      this.paintHover();
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (this.composer) this.closeComposer();
      else this.api.exit();
    }
  };

  /** Shift released: put the outline back under the pointer without waiting for a move. */
  private onKeyUp = (e: KeyboardEvent) => {
    if (e.key !== 'Shift' || this.fromUI(e) || this.busy || this.down || !this.pointer) return;
    this.hoverEl = this.targetAt(this.pointer.x, this.pointer.y);
    this.paintHover();
  };

  private targetAt(x: number, y: number): Element | null {
    const t = document.elementFromPoint(x, y);
    if (!t || t === this.host || t === document.documentElement || t === document.body) return null;
    // An SVG's inner shapes are rarely what the user means: annotate the icon itself.
    return t instanceof SVGElement && t.ownerSVGElement ? (t.closest('svg') ?? t) : t;
  }

  private regionRect(e: { clientX: number; clientY: number }, d = this.down!): Rect {
    return { x: Math.min(d.x, e.clientX), y: Math.min(d.y, e.clientY), w: Math.abs(e.clientX - d.x), h: Math.abs(e.clientY - d.y) };
  }

  // ---------- painting ----------

  private place(n: HTMLElement, r: { x: number; y: number; w: number; h: number }) {
    n.style.left = `${r.x}px`;
    n.style.top = `${r.y}px`;
    n.style.width = `${r.w}px`;
    n.style.height = `${r.h}px`;
  }

  private paintHover() {
    const t = this.hoverEl;
    if (!t || this.busy) {
      this.hoverBox.hidden = this.tag.hidden = true;
      return;
    }
    const r = t.getBoundingClientRect();
    this.place(this.hoverBox, { x: r.left, y: r.top, w: r.width, h: r.height });
    const cls = (t.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 2);
    this.tag.innerHTML = '';
    const b = document.createElement('b');
    b.textContent = t.tagName.toLowerCase();
    this.tag.append(b, `${cls.length ? `.${cls.join('.')}` : ''}  ${Math.round(r.width)}×${Math.round(r.height)}`);
    this.tag.style.left = `${Math.max(4, Math.min(r.left, innerWidth - 324))}px`;
    this.tag.style.top = `${r.top > 24 ? r.top - 22 : r.bottom + 4}px`;
    this.hoverBox.hidden = this.tag.hidden = false;
  }

  private showRegion(r: Rect) {
    this.hoverBox.hidden = this.tag.hidden = true;
    this.place(this.regionBox, r);
    this.regionBox.hidden = false;
  }

  private schedule = () => {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (this.active) {
        this.paintHover();
        this.paintPicked();
        this.paintPins();
      }
    });
  };

  /**
   * Freezes where the target is now, plus the scroll offsets that move it.
   * The live element isn't re-measured afterwards: hover menus close and
   * sliders move once the pointer is on the composer, and the outline must
   * stay on what was picked.
   */
  private anchor(p: Pick): NonNullable<Overlay['picked']> {
    const node =
      p.kind === 'element'
        ? p.el
        : p.kind === 'text'
          ? p.range.commonAncestorContainer instanceof Element
            ? p.range.commonAncestorContainer
            : p.range.commonAncestorContainer.parentElement
          : null;
    const scrolls: Scroll[] = [];
    let fixed = false;
    for (let n = node; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.position === 'fixed') {
        fixed = true; // doesn't move with the window
        break;
      }
      if (n !== node && /auto|scroll|overlay/.test(s.overflowX + s.overflowY) && (n.scrollHeight > n.clientHeight || n.scrollWidth > n.clientWidth)) {
        scrolls.push({ el: n, x: n.scrollLeft, y: n.scrollTop });
      }
    }
    if (!fixed) scrolls.push({ el: null, x: scrollX, y: scrollY });
    return { p, rect: this.viewRect(p), scrolls };
  }

  /** Viewport rect of the picked target: its frozen rect, moved by scrolling since. */
  private pickedRect(): Rect | null {
    const cur = this.picked;
    if (!cur) return null;
    let { x, y } = cur.rect;
    for (const s of cur.scrolls) {
      x -= (s.el ? s.el.scrollLeft : scrollX) - s.x;
      y -= (s.el ? s.el.scrollTop : scrollY) - s.y;
    }
    return cur.rect.w || cur.rect.h ? { ...cur.rect, x, y } : null;
  }

  /** Keeps the picked outline, and the composer with it, on the target
   *  through scrolls and resizes. */
  private paintPicked() {
    const r = this.pickedRect();
    if (!this.picked || !r) {
      this.pickedBox.hidden = true;
      return;
    }
    this.pickedBox.className = `picked ${this.picked.p.kind}`;
    this.place(this.pickedBox, r);
    this.pickedBox.hidden = false;
    if (this.composer) this.placeComposer(r);
  }

  /** Viewport rect of a draft's target, or null when it can't be found. */
  private rectOf(d: Draft): DOMRect | null {
    if (d.kind === 'region') return new DOMRect(d.rect.x - scrollX, d.rect.y - scrollY, d.rect.w, d.rect.h);
    let ref = this.live.get(d.id) ?? null;
    if (ref instanceof Element && !ref.isConnected) ref = null;
    if (!ref) {
      ref = d.kind === 'text' ? findRange(d) : resolveElement(d);
      if (ref) this.live.set(d.id, ref);
    }
    if (!ref) return null;
    const r = ref instanceof Range ? (ref.getClientRects()[0] ?? ref.getBoundingClientRect()) : ref.getBoundingClientRect();
    return r.width || r.height ? r : null;
  }

  private paintPins() {
    const kids = this.pins.children;
    let n = 0;
    this.drafts.forEach((d, i) => {
      const r = this.rectOf(d);
      if (!r || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return;
      if (d.kind === 'region') {
        const mark = (kids[n] as HTMLDivElement | undefined) ?? this.pins.appendChild(el('div', ''));
        mark.className = 'mark';
        this.place(mark, { x: r.left, y: r.top, w: r.width, h: r.height });
        n++;
      }
      const pin = (kids[n] as HTMLDivElement | undefined) ?? this.pins.appendChild(el('div', ''));
      pin.className = `pin ${d.kind}${d.id === this.focusedId ? ' active' : ''}`;
      pin.textContent = String(i + 1);
      pin.title = d.note;
      // Centred on the target's top-left corner, kept fully on screen.
      pin.style.cssText = `left:${Math.min(Math.max(11, r.left), innerWidth - 11)}px;top:${Math.min(Math.max(11, r.top), innerHeight - 11)}px`;
      n++;
    });
    while (kids.length > n) kids[kids.length - 1]!.remove();
  }

  private paintHighlights() {
    if (!CSS.highlights) return;
    if (!this.sheet) {
      this.sheet = new CSSStyleSheet();
      this.sheet.replaceSync('::highlight(pagenote){background-color:rgb(158 255 191 / .55);color:inherit}');
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, this.sheet];
    }
    const ranges = this.drafts.filter((d) => d.kind === 'text').map((d) => this.rectOf(d) && this.live.get(d.id));
    CSS.highlights.set('pagenote', new Highlight(...ranges.filter((r): r is Range => r instanceof Range)));
  }

  /** Whether a draft's target can be found on the page right now. */
  locates(d: Draft): boolean {
    return !!this.rectOf(d);
  }

  /**
   * Clicking a note in the panel: scroll its target into view, then spotlight
   * it with a pulsing ring and a card showing which note it is. Works with
   * annotate mode off too. Goes away after a few seconds, or on scroll/click.
   */
  async focus(d: Draft, num: number) {
    // Only the latest call may show a spotlight. Two overlapping calls (a quick
    // second click while the first was still scrolling) used to leave one
    // orphaned on the page, its timer pointing at the other.
    const gen = ++this.focusGen;
    this.mount();
    this.clearSpotlight();
    this.hoverEl = null;
    this.paintHover();

    const r0 = this.rectOf(d); // also resolves and caches the live ref
    if (d.kind === 'region') {
      scrollTo({ top: d.rect.y - innerHeight / 2 + d.rect.h / 2, behavior: 'smooth' });
    } else if (r0) {
      const ref = this.live.get(d.id);
      const node = ref instanceof Range ? ref.startContainer.parentElement : ref;
      node?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
    }
    await this.scrollSettled(d);
    if (gen !== this.focusGen || !this.host) return; // superseded, or torn down
    this.clearSpotlight();

    const spot = el('div', 'spot');
    const r = this.rectOf(d);
    const card = el('div', 'spot-card');
    const numEl = el('span', 'spot-num');
    numEl.textContent = String(num);
    const kind = el('span', 'spot-kind');
    kind.textContent = d.kind === 'element' ? 'Element' : d.kind === 'text' ? 'Text' : 'Region';
    const note = el('div', 'spot-note');
    note.textContent = r ? d.note : 'Couldn’t find this on the page anymore. It may have changed or not loaded yet.';
    const head = el('div', 'spot-head');
    head.append(numEl, kind);
    card.append(head, note);

    if (r) {
      const ring = el('div', 'spot-ring');
      const radius = d.kind === 'element' ? parseFloat(getComputedStyle(this.live.get(d.id) as Element).borderTopLeftRadius) || 0 : 0;
      ring.style.borderRadius = `${Math.min(radius + 4, 24)}px`;
      this.place(ring, { x: r.left - 5, y: r.top - 5, w: r.width + 10, h: r.height + 10 });
      spot.append(ring, card);
      this.layer.append(spot);
      // Card below the target if it fits, else above, else inside the top edge.
      const h = card.offsetHeight;
      const w = card.offsetWidth;
      const below = r.bottom + 12;
      const top = below + h < innerHeight - 8 ? below : r.top - h - 12 > 8 ? r.top - h - 12 : Math.max(8, r.top + 8);
      card.style.top = `${top}px`;
      card.style.left = `${Math.max(8, Math.min(r.left - 5, innerWidth - w - 8))}px`;
    } else {
      card.classList.add('missing');
      spot.append(card);
      this.layer.append(spot);
      card.style.top = '16px';
      card.style.left = `${Math.max(8, (innerWidth - card.offsetWidth) / 2)}px`;
    }

    this.focusedId = d.id;
    this.spotlight = spot;
    this.schedule();
    const dismiss = () => this.clearSpotlight(spot);
    const timer = window.setTimeout(dismiss, r ? 3500 : 4500);
    // Any scroll or press means the user has moved on.
    const opts = { capture: true, once: true, passive: true } as const;
    window.addEventListener('scroll', dismiss, opts);
    window.addEventListener('pointerdown', dismiss, opts);
    this.spotCleanup = () => {
      clearTimeout(timer);
      window.removeEventListener('scroll', dismiss, opts);
      window.removeEventListener('pointerdown', dismiss, opts);
    };
  }

  private spotlight: HTMLDivElement | null = null;
  private spotCleanup: (() => void) | null = null;
  private focusedId: string | null = null;
  private focusGen = 0;

  private clearSpotlight(only?: HTMLDivElement) {
    const spot = this.spotlight;
    if (!spot || (only && spot !== only)) return;
    this.spotCleanup?.();
    this.spotCleanup = null;
    this.spotlight = null;
    this.focusedId = null;
    spot.classList.add('out');
    setTimeout(() => spot.remove(), 250);
    this.schedule();
  }

  /** Resolves once smooth scrolling has stopped moving the target (max ~1.2s). */
  private async scrollSettled(d: Draft) {
    let last = Number.NaN;
    let still = 0;
    for (let i = 0; i < 72 && still < 4; i++) {
      await frames(1);
      const top = this.rectOf(d)?.top ?? scrollY;
      still = Math.abs(top - last) < 0.5 ? still + 1 : 0;
      last = top;
    }
  }

  // ---------- picking ----------

  private async pick(p: Pick) {
    // Picking with a composer open moves it to the new target, text and all.
    const carry = this.composer?.querySelector('textarea')?.value ?? '';
    this.picking = this.busy = true;
    this.hoverBox.hidden = this.tag.hidden = true;
    this.picked = this.anchor(p);
    this.paintPicked();
    try {
      let rect = this.viewRect(p);
      if (p.kind === 'element' && (rect.y < 0 || rect.y + rect.h > innerHeight || rect.x < 0 || rect.x + rect.w > innerWidth)) {
        p.el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        await frames(2);
        rect = this.viewRect(p);
      }

      // A clean shot: our UI and the selection highlight are hidden for it.
      getSelection()?.removeAllRanges();
      this.host!.style.setProperty('visibility', 'hidden', 'important');
      await frames(2);
      const shotId = await this.api.capture(rect).catch(() => null);
      this.host!.style.removeProperty('visibility');

      const input = await this.hints(p, rect);
      this.openComposer(p, rect, input, shotId, carry);
    } catch (err) {
      console.warn('[pagenote] pick failed', err);
      this.host?.style.removeProperty('visibility');
      this.closeComposer();
    } finally {
      this.picking = false;
    }
  }

  private viewRect(p: Pick): Rect {
    if (p.kind === 'region') return p.rect;
    const r = p.kind === 'element' ? p.el.getBoundingClientRect() : p.range.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  private async hints(p: Pick, rect: Rect): Promise<Omit<DraftInput, 'note'>> {
    const base = {
      kind: p.kind as AnnotationKind,
      pageUrl: pageKey(location.href),
      pageTitle: document.title.slice(0, 300),
      rect: { x: Math.round(rect.x + scrollX), y: Math.round(rect.y + scrollY), w: Math.round(rect.w), h: Math.round(rect.h) },
      viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
    };
    if (p.kind === 'text') {
      const block = p.range.commonAncestorContainer;
      const host = block.nodeType === 1 ? (block as Element) : block.parentElement;
      const near = host ? describeElement(host) : null;
      return { ...base, ...describeSelection(p.range), ...(near ? { selector: near.selector, tag: near.tag } : {}) };
    }
    const target = p.el;
    if (!target) return base;
    const h = describeElement(target);
    const source = await this.api.sourceHint(target).catch(() => null);
    if (p.kind === 'region') {
      // The element under the region's centre is only a hint, not the subject.
      return { ...base, selector: h.selector, tag: h.tag, openTag: h.openTag, ...(source ? { source } : {}) };
    }
    return { ...base, ...h, ...(source ? { source } : {}) };
  }

  // ---------- composer ----------

  private openComposer(p: Pick, rect: Rect, input: Omit<DraftInput, 'note'>, shotId: string | null, text = '') {
    this.closeComposer();
    const box = el('div', 'composer');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Add a PageNote');

    const head = el('div', 'head');
    const chip = el('span', `chip ${p.kind}`);
    chip.textContent = p.kind === 'element' ? 'Element' : p.kind === 'text' ? 'Text' : 'Region';
    const hint = el('span', 'hint');
    hint.textContent =
      p.kind === 'text'
        ? `“${input.quote ?? ''}”`
        : p.kind === 'region'
          ? `${Math.round(rect.w)}×${Math.round(rect.h)} area`
          : (Object.values(input.findBy ?? {})[0] ?? input.selector ?? input.tag ?? '');
    head.append(chip, hint);
    if (shotId) {
      const s = el('span', 'shot');
      s.textContent = 'Screenshot attached';
      head.append(s);
    }

    const ta = document.createElement('textarea');
    ta.placeholder = p.kind === 'text' ? 'What should change in this text?' : 'What should change here?';
    ta.maxLength = 4000;
    ta.value = text;

    const foot = el('div', 'foot');
    const keys = el('span', 'keys');
    keys.textContent = 'Ctrl+Enter to save · Esc to cancel';
    const cancel = el('button', 'btn ghost');
    cancel.textContent = 'Cancel';
    const save = el('button', 'btn primary');
    save.textContent = 'Save note';
    // Save first in the DOM so Tab from the note reaches it first; CSS `order`
    // keeps Cancel on its left.
    foot.append(keys, save, cancel);
    // Excel-style completion: the rest of a matching earlier note shows in grey
    // behind the textarea (a mirror with the same metrics); Tab accepts it.
    const field = el('div', 'field');
    const ghost = el('div', 'suggest');
    const typed = el('span', '');
    const rest = el('span', 'rest');
    ghost.append(typed, rest);
    field.append(ghost, ta);
    box.append(head, field, foot);

    const submit = async () => {
      const note = ta.value.trim();
      if (!note) {
        ta.classList.add('invalid');
        ta.focus();
        return;
      }
      save.disabled = true;
      const draft = await this.api.save({ ...input, note }, shotId).catch(() => null);
      if (draft) {
        if (p.kind === 'element') this.live.set(draft.id, p.el);
        if (p.kind === 'text') this.live.set(draft.id, p.range);
      }
      this.closeComposer();
    };

    save.addEventListener('click', () => void submit());
    cancel.addEventListener('click', () => this.closeComposer());
    ta.addEventListener('input', () => ta.classList.remove('invalid'));

    const candidates = this.api.suggestions();
    let pending: string | null = null;
    let composing = false;
    const refreshGhost = () => {
      const end = ta.value.length;
      const atEnd = ta.selectionStart === end && ta.selectionEnd === end;
      pending = !composing && atEnd ? completion(ta.value, candidates) : null;
      typed.textContent = ta.value;
      rest.textContent = pending ?? '';
      ghost.hidden = !pending;
      // Match the textarea's text box, scrollbar included, so wrapping lines up.
      ghost.style.paddingRight = `${10 + ta.offsetWidth - ta.clientWidth - 2}px`;
      ghost.scrollTop = ta.scrollTop;
      keys.textContent = pending ? 'Tab to complete · Ctrl+Enter to save' : 'Ctrl+Enter to save · Esc to cancel';
    };
    for (const t of ['input', 'keyup', 'click', 'select', 'scroll'] as const) ta.addEventListener(t, refreshGhost);
    ta.addEventListener('compositionstart', () => {
      composing = true;
      refreshGhost();
    });
    ta.addEventListener('compositionend', () => {
      composing = false;
      refreshGhost();
    });
    // Keys typed here must not reach page shortcuts (GitHub's "s", "/" …).
    for (const t of ['keydown', 'keyup', 'keypress'] as const) box.addEventListener(t, (e) => e.stopPropagation());
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closeComposer();
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void submit();
      } else if (e.key === 'Tab' && pending && e.target === ta && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
        // Accept the suggestion; without one, Tab moves on to Save as usual.
        e.preventDefault();
        ta.value = (ta.value + pending).slice(0, ta.maxLength);
        ta.setSelectionRange(ta.value.length, ta.value.length);
        refreshGhost();
      }
    });

    this.layer.append(box);
    this.composer = box;
    // Opens below the target if it fits, else above, on screen. After that it
    // keeps this offset from the target, so it scrolls with the page.
    const r = this.pickedRect() ?? rect;
    const h = box.offsetHeight || 200;
    const below = r.y + r.h + 10;
    const top = below + h < innerHeight - 8 ? below : Math.max(8, r.y - h - 10);
    this.composerDy = Math.min(top, innerHeight - h - 8) - r.y;
    this.placeComposer(r);
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(text.length, text.length); // carried text: caret at the end
    refreshGhost();
  }

  private placeComposer(r: Rect) {
    const box = this.composer!;
    const w = box.offsetWidth || 360;
    box.style.top = `${r.y + this.composerDy}px`;
    box.style.left = `${Math.max(8, Math.min(r.x, innerWidth - w - 8))}px`;
  }

  private closeComposer() {
    this.composer?.remove();
    this.composer = null;
    this.busy = false;
    this.picked = null;
    if (this.host) this.pickedBox.hidden = true;
    this.schedule();
  }

  private buildPill() {
    const pill = el('div', 'pill');
    const dot = el('span', 'dot');
    const label = el('span', '');
    label.innerHTML = '<b>Annotating</b> <span class="muted">· click · select text · Shift-drag</span>';
    const esc = el('kbd', '');
    esc.textContent = 'Esc';
    const done = el('button', '');
    done.textContent = 'Done';
    done.addEventListener('click', () => this.api.exit());
    pill.append(dot, label, esc, done);
    return pill;
  }
}
