import { DEFAULT_PORT, PORT_RANGE } from '@pagenote/shared/constants';
import type { Batch, BatchState, BridgeHealth } from '@pagenote/shared/schema';
import { isChosenSession, sessionLabel, type Bridge, type DiscoverResult, type Settings } from '@pagenote/shared/messages';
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
    if (h.name !== 'pagenote') return null;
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

/** Bridges from 0.2.0 accept a batch's `project` name (older ones reject unknown fields). */
export function takesProjectName(b: Bridge): boolean {
  const [major = 0, minor = 0] = b.version.split('.').map(Number);
  return major > 0 || minor >= 2;
}

/**
 * The bridge the user's notes should go to, or a typed error explaining why
 * not. `projectCwd` is a project's own session: it must be running, with no
 * fallback to another one.
 */
/**
 * The bridge the user's notes should go to, or a typed error explaining why
 * not. A chosen session (a project's own, else the Settings default) is a
 * folder plus, when known, a Claude account: it must be running. Notes never
 * fall back to some other session.
 */
export async function resolveTarget(settings: Settings, project?: { cwd: string | null; account?: string | null }): Promise<Bridge> {
  if (!settings.token) throw new PanelError('Add your bridge token in Settings first.', 'bad_token');
  const { bridges, unauthorized } = await discover(settings.token);
  if (bridges.length === 0 && unauthorized) {
    throw new PanelError('The bridge rejected your token. Paste the one from `pagenote init`.', 'bad_token');
  }
  if (project?.cwd) {
    const own = bridges.find((b) => isChosenSession(b, project.cwd, project.account));
    if (!own) throw new PanelError(`Claude Code isn’t running in ${sessionLabel(project.cwd, project.account)}.`, 'bridge_offline');
    return own;
  }
  if (bridges.length === 0) throw new PanelError('Claude Code isn’t running with the PageNote channel.', 'bridge_offline');
  if (settings.targetCwd) {
    const chosen = bridges.find((b) => isChosenSession(b, settings.targetCwd, settings.targetAccount));
    if (!chosen) {
      throw new PanelError(
        `The session you chose (${sessionLabel(settings.targetCwd, settings.targetAccount)}) isn’t running. Start it, or pick another in Settings.`,
        'bridge_offline',
      );
    }
    return chosen;
  }
  if (bridges.length === 1) return bridges[0]!;
  throw new PanelError('Choose which Claude Code session should receive these notes.', 'no_bridge_selected');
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
  throw new PanelError(`Bridge refused the batch (${res.status}): ${body.issues?.join('; ') ?? body.error ?? 'unknown error'}`);
}

/** Current delivery state: from the session it was sent to, or (if that one
 *  restarted on another port) a session in the same project dir. */
export async function fetchState(cwd: string, port: number, token: string, batchId: string): Promise<BatchState | null> {
  const p = known.some((b) => b.port === port && b.cwd === cwd) ? port : (known.find((b) => b.cwd === cwd)?.port ?? port);
  try {
    const res = await fetch(`${base(p)}/batches/${batchId}`, { headers: auth(token), signal: AbortSignal.timeout(1500) });
    return res.ok ? ((await res.json()) as BatchState) : null;
  } catch {
    return null;
  }
}
