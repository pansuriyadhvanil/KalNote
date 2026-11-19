import { readFileSync } from 'node:fs';
import { listSessions, Store } from './store';

/**
 * UserPromptSubmit fallback: attaches batches nobody has picked up yet to the
 * prompt the user just submitted. Claiming renames `pending`, so each batch is
 * injected at most once. Must always exit 0: exit 2 would block the prompt.
 *
 * Only ever this session's batches. Two Claude sessions can share a folder,
 * so the hook finds its own inbox by Claude Code's pid (CLAUDE_PID, which
 * Claude Code exports to its hooks and to the bridge alike). Without it, it
 * delivers only when exactly one session is running here: a batch must never
 * land in a session it wasn't sent to.
 */
const INLINE_LIMIT = 9000; // Claude Code caps additionalContext at 10k chars

try {
  let input: { cwd?: string } = {};
  try {
    input = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    /* no stdin: fall back to env/cwd */
  }
  const project = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const pid = Number(process.env.CLAUDE_PID) || null;
  const sessions = listSessions(project);
  const live = sessions.filter((s) => s.live);
  // By pid when both sides know it; otherwise only an unambiguous single live session
  // (a live session recorded with a *different* pid is someone else's).
  const byPid = pid ? sessions.find((s) => s.claudePid === pid) : undefined;
  const only = live.length === 1 && (!pid || !live[0]!.claudePid) ? live[0] : undefined;
  const mine = byPid ?? only;

  const stores: Store[] = [];
  if (mine) stores.push(new Store(project, mine.sessionId));
  // Batches from before 0.4 have no owner: only when no other session could be meant.
  const legacyIsMine = live.length === 0 || (live.length === 1 && live[0] === mine);
  if (legacyIsMine) stores.push(new Store(project));

  const claimed: { id: string; md: string; path: string }[] = [];
  for (const store of stores) {
    for (const id of store.pending()) {
      if (!store.claim(id, 'claimed')) continue;
      store.setState(id, 'injected');
      claimed.push({ id, md: store.content(id) ?? '', path: store.contentPath(id) });
    }
  }

  if (claimed.length) {
    const inline = claimed.map((c) => c.md).join('\n\n');
    const context =
      inline.length <= INLINE_LIMIT
        ? inline
        : [
            `KalNote: the user sent ${claimed.length} annotation batch${claimed.length > 1 ? 'es' : ''} from the browser. They are too long to inline.`,
            'Read each file in full before acting:',
            ...claimed.map((c) => `- batch ${c.id}: ${c.path.replaceAll('\\', '/')}`),
          ].join('\n');
    process.stdout.write(
      JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } }),
    );
  }
} catch (err) {
  console.error('[kalnote hook]', err);
}
process.exit(0);
