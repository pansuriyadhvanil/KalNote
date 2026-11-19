import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureToken } from './store';
import { VERSION } from './version';

const CLI = fileURLToPath(import.meta.url).replaceAll('\\', '/');
const TOOLS = ['acknowledge_annotation_batch', 'get_annotation_batch', 'list_pending_annotation_batches'].map(
  (t) => `mcp__pagenote__${t}`,
);
const LAUNCH = 'claude --dangerously-load-development-channels server:pagenote';
// Absolute node + CLI paths: Claude Code may start without your shell's PATH
// (nvm etc.), and a bare `node` then fails with ENOENT. Re-run init after
// upgrading Node.
const q = (s: string) => `"${s.replaceAll('"', '\\"')}"`;
const HOOK_CMD = `${q(process.execPath)} ${q(CLI)} hook`;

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

/** Adds (or refreshes) the UserPromptSubmit fallback hook and tool permissions in a settings.json. */
function addHookAndTools(settingsFile: string) {
  const settings = readJson(settingsFile);
  settings.hooks ??= {};
  settings.hooks.UserPromptSubmit ??= [];
  const groups: Json[] = settings.hooks.UserPromptSubmit;
  // Ours in any form: the old `node ".../hook.js"` or `"<node>" ".../cli.js" hook`,
  // even if the install moved. Refresh them all to the current command.
  const ours = (h: Json) => /pagenote.*([\\/]hook\.js|cli\.js"?\s+hook)/i.test(String(h.command ?? ''));
  for (const g of groups) for (const h of g.hooks ?? []) if (ours(h)) h.command = HOOK_CMD;
  // Keep one: drop duplicates a repeated init or an older version may have left.
  let seen = false;
  for (const g of groups) {
    g.hooks = (g.hooks ?? []).filter((h: Json) => !ours(h) || (seen ? false : (seen = true)));
  }
  settings.hooks.UserPromptSubmit = groups.filter((g) => (g.hooks ?? []).length > 0);
  if (!seen) settings.hooks.UserPromptSubmit.push({ hooks: [{ type: 'command', command: HOOK_CMD, timeout: 10 }] });
  settings.permissions ??= {};
  settings.permissions.allow ??= [];
  for (const t of TOOLS) if (!settings.permissions.allow.includes(t)) settings.permissions.allow.push(t);
  writeJson(settingsFile, settings);
}

function tokenNote() {
  return `Start Claude Code with the channel enabled:

  ${LAUNCH}

Paste this token into the PageNote side panel (Settings → Bridge token):

  ${ensureToken()}
`;
}

/** Merges the PageNote server, hook and tool permissions into the current project. */
function initProject() {
  const cwd = process.cwd();

  const mcpFile = join(cwd, '.mcp.json');
  const mcp = readJson(mcpFile);
  mcp.mcpServers ??= {};
  mcp.mcpServers.pagenote = { command: process.execPath, args: [CLI, 'serve'] };
  writeJson(mcpFile, mcp);
  addHookAndTools(join(cwd, '.claude', 'settings.json'));

  console.log(`PageNote is set up in ${cwd}

  .mcp.json              pagenote MCP server -> ${CLI} serve
  .claude/settings.json  UserPromptSubmit fallback hook + tool permissions

${tokenNote()}`);
}

/** Sets PageNote up for every project of one Claude account (user scope). */
function initGlobal(args: string[]) {
  const i = args.indexOf('--config-dir');
  const custom = i >= 0 ? args[i + 1] : process.env.CLAUDE_CONFIG_DIR;
  const configDir = resolve(custom || join(homedir(), '.claude'));
  // Only pass CLAUDE_CONFIG_DIR for a non-default account: for the default one
  // Claude Code keeps its user config in ~/.claude.json, not ~/.claude/.claude.json.
  const env = { ...process.env, ...(custom ? { CLAUDE_CONFIG_DIR: configDir } : {}) };

  spawnSync('claude', ['mcp', 'remove', '--scope', 'user', 'pagenote'], { env, stdio: 'ignore' });
  const add = spawnSync('claude', ['mcp', 'add', '--scope', 'user', 'pagenote', '--', process.execPath, CLI, 'serve'], {
    env,
    encoding: 'utf8',
  });
  addHookAndTools(join(configDir, 'settings.json'));

  console.log(`PageNote is set up for every project of ${configDir}

  settings.json  UserPromptSubmit fallback hook + tool permissions`);
  if (add.status === 0) console.log('  MCP server     registered at user scope as "pagenote"');
  else {
    console.log('  MCP server     could not run `claude mcp add` (is `claude` on your PATH?). Run this yourself:');
    console.log(`    ${custom ? `CLAUDE_CONFIG_DIR=${q(configDir)} ` : ''}claude mcp add --scope user pagenote -- ${q(process.execPath)} ${q(CLI)} serve`);
  }
  console.log(`\n${tokenNote()}`);
}

const HELP = `pagenote ${VERSION}: the bridge between the PageNote Chrome extension and Claude Code.

Usage: pagenote <command>

  init                      Set up the current project (.mcp.json + fallback hook).
  init --global [--config-dir DIR]
                            Set up every project of a Claude account at once.
  token                     Print the token to paste into the extension's Settings.
  serve                     The MCP server Claude Code runs (stdio). Not for direct use.
  hook                      The UserPromptSubmit fallback hook. Not for direct use.
  --version                 Print the version.

Then start Claude Code with: ${LAUNCH}`;

const [cmd = '', ...rest] = process.argv.slice(2);
switch (cmd) {
  case 'serve':
    await import('./index');
    break;
  case 'hook':
    await import('./hook');
    break;
  case 'init':
    if (rest.includes('--global')) initGlobal(rest);
    else initProject();
    break;
  case 'token':
    console.log(ensureToken());
    break;
  case '--version':
  case '-v':
    console.log(VERSION);
    break;
  default:
    console.log(HELP);
    if (cmd && cmd !== 'help' && cmd !== '--help' && cmd !== '-h') process.exit(1);
}
