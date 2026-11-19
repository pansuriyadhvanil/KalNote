/**
 * The extension's IndexedDB (`kalnote`), shared by the service worker and the
 * side panel (same extension origin; content scripts can't open it and ask
 * the worker instead). The worker is the only writer.
 *
 *   v1  shots     screenshot crops (Blob), keyed by annotation id / tmp:… / after:…
 *   v2  projects  NoteProject, keyPath id
 *       notes     Draft (unsent notes), keyPath id, by projectId / pageUrl
 *       batches   HistoryEntry (sent batches), keyPath batchId, by submittedAt
 *
 * One record per note / batch, so a change touches one record instead of
 * rewriting (and broadcasting) every note there is.
 */
const NAME = 'kalnote';
const VERSION = 2;

export type StoreName = 'shots' | 'projects' | 'notes' | 'batches';

let dbp: Promise<IDBDatabase> | null = null;

export function db(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('shots')) d.createObjectStore('shots');
      if (!d.objectStoreNames.contains('projects')) d.createObjectStore('projects', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('notes')) {
        const s = d.createObjectStore('notes', { keyPath: 'id' });
        s.createIndex('projectId', 'projectId');
        s.createIndex('pageUrl', 'pageUrl');
      }
      if (!d.objectStoreNames.contains('batches')) d.createObjectStore('batches', { keyPath: 'batchId' }).createIndex('submittedAt', 'submittedAt');
    };
    req.onsuccess = () => {
      const d = req.result;
      // A newer version opening elsewhere (extension updated): let it, reopen on next use.
      d.onversionchange = () => {
        d.close();
        dbp = null;
      };
      resolve(d);
    };
    req.onerror = () => {
      dbp = null;
      reject(req.error);
    };
  });
  return dbp;
}

/** Resolves once a request succeeds. */
export const done = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

/**
 * Runs `fn` in one transaction and resolves with its result once the
 * transaction has committed (so a write is durable before anyone is told).
 * `fn` must only await requests of this transaction, never other work.
 */
export async function tx<T>(stores: StoreName | StoreName[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => Promise<T> | T): Promise<T> {
  const t = (await db()).transaction(stores, mode);
  const committed = new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error('transaction aborted'));
  });
  let result!: T;
  try {
    result = await fn(t);
  } catch (err) {
    try {
      t.abort();
    } catch {
      /* already finished */
    }
    throw err;
  }
  await committed;
  return result;
}

export const getAll = <T>(store: StoreName) => tx(store, 'readonly', (t) => done(t.objectStore(store).getAll() as IDBRequest<T[]>));
