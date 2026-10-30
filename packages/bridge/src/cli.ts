import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureToken } from './store';

const here = dirname(fileURLToPath(import.meta.url)).replaceAll('\\', '/');
const TOOLS = ['acknowledge_annotation_batch', 'get_annotation_batch', 'list_pending_annotation_batches'].map(
  (t) => `mcp__kalnote__${t}`,
);
const LAUNCH = 'claude --dangerously-load-development-channels server:kalnote';

type Json = Record<string, any>;

function readJson(file: string): Json {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // Never overwrite a file we can't parse: it may hold the user's config.
    console.error(`Could not parse ${file}. Fix or remove it, then run init again.`);
    process.exit(1);
  }
}

function writeJson(file: string, data: Json) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

/** Merges the KalNote server, hook and tool permissions into the current project. */
function init() {
  const cwd = process.cwd();

  const mcpFile = join(cwd, '.mcp.json');
  const mcp = readJson(mcpFile);
  mcp.mcpServers ??= {};
  mcp.mcpServers.kalnote = { command: 'node', args: [`${here}/index.js`] };
  writeJson(mcpFile, mcp);

  const settingsFile = join(cwd, '.claude', 'settings.json');
  const settings = readJson(settingsFile);
  const hookCmd = `node "${here}/hook.js"`;
  settings.hooks ??= {};
  settings.hooks.UserPromptSubmit ??= [];
  const groups: Json[] = settings.hooks.UserPromptSubmit;
  // Matches ours even if the repo moved (then the path is refreshed below).
  const ours = (h: Json) => /kalnote.*[\\/]hook\.js/i.test(String(h.command ?? ''));
  for (const g of groups) for (const h of g.hooks ?? []) if (ours(h)) h.command = hookCmd;
  const present = groups.some((g) => (g.hooks ?? []).some(ours));
  if (!present) groups.push({ hooks: [{ type: 'command', command: hookCmd, timeout: 10 }] });
  settings.permissions ??= {};
  settings.permissions.allow ??= [];
  for (const t of TOOLS) if (!settings.permissions.allow.includes(t)) settings.permissions.allow.push(t);
  writeJson(settingsFile, settings);

  console.log(`KalNote is set up in ${cwd}

  .mcp.json              kalnote MCP server -> ${here}/index.js
  .claude/settings.json  UserPromptSubmit fallback hook + tool permissions

Start Claude Code here with the channel enabled:

  ${LAUNCH}

Paste this token into the KalNote side panel (Settings → Bridge token):

  ${ensureToken()}
`);
}

const cmd = process.argv[2];
if (cmd === 'token') console.log(ensureToken());
else if (cmd === 'init') init();
else {
  console.log(`Usage: node ${here}/cli.js <command>

  init    configure the current directory's Claude Code project for KalNote
  token   print the bridge auth token for the extension`);
  process.exit(cmd ? 1 : 0);
}
