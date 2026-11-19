import { DEFAULT_PORT, PORT_RANGE } from '@kalnote/shared/constants';
import type { Batch, BatchState, BridgeHealth } from '@kalnote/shared/schema';
import { sessionLabel, type Bridge, type DiscoverResult, type NoteProject, type Settings } from '@kalnote/shared/messages';
import { pickSession, sessionKeyOf, type SessionTarget } from '@kalnote/shared/sessions';
import { PanelError } from './state';

/** Client for the localhost bridge. Runs in the service worker, whose
 *  host permissions exempt it from CORS (the bridge sends no CORS headers). */

const base = (port: number) => `http://127.0.0.1:${port}`;
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Last scan, so status polling can follow a session that restarted on another port. */
let known: Bridge[] = [];

async function health(port: number, token: string): Promise<Bridge | 'unauthorized' | null> {
  try {
    const res = await fetch(`${base(port)}/health`, { headers: auth(token), signal: AbortSignal.timeout(500) });
    if (res.status === 401) return 'unauthorized';
    if (!res.ok) return null;
    const h = (await res.json()) as BridgeHealth;
    if (h.name !== 'kalnote') return null;
    const { ok: _ok, name: _name, ...bridge } = h;
    return bridge;
  } catch {
    return null; // nothing listening
  }
}

/** Probes 8790..8799 in parallel. One bridge per running Claude Code session. */
export async function discover(token: string): Promise<DiscoverResult> {
  if (!token) return { bridges: [], unauthorized: false };
  const results = await Promise.all(Array.from({ length: PORT_RANGE }, (_, i) => health(DEFAULT_PORT + i, token)));
  known = results.filter((r): r is Bridge => !!r && r !== 'unauthorized');
  return { bridges: known, unauthorized: results.includes('unauthorized') };
}

/** Which optional wire fields a bridge accepts (its schema is strict: older
 *  bridges reject a batch carrying fields they don't know). */
export function bridgeCaps(b: Bridge): { project: boolean; v3: boolean; v4: boolean; v5: boolean } {
  const [major = 0, minor = 0] = b.version.split('.').map(Number);
  return { project: major > 0 || minor >= 2, v3: major > 0 || minor >= 3, v4: major > 0 || minor >= 4, v5: major > 0 || minor >= 5 };
}

/** Annotation fields added in bridge 0.3.0: page errors, reference, frame, follow-up. */
export const V3_FIELDS = ['logs', 'reference', 'styleDiff', 'frameUrl', 'followUp'] as const;

/** Where a project's notes go: its own session, else the Settings default (null: none chosen). */
export function targetOf(settings: Settings, project?: Pick<NoteProject, 'targetCwd' | 'targetAccount' | 'pinnedSession'> | null): SessionTarget | null {
  if (project?.targetCwd) return { cwd: project.targetCwd, account: project.targetAccount, pinned: project.pinnedSession };
  if (settings.targetCwd) return { cwd: settings.targetCwd, account: settings.targetAccount, pinned: settings.pinnedSession };
  return null;
}

/**
 * The bridge the user's notes should go to, or a typed error explaining why
 * not. A target is a folder plus, when known, a Claude account (optionally
 * pinned to one session): it must be running, and notes never fall back to
 * some other session. Two sessions matching is 'ambiguous_session': the
 * panel asks which (`sessionId` is that answer).
 */
export async function resolveTarget(settings: Settings, target: SessionTarget | null, sessionId?: string): Promise<Bridge> {
  if (!settings.token) throw new PanelError('Add your bridge token in Settings first.', 'bad_token');
  const { bridges, unauthorized } = await discover(settings.token);
  if (bridges.length === 0 && unauthorized) {
    throw new PanelError('The bridge rejected your token. Paste the one from `kalnote init`.', 'bad_token');
  }
  if (sessionId) {
    const picked = bridges.find((b) => sessionKeyOf(b) === sessionId);
    if (!picked) throw new PanelError('That Claude Code session isn’t running anymore.', 'bridge_offline');
    return picked;
  }
  if (!target) {
    if (bridges.length === 0) throw new PanelError('Claude Code isn’t running with the KalNote channel.', 'bridge_offline');
    if (bridges.length === 1) return bridges[0]!;
    throw new PanelError('Choose which Claude Code session should receive these notes.', 'no_bridge_selected');
  }
  const pick = pickSession(bridges, target);
  if ('ok' in pick) return pick.ok;
  if ('missing' in pick) throw new PanelError(`Claude Code isn’t running in ${sessionLabel(target.cwd, target.account)}.`, 'bridge_offline');
  throw new PanelError(
    `${pick.ambiguous.length} Claude Code sessions are running in ${sessionLabel(target.cwd, target.account)}. Choose one.`,
    'ambiguous_session',
  );
}

export async function postBatch(port: number, token: string, batch: Batch): Promise<BatchState> {
  let res: Response;
  try {
    res = await fetch(`${base(port)}/batches`, {
      method: 'POST',
      headers: { ...auth(token), 'Content-Type': 'application/json' },
      body: JSON.stringify(batch),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new PanelError('Couldn’t reach Claude Code. Is the session still open?', 'bridge_offline');
  }
  if (res.status === 202 || res.status === 200) return (await res.json()) as BatchState;
  const body = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
  if (res.status === 401) throw new PanelError('The bridge rejected your token.', 'bad_token');
  if (res.status === 413) throw new PanelError('Batch too large. Send fewer notes or turn screenshots off.', 'too_large');
  if (res.status === 409) throw new PanelError('That Claude Code session restarted. Send again to pick the one running now.', 'bridge_offline');
  throw new PanelError(`Bridge refused the batch (${res.status}): ${body.issues?.join('; ') ?? body.error ?? 'unknown error'}`);
}

/** Current delivery state, from the session it was sent to wherever its port
 *  is now. Batches sent before 0.4 (no sessionId) look for their folder. */
export async function fetchState(entry: { sessionId?: string; cwd: string; port: number }, token: string, batchId: string): Promise<BatchState | null> {
  let p: number;
  if (entry.sessionId) {
    const s = known.find((b) => b.sessionId === entry.sessionId);
    if (!s) return null; // that session isn't running (any more)
    p = s.port;
  } else {
    const { cwd, port } = entry;
    p = known.some((b) => b.port === port && b.cwd === cwd) ? port : (known.find((b) => b.cwd === cwd)?.port ?? port);
  }
  try {
    const res = await fetch(`${base(p)}/batches/${batchId}`, { headers: auth(token), signal: AbortSignal.timeout(1500) });
    return res.ok ? ((await res.json()) as BatchState) : null;
  } catch {
    return null;
  }
}
