/**
 * Which running Claude Code session a batch goes to. Pure and import-free, so
 * `node --test` runs it as-is (packages/shared/test/sessions.test.ts).
 *
 * A target is a folder + Claude account ("any session there"), optionally
 * pinned to one session. Two sessions can match the same folder + account:
 * that is reported as ambiguous so the user picks, never guessed.
 */

/** What /health tells about a running bridge (the fields this needs). */
export type SessionLike = {
  cwd: string;
  port: number;
  project?: string;
  account?: string;
  sessionId?: string;
  startedAt?: string;
  branch?: string;
};

export type SessionTarget = {
  cwd: string;
  /** null/undefined: any account in that folder. */
  account?: string | null;
  /** A session the user chose to stick with. If it isn't running, folder + account applies. */
  pinned?: string | null;
};

export type SessionPick<B> = { ok: B } | { missing: true } | { ambiguous: B[] };

const time = (iso: string | undefined) => (iso ? Date.parse(iso) || 0 : 0);

export function pickSession<B extends SessionLike>(bridges: B[], target: SessionTarget): SessionPick<B> {
  if (target.pinned) {
    const pinned = bridges.find((b) => b.sessionId === target.pinned);
    if (pinned) return { ok: pinned };
  }
  const matches = bridges.filter((b) => b.cwd === target.cwd && (!target.account || (b.account ?? 'default') === target.account));
  if (matches.length === 0) return { missing: true };
  if (matches.length === 1) return { ok: matches[0]! };
  return { ambiguous: [...matches].sort((a, b) => time(b.startedAt) - time(a.startedAt)) }; // newest first
}

/** A stable key for one running session: its id, or (bridges before 0.4) its port. */
export const sessionKeyOf = (b: SessionLike) => b.sessionId ?? `port:${b.port}`;

const hhmm = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** "kalnote · work · ⎇ main · 10:42": enough to tell two sessions in one folder apart. */
export function bridgeLabel(b: SessionLike): string {
  const folder = b.cwd.split(/[\\/]/).filter(Boolean).pop() ?? b.cwd;
  const parts = [folder];
  if (b.account && b.account !== 'default') parts.push(b.account);
  if (b.branch) parts.push(`⎇ ${b.branch}`);
  const at = b.startedAt ? hhmm(b.startedAt) : '';
  if (at) parts.push(at);
  return parts.join(' · ');
}
