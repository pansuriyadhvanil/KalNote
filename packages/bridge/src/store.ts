import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { toMarkdown, type Batch, type BatchState, type BatchStatus } from '@kalnote/shared';

/**
 * On-disk batch store under `<project>/.kalnote/sessions/<sessionId>/batches/<batchId>/`
 * (0.3 and earlier: `<project>/.kalnote/batches/<batchId>/`, still read):
 *   batch.json   validated batch, screenshots stripped
 *   content.md   what Claude receives
 *   ann_NN.jpg   screenshot crops (absolute paths are in content.md)
 *   state.json   BatchState, written via temp file + rename
 *   pending      marker. The ack tool renames it to `acked`, the hook to `claimed`.
 *                Whichever rename lands first owns delivery.
 */

const RANK: Record<BatchStatus, number> = { accepted: 0, injected: 1, received: 2, done: 3 };

export function projectDir(): string {
  return process.env.CLAUDE_PROJECT_DIR || process.cwd();
}

/** Which Claude account this session runs under: CLAUDE_CONFIG_DIR "~/.claude-work" → "work". */
export function accountName(): string {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  if (!dir) return 'default';
  return basename(dir.replace(/[\\/]+$/, '')).replace(/^\.?claude-?/, '') || 'default';
}

/**
 * One running bridge = one Claude Code session. Each gets its own inbox,
 * `<project>/.kalnote/sessions/<sessionId>/`, so two sessions in the same
 * folder never see (or claim) each other's batches. `owner.json` says whose
 * inbox it is: `claudePid` (Claude Code's process, exported as CLAUDE_PID to
 * the bridge and to hooks alike) is how a hook finds its own session.
 */
export type Owner = {
  sessionId: string;
  claudePid: number | null;
  claudeSessionId: string | null;
  account: string;
  startedAt: string;
  port?: number;
};

/** A session counts as live while its Claude Code process exists, or (no pid
 *  known) while its bridge keeps touching owner.json. */
const HEARTBEAT_MS = 60_000;
const STALE_MS = 3 * HEARTBEAT_MS;
const PRUNE_AFTER_MS = 7 * 24 * 3_600_000;

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'; // exists, just not ours to signal
  }
}

const sessionsDir = (project: string) => join(project, '.kalnote', 'sessions');
const ownerFile = (project: string, sessionId: string) => join(sessionsDir(project), sessionId, 'owner.json');

export function writeOwner(project: string, owner: Owner) {
  mkdirSync(join(sessionsDir(project), owner.sessionId), { recursive: true });
  writeFileSync(ownerFile(project, owner.sessionId), JSON.stringify(owner, null, 2));
}

/** Keeps a pid-less owner looking alive. */
export function touchOwner(project: string, sessionId: string) {
  const f = ownerFile(project, sessionId);
  const now = new Date();
  try {
    utimesSync(f, now, now);
  } catch {
    /* removed meanwhile */
  }
}

/** Every session that ever had an inbox here, with whether it is running now. */
export function listSessions(project: string): (Owner & { live: boolean })[] {
  const dir = sessionsDir(project);
  if (!existsSync(dir)) return [];
  const out: (Owner & { live: boolean })[] = [];
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const f = ownerFile(project, d.name);
    try {
      const owner = JSON.parse(readFileSync(f, 'utf8')) as Owner;
      const live = owner.claudePid ? pidAlive(owner.claudePid) : Date.now() - statSync(f).mtimeMs < STALE_MS;
      out.push({ ...owner, live });
    } catch {
      /* half-written or foreign: skip */
    }
  }
  return out;
}

/** Drops inboxes of sessions that ended long ago with nothing left to deliver. */
export function pruneSessions(project: string, keep: string) {
  for (const s of listSessions(project)) {
    if (s.sessionId === keep || s.live) continue;
    const store = new Store(project, s.sessionId);
    if (store.pending().length) continue;
    try {
      if (Date.now() - statSync(ownerFile(project, s.sessionId)).mtimeMs < PRUNE_AFTER_MS) continue;
      rmSync(join(sessionsDir(project), s.sessionId), { recursive: true, force: true });
    } catch {
      /* in use or gone */
    }
  }
}

/** The project's git branch from .git/HEAD (no process spawn); a short SHA when detached. */
export function gitBranch(project: string): string | undefined {
  try {
    let git = join(project, '.git');
    if (statSync(git).isFile()) {
      // Worktree: ".git" is a file pointing at the real git dir.
      const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(git, 'utf8'));
      if (!m) return undefined;
      git = resolve(project, m[1]!.trim());
    }
    const head = readFileSync(join(git, 'HEAD'), 'utf8').trim();
    const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
    return (ref ? ref[1]! : head.slice(0, 7)).slice(0, 80);
  } catch {
    return undefined;
  }
}

export class Store {
  readonly root: string;
  /** This session's inbox (or, without a session, the 0.3 shared folder). */
  readonly batches: string;
  /** The 0.3 shared folder: still read so batches sent before 0.4 drain. */
  readonly legacy: string;

  constructor(project: string, sessionId?: string) {
    this.root = join(project, '.kalnote');
    this.legacy = join(this.root, 'batches');
    this.batches = sessionId ? join(this.root, 'sessions', sessionId, 'batches') : this.legacy;
  }

  private ensure() {
    mkdirSync(this.batches, { recursive: true });
    const ignore = join(this.root, '.gitignore');
    if (!existsSync(ignore)) writeFileSync(ignore, '*\n');
  }

