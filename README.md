# KalNote

You annotate a live web page in a Chrome side panel, pick the notes you want, and click **Send to Claude Code**. The notes arrive in your **already running** Claude Code session, and Claude implements them in your repo.

- **Capture:** click an element, select text, or Shift-drag a region. Each note carries locator hints (data-testid, label, text, a stable selector, React/Vue/Svelte component names) and, optionally, a cropped screenshot.
- **You decide when to send.** Notes stay local drafts until you select them and press Send.
- **Delivery:**
  - A [Claude Code channel](https://code.claude.com/docs/en/channels) pushes the batch into the open session.
  - If channels are off, a `UserPromptSubmit` hook attaches the batch to your next prompt instead.
  - Claude reports back through an MCP tool, so the panel shows *waiting → Claude acknowledged → done* honestly. A 2xx from the bridge never counts as "received".

The design reasoning is in [`docs/research.md`](docs/research.md).

## Setup

You need Node 20 or later, Chrome 116 or later, and Claude Code signed in with claude.ai or a Console API key. Channels are a research preview: they're unavailable on Bedrock, Vertex and Foundry, and Team/Enterprise orgs need `channelsEnabled`.

1. **Build** (repo root):
   ```sh
   npm install
   npm run build
   ```
2. **Load the extension.** Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select `apps/extension/dist`. Pin KalNote; clicking it opens the side panel.
3. **Connect a project.** Install the bridge from npm once, then in the repo you want Claude to edit, run `kalnote init`:
   ```sh
   npm install -g kalnote
   kalnote init            # this project only
   kalnote init --global   # or: every project of this Claude account
   ```
   (From a clone instead of npm: `node <path-to-kalnote>/packages/bridge/dist/cli.js init`.) Re-run `init` after upgrading Node: it records absolute paths, so Claude Code finds Node even when it starts without your shell's PATH.

   It merges these into the project, without overwriting anything else:
   - `.mcp.json`: the `kalnote` MCP server
   - `.claude/settings.json`: the fallback hook and permissions for the three `mcp__kalnote__*` tools

   It also prints your **bridge token**.
4. **Start Claude Code with the channel** in that project:
   ```sh
   claude --dangerously-load-development-channels server:kalnote
   ```
   Accept the development-channel warning and the "New MCP server found" prompt on first run.
5. **Pair.** In the panel, open **Settings**, paste the token, and click **Test connection**. The header dot turns mint and shows your project name.

## Using it

1. Press **Annotate this page**, or <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd>. While annotating, the page's own clicks, menus and drags are paused.
2. Make notes:
   - Click an element.
   - Select text.
   - <kbd>Shift</kbd>+drag a region.

   Write the note and press <kbd>Ctrl</kbd>+<kbd>Enter</kbd>. <kbd>Esc</kbd> cancels the note; <kbd>Esc</kbd> again leaves annotate mode. Clicking something else while the note box is open moves the box (and what you typed) to it.

   Typing the start of an earlier note from the same project shows the rest in grey, like Excel's autocomplete; <kbd>Tab</kbd> accepts it. Without a suggestion, <kbd>Tab</kbd> moves to **Save**.
3. Notes persist across reloads and SPA routes, grouped by page. Click a note in the panel to scroll to its target and flash it; the panel navigates to the page first if needed.
4. Select notes (one page or several) and click **Send to Claude**. The bar then tracks the batch; **History** keeps every batch, with *Copy as Markdown* and *Send again*.
5. You can also copy notes instead of sending them. **Copy** next to Send copies the selected notes, and the copy icon on each note row copies just that note. Copies are Markdown you can paste into any AI tool or ticket, and they end with a small KalNote / Kalki Solutions signature. Copy works even when Claude Code isn't running.

### Console & Network (0.5)

The **Page** tab shows what the current tab logged and requested, recorded from the moment the page loaded (reload pages that were open before KalNote). Settings moved to the gear in the header.

- **Console:** errors, warnings and logs, including uncaught errors and unhandled rejections. Repeats fold into one line (×N); click a line for its stack.
- **Network:** every fetch and XHR, with status, timing and size. Click one for headers, request and response bodies, **Copy as cURL** and **Copy response**.
- **Pick and send:** tick lines and requests, add a note if you like, then **Send to Claude** (same session chooser as Notes) or **Add to notes** to send them later with UI notes. Claude gets the message and stack, or the request, both bodies and a runnable `curl`.
- **Secrets stay hidden:** auth headers, cookies and token-looking fields show as `<redacted>`, and are sent that way, unless you press **Show values** on that request.
- **Nothing is stored:** the log lives in the tab's memory (the last 500 console lines and 300 requests; bodies cut at 50 KB). Only what you send leaves the browser. **Settings → Capture → Console & network** turns it off (errors are still kept for UI notes).
- **Review** checks console and network notes against what the page did since Claude finished: "Now 200 OK", "Still 500", or "Seen ×3 since".
- Console and network notes need bridge 0.5.0; an older session says to restart Claude Code instead of dropping them.

### Several Claude sessions, tabs and windows (0.4)

Needs bridge 0.4.0 or later for the session parts.

- **Every Claude session has its own inbox** (`.kalnote/sessions/<id>/`). Notes sent to one session never reach another, even two sessions in the same folder. That includes the prompt-hook fallback, which only delivers the batches of its own session.
- **Two sessions in the same folder and account:** Send asks which one, showing branch and start time. **Remember for this project** sticks with that session while it runs; when it ends, KalNote asks again. Picking one of two in **Settings** or the project's **Send notes to** pins it too.
- **Each window has its own bar,** so a send in one window doesn't take over another's. **Each tab files notes into its own project,** so two tabs on the same site can work on different projects.
- **Editing the same note in two windows** doesn't silently lose an edit: the later save is refused with a notice, and the panel shows the latest text.
- **A session that closes mid-batch** turns the batch into *failed* with **Retry** (to the session running now), instead of *waiting* forever.
- Notes, sent batches and projects live in IndexedDB. 0.3 data is moved there once on first start, and the old copy is kept.

Each session's bridge listens on a port in 8790–8799. Choose the default session in **Settings**.

### Faster loops (0.3)

Needs bridge 0.3.0 or later. Older bridges still work, but these extras are left out of what they receive.

- **Page errors ride along.** Each note carries the `console.error`s, uncaught errors, unhandled rejections and failed requests the page logged in the 2 minutes before it (query strings stripped). The composer shows "3 page errors", the note row a red badge. Turn it off under **Settings → Capture → Page errors**.
- **Review changes.** When Claude reports *done*, the bar offers **Review changes**: each note's crop from when you wrote it next to one taken now. Mark it **Looks right**, or **Still wrong** and say why: that goes back to Claude as a follow-up with the new crop, your earlier note and Claude's own summary. History shows *2/3 checked* per batch.
- **Make this match that.** With the note box open, <kbd>Alt</kbd>+click another element (or press **Match…**). Claude gets both elements and every style that differs (`padding: 8px 14px → 12px 22px`).
- **Exact file:line on React 19.** React 19 removed `_debugSource`; KalNote reads the element's `_debugStack` and maps it through the dev server's source map, so notes say `src/components/Card.tsx:42`. No plugin or config needed (Vite inlines the map; webpack/Next/Turbopack `.map` files work too).
- **Live mode** (⚡ next to *Annotate*): every note goes to Claude Code the moment you save it. The Save button says *Save & send*.
- **Iframes and Storybook.** Annotate inside iframes; the crop lines up and Claude sees `Inside iframe: …iframe.html?id=button--primary`.
- **Freeze** (<kbd>F</kbd> while annotating, or the pill button): pauses animations and videos and keeps JS hover menus, tooltips and popovers open. Menus shown only by CSS `:hover` still close.

### Projects

Notes are filed into projects, shown one at a time with the picker at the top of **Notes**.

- Each site gets a project per day automatically (`example.com · 30 Oct 2026`), created with that day's first note. A new day starts a new one; older projects stay in the picker.
- **New project…** in the picker adds another for the current site, as many as you like. New notes on that site go into the project you picked, for the rest of the day.
- The **⋯** menu renames or deletes a project (deleting asks first if it still has notes) and sets **Send notes to**: a project can send to its own Claude Code session instead of the Settings default. If that session isn't running, Send is blocked rather than going elsewhere.
- Select notes and use **Move to** to move them to another project.
- The project name travels with the notes: Claude sees `Project: …` at the top of the batch (bridge 0.2.0 or later), and History shows it.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Header says **Claude Code offline** | Claude Code isn't running in a project that has the `kalnote` server, or wasn't started with the channel flag. Run `/mcp` in Claude Code to check the server. |
| Sent, but it stays **waiting for Claude** | The channel didn't register: the flag is missing, org policy blocks it, or it's a runtime issue. Type any prompt in Claude Code and the hook attaches the batch. If you're on the v2 MCP runtime, try `"env": { "MCP_PROTOCOL_NEGOTIATION": "legacy" }` in `.claude/settings.json`. |
| **Token rejected** | Paste the output of `node packages/bridge/dist/cli.js token` (or `npm run token`) into Settings. |
| Panel says it can't annotate the page | Chrome blocks extensions on `chrome://` pages, the Web Store and the PDF viewer. For `file://` pages, enable *Allow access to file URLs* on the extension card. |
| Page tab says "Reload the page to start recording" | The page was open before KalNote was installed or updated. Reload it. |
| A console or network note won't send ("needs 0.5") | That Claude Code session runs an older bridge. Update `kalnote` (or rebuild this repo) and restart Claude Code there. |
| Send asks "Which Claude session?" every time | Two sessions run in that folder with the same account. Tick **Remember for this project**, or pick one in the project's **Send notes to**. |
| Notes sent with channels off never arrive | The prompt hook delivers only the batches of its own session. If `CLAUDE_PID` isn't set where the hook runs, it delivers only while that is the only session in the folder (check the bridge's stderr). |
| Debug the bridge | `claude --debug --dangerously-load-development-channels server:kalnote`, then read `~/.claude/debug/<session-id>.txt`. The bridge logs only to stderr. |

Batches, Markdown and screenshots are stored in `<project>/.kalnote/batches/` (git-ignored automatically).

## Development

```sh
npm run verify     # typecheck, build, bridge tests, side-panel smoke scenarios
npm run fixtures   # every panel state at /dev/fixtures.html (?dark for dark); capture harness at /dev/page.html
npm run dev:ext    # watch-build the extension
node packages/bridge/fixtures/send.mjs   # POST a sample batch to a running bridge and watch its state
```

See [`AGENTS.md`](AGENTS.md) for the architecture, layout and conventions.
