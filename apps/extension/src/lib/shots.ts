/**
 * Screenshot crops as JPEG Blobs in IndexedDB. The side panel and the service
 * worker share the extension origin, so both open the same store. Base64 never
 * goes into chrome.storage (quota).
 *
 * Keys: annotation id, or `tmp:<random>` for a crop whose note is still being
 * written (renamed on save, swept after an hour if abandoned).
 */
const DB = 'kalnote';
const STORE = 'shots';
type Row = { blob: Blob; at: number };

let dbp: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbp = null;
      reject(req.error);
    };
  });
  return dbp;
}

async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const req = run(t.objectStore(STORE));
    t.oncomplete = () => resolve(req ? (req.result as T) : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const putShot = (key: string, blob: Blob) => tx('readwrite', (s) => s.put({ blob, at: Date.now() } satisfies Row, key));

export async function getShot(key: string): Promise<Blob | null> {
  const row = (await tx<Row>('readonly', (s) => s.get(key))) ?? null;
  return row?.blob ?? null;
}

export const deleteShots = (keys: string[]) =>
  keys.length ? tx('readwrite', (s) => keys.forEach((k) => s.delete(k))) : Promise.resolve(undefined);

export async function renameShot(from: string, to: string): Promise<boolean> {
  const blob = await getShot(from);
  if (!blob) return false;
  await putShot(to, blob);
  await deleteShots([from]);
  return true;
}

/** Drops `tmp:` crops older than an hour (composer abandoned, tab closed…). */
export async function sweepTmpShots(maxAgeMs = 3_600_000) {
  const d = await db();
  const cutoff = Date.now() - maxAgeMs;
  await new Promise<void>((resolve, reject) => {
    const t = d.transaction(STORE, 'readwrite');
    const req = t.objectStore(STORE).openCursor(IDBKeyRange.bound('tmp:', 'tmp:￿'));
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      if ((c.value as Row).at < cutoff) c.delete();
      c.continue();
    };
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

/** Panel thumbnails: one object URL per key, kept for the panel's lifetime.
 *  A `@version` suffix (`after:ann_x@<capturedAt>`) is part of the cache key
 *  but not of the IndexedDB key, so a re-captured crop shows up fresh. */
const urls = new Map<string, string>();
export async function shotUrl(key: string): Promise<string | null> {
  const hit = urls.get(key);
  if (hit) return hit;
  const blob = await getShot(key.split('@')[0]!);
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  urls.set(key, url);
  return url;
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${blob.type || 'image/jpeg'};base64,${btoa(bin)}`;
}
