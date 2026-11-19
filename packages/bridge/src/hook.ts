import { readFileSync } from 'node:fs';
import { Store } from './store';

/**
 * UserPromptSubmit fallback: attaches batches nobody has picked up yet to the
 * prompt the user just submitted. Claiming renames `pending`, so each batch is
 * injected at most once. Must always exit 0: exit 2 would block the prompt.
 */
const INLINE_LIMIT = 9000; // Claude Code caps additionalContext at 10k chars

try {
  let input: { cwd?: string } = {};
  try {
    input = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    /* no stdin: fall back to env/cwd */
  }
  const store = new Store(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());

  const claimed: { id: string; md: string }[] = [];
  for (const id of store.pending()) {
    if (!store.claim(id, 'claimed')) continue;
    store.setState(id, 'injected');
    claimed.push({ id, md: store.content(id) ?? '' });
  }

  if (claimed.length) {
    const inline = claimed.map((c) => c.md).join('\n\n');
    const context =
      inline.length <= INLINE_LIMIT
        ? inline
        : [
            `PageNote: the user sent ${claimed.length} annotation batch${claimed.length > 1 ? 'es' : ''} from the browser. They are too long to inline.`,
            'Read each file in full before acting:',
            ...claimed.map((c) => `- batch ${c.id}: ${store.contentPath(c.id).replaceAll('\\', '/')}`),
          ].join('\n');
    process.stdout.write(
      JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } }),
    );
  }
} catch (err) {
  console.error('[pagenote hook]', err);
}
process.exit(0);
