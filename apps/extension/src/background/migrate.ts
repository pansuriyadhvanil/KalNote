import { LEGACY_KEYS, type Draft, type HistoryEntry, type NoteProject } from '@kalnote/shared/messages';
import { done, tx } from '@/lib/db';

/** chrome.storage.local `schema`: 2 once notes, history and projects live in IndexedDB. */
export const SCHEMA = 2;

/**
 * 0.3 kept notes, history and projects as whole arrays in chrome.storage.local.
 * Copies them into IndexedDB in one transaction, checks every record landed,
 * and only then marks the move done. The old keys are left in place (removed
 * in a later version), so a failure loses nothing: it throws and the next
 * wake tries again. `put` by id makes a retry idempotent.
 */
export async function migrate(): Promise<void> {
  const r = await chrome.storage.local.get(['schema', LEGACY_KEYS.drafts, LEGACY_KEYS.history, LEGACY_KEYS.projects]);
  if (Number(r.schema) >= SCHEMA) return;
  const drafts = (r[LEGACY_KEYS.drafts] as Draft[] | undefined) ?? [];
  const history = (r[LEGACY_KEYS.history] as HistoryEntry[] | undefined) ?? [];
  const projects = (r[LEGACY_KEYS.projects] as NoteProject[] | undefined) ?? [];

  const counts = await tx(['notes', 'batches', 'projects'], 'readwrite', async (t) => {
    for (const d of drafts) t.objectStore('notes').put(d);
    for (const h of history) t.objectStore('batches').put(h);
    for (const p of projects) t.objectStore('projects').put(p);
    return Promise.all((['notes', 'batches', 'projects'] as const).map((s) => done(t.objectStore(s).count())));
  });
  const [notes, batches, projs] = counts;
  if (notes! < drafts.length || batches! < history.length || projs! < projects.length) {
    throw new Error(`migration incomplete: ${notes}/${drafts.length} notes, ${batches}/${history.length} batches, ${projs}/${projects.length} projects`);
  }
  await chrome.storage.local.set({ schema: SCHEMA });
  if (drafts.length || history.length || projects.length) {
    console.info(`[kalnote] moved ${drafts.length} notes, ${history.length} batches and ${projects.length} projects to IndexedDB`);
  }
}
