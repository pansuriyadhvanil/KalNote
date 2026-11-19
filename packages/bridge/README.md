# pagenote

The bridge between the **PageNote** Chrome extension and **Claude Code**.

You annotate a live web page in Chrome's side panel: click an element, select text, or Shift-drag a region, and write what should change. You pick the notes to send, and they arrive in your **already running** Claude Code session, which implements them in your repo. Claude reports back, so the panel shows *waiting → acknowledged → done*.

This package is the Claude Code side: an MCP server with a [channel](https://code.claude.com/docs/en/channels), a small localhost API the extension talks to, and a prompt-hook fallback. The Chrome extension lives in the [PageNote repository](https://github.com/pansuriyadhvanil/KalNote). For now, build it from there and load it unpacked.


## Install

Needs Node.js 20+, Chrome 116+, and Claude Code.

```bash
npm install -g pagenote
```

Then connect a project, either one project or all of them:

```bash
cd your-project
pagenote init              # this project: writes .mcp.json + .claude/settings.json
pagenote init --global     # every project of your Claude account
```

`init` merges its entries without overwriting anything else, and you can run it again safely. Re-run it after upgrading Node.js: it records absolute paths, so Claude Code finds Node even without your shell's PATH (nvm etc.).

Several Claude accounts? Run `CLAUDE_CONFIG_DIR=~/.claude-work pagenote init --global` once per account.

## Use

1. Start Claude Code with the channel, so notes arrive live:
   ```bash
   claude --dangerously-load-development-channels server:pagenote
   ```
   Tip: `alias claude='claude --dangerously-load-development-channels server:pagenote'`. Without the flag, notes still arrive, attached to your next prompt.
2. Print the bridge token and paste it into the extension (**Settings → Bridge token**), then click **Test connection**:
   ```bash
   pagenote token
   ```
3. In Chrome, turn on **Annotate**, make notes, select them and click **Send to Claude Code**.

## Commands

| Command | |
|---|---|
| `pagenote init` | Set up the current project |
| `pagenote init --global [--config-dir DIR]` | Set up every project of a Claude account |
| `pagenote token` | Print the token for the extension |
| `pagenote serve` | The MCP server Claude Code runs (not for direct use) |
| `pagenote hook` | The prompt-hook fallback (not for direct use) |

Claude gets three tools: `acknowledge_annotation_batch`, `get_annotation_batch` and `list_pending_annotation_batches`.

## Troubleshooting

| The extension says | Fix |
|---|---|
| "Claude Code isn't running with the PageNote channel" | No session is running with PageNote. Check `/mcp` in Claude Code; if pagenote failed, run `pagenote init` again and restart the session. |
| "The bridge rejected your token" | Paste the output of `pagenote token` into Settings again. |
| Notes only arrive with your next prompt | Start Claude Code with `--dangerously-load-development-channels server:pagenote`. |

Batches are stored in your project under `.pagenote/` (git-ignored automatically). The token lives in `~/.pagenote/token`. Everything stays on your machine. The bridge listens on `127.0.0.1` only, ports 8790–8799.

## Licence

MIT
