import type { Rect } from '@pagenote/shared/schema';

/** Chrome allows about two captureVisibleTab calls per second per window. */
const MIN_GAP_MS = 550;
const MAX_SIDE = 1600;

let queue: Promise<unknown> = Promise.resolve();
let last = 0;

function throttled<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const wait = last + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      return await fn();
    } finally {
      last = Date.now();
    }
  });
  queue = run.catch(() => {});
  return run;
}

/**
 * Captures the visible tab and crops `rect` (viewport CSS px) out of it as a
 * JPEG. The scale comes from the real bitmap width over the viewport width,
 * not devicePixelRatio, so it stays right under browser zoom and OS scaling.
 * Only the on-screen part of the rect can be captured.
 */
export function captureCrop(windowId: number, rect: Rect, viewport: { w: number; h: number }): Promise<Blob | null> {
  return throttled(async () => {
    const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
    const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
    const scale = bitmap.width / viewport.w;

    const x = Math.max(0, rect.x);
    const y = Math.max(0, rect.y);
    const w = Math.min(viewport.w, rect.x + rect.w) - x;
    const h = Math.min(viewport.h, rect.y + rect.h) - y;
    if (w < 2 || h < 2) return null;

    const sx = Math.round(x * scale);
    const sy = Math.round(y * scale);
    const sw = Math.min(bitmap.width - sx, Math.round(w * scale));
    const sh = Math.min(bitmap.height - sy, Math.round(h * scale));
    const fit = Math.min(1, MAX_SIDE / Math.max(sw, sh));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(sw * fit)), Math.max(1, Math.round(sh * fit)));
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff'; // JPEG has no alpha
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  });
}