  /** Where a batch lives: this inbox, else the legacy folder, else (new) this inbox. */
  dir(id: string) {
    const own = join(this.batches, id);
    if (existsSync(own) || this.batches === this.legacy) return own;
    const old = join(this.legacy, id);
    return existsSync(old) ? old : own;
  }

  contentPath(id: string) {
    return join(this.dir(id), 'content.md');
  }

  /** Writes the batch into a temp dir and renames it into place, so a batch is
   *  either fully there or absent. A rename onto an existing dir fails, and
   *  that is how a re-sent batchId is detected. */
  save(batch: Batch, footer: (id: string) => string): { created: boolean; state: BatchState } {
    this.ensure();
    const known = this.dir(batch.batchId);
    if (existsSync(known)) return { created: false, state: this.state(batch.batchId)! };
    const final = join(this.batches, batch.batchId);

    const tmp = join(this.batches, `.tmp-${batch.batchId}-${randomBytes(4).toString('hex')}`);
    mkdirSync(tmp);
    try {
      const shotPaths: Record<string, string> = {};
      const stripped = batch.annotations.map((a, i) => {
        const { screenshot, ...rest } = a;
        if (screenshot) {
          const file = `ann_${String(i + 1).padStart(2, '0')}.jpg`;
          writeFileSync(join(tmp, file), Buffer.from(screenshot.slice(screenshot.indexOf(',') + 1), 'base64'));
          shotPaths[a.id] = join(final, file).replaceAll('\\', '/');
        }
        return rest;
      });
      const state: BatchState = { batchId: batch.batchId, status: 'accepted', updatedAt: new Date().toISOString() };
      writeFileSync(join(tmp, 'batch.json'), JSON.stringify({ ...batch, annotations: stripped }, null, 2));
      writeFileSync(join(tmp, 'content.md'), toMarkdown(batch, shotPaths) + footer(batch.batchId));
      writeFileSync(join(tmp, 'state.json'), JSON.stringify(state));
      writeFileSync(join(tmp, 'pending'), '');
      renameSync(tmp, final);
      return { created: true, state };
    } catch (err) {
      rmSync(tmp, { recursive: true, force: true });
      if (existsSync(final)) return { created: false, state: this.state(batch.batchId)! };
      throw err;
    }
  }

  state(id: string): BatchState | null {
    try {
      return JSON.parse(readFileSync(join(this.dir(id), 'state.json'), 'utf8')) as BatchState;
    } catch {
      return null;
    }
  }

  /** Moves status forward only (an `injected` from the hook never undoes a `done`). */
  setState(id: string, status: BatchStatus, summary?: string): BatchState | null {
    const prev = this.state(id);
    if (!prev) return null;
    if (RANK[status] < RANK[prev.status]) return prev;
    const next: BatchState = {
      ...prev,
      status,
      ...(summary ? { summary } : {}),
      updatedAt: new Date().toISOString(),
    };
    const file = join(this.dir(id), 'state.json');
    const tmp = `${file}.${randomBytes(4).toString('hex')}`;
    writeFileSync(tmp, JSON.stringify(next));
    renameSync(tmp, file);
    return next;
  }

  /** Atomic claim of the `pending` marker. True only for the first caller. */
  claim(id: string, as: 'acked' | 'claimed'): boolean {
    try {
      renameSync(join(this.dir(id), 'pending'), join(this.dir(id), as));
      return true;
    } catch {
      return false;
    }
  }

  /** Unclaimed batches in this inbox (`legacy`: and in the 0.3 shared folder), oldest first. */
  pending({ legacy = false } = {}): string[] {
    const dirs = legacy && this.batches !== this.legacy ? [this.batches, this.legacy] : [this.batches];
    const ids = dirs.flatMap((dir) =>
      existsSync(dir)
        ? readdirSync(dir, { withFileTypes: true })
            .filter((d) => d.isDirectory() && !d.name.startsWith('.') && existsSync(join(dir, d.name, 'pending')))
            .map((d) => d.name)
        : [],
    );
    return ids.sort((a, b) => (this.state(a)?.updatedAt ?? '').localeCompare(this.state(b)?.updatedAt ?? ''));
  }

  content(id: string): string | null {
    try {
      return readFileSync(this.contentPath(id), 'utf8');
    } catch {
      return null;
    }
  }
}

/** Per-install shared secret: the extension sends it as a Bearer token. */
export function ensureToken(): string {
  const dir = process.env.KALNOTE_HOME || join(homedir(), '.kalnote');
  const file = join(dir, 'token');
  try {
    const t = readFileSync(file, 'utf8').trim();
    if (t) return t;
  } catch {
    /* first run */
  }
  mkdirSync(dir, { recursive: true });
  const token = randomBytes(32).toString('base64url');
  try {
    writeFileSync(file, token + '\n', { flag: 'wx', mode: 0o600 });
    return token;
  } catch {
    // Another bridge created it between our read and write: use theirs.
    return readFileSync(file, 'utf8').trim();
  }
}

/** Appended to content.md: tells Claude how to report back. */
export function ackFooter(id: string): string {
  return [
    '',
    '---',
    '',
    `When you start on this batch, call the \`acknowledge_annotation_batch\` tool with batch_id \`${id}\` and status \`received\`.`,
    'When you have finished, call it again with status `done` and a one-line summary of what you changed.',
    '',
  ].join('\n');
}
