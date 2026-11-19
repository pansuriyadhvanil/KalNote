import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { toMarkdown, type Batch, type BatchState, type BatchStatus } from '@pagenote/shared';

/**
 * On-disk batch store under `<project>/.pagenote/batches/<batchId>/`:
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

export class Store {
  readonly root: string;
  readonly batches: string;

  constructor(project: string) {
    this.root = join(project, '.pagenote');
    this.batches = join(this.root, 'batches');
  }

  private ensure() {
    mkdirSync(this.batches, { recursive: true });
    const ignore = join(this.root, '.gitignore');
    if (!existsSync(ignore)) writeFileSync(ignore, '*\n');
  }

  dir(id: string) {
    return join(this.batches, id);
  }

  contentPath(id: string) {
    return join(this.dir(id), 'content.md');
  }

  /** Writes the batch into a temp dir and renames it into place, so a batch is
   *  either fully there or absent. A rename onto an existing dir fails, and
   *  that is how a re-sent batchId is detected. */
  save(batch: Batch, footer: (id: string) => string): { created: boolean; state: BatchState } {
    this.ensure();
    const final = this.dir(batch.batchId);
    if (existsSync(final)) return { created: false, state: this.state(batch.batchId)! };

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

  pending(): string[] {
    if (!existsSync(this.batches)) return [];
    return readdirSync(this.batches, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && existsSync(join(this.batches, d.name, 'pending')))
      .map((d) => d.name)
      .sort((a, b) => (this.state(a)?.updatedAt ?? '').localeCompare(this.state(b)?.updatedAt ?? ''));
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
  const dir = process.env.PAGENOTE_HOME || join(homedir(), '.pagenote');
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
