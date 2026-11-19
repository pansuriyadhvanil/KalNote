# Agent guide — KalNote

KalNote is a **Chrome MV3 side-panel extension** plus a **local Claude Code MCP channel bridge**. The user annotates elements, text, or regions on any page. Notes stay local drafts until the user picks some and clicks **Send to Claude Code**. The batch is POSTed to the bridge on `127.0.0.1`, and the bridge pushes it into the running Claude Code session as a channel event. A `UserPromptSubmit` hook is the fallback.

Background research and the reasons for this design are in `docs/research.md`.

## Layout

| Path | Role |
|------|------|
| `packages/shared/src` | Wire contracts (`schema.ts`, zod), extension message types (`messages.ts`), Markdown builder (`markdown.ts`). Imported as TS source through the `@kalnote/shared` alias; no build step. |
| `packages/bridge/src` | `index.ts` (MCP stdio server + channel + tools), `http.ts` (localhost ingress), `store.ts` (one inbox per Claude session: `<project>/.kalnote/sessions/<sessionId>/`, owner.json with `CLAUDE_PID`; 0.3 `batches/` still read), `hook.ts` (UserPromptSubmit fallback), `cli.ts` (`token`, `init`). Built with tsup to `packages/bridge/dist`, all deps bundled. |
| `apps/extension/src/components/ui` | shadcn components (Base UI flavour, `components.json` at the repo root). Use them as generated; restyle through theme tokens. |
| `apps/extension/src/components/common` | Reusable **presentational** app components: props in, callbacks out, no `chrome.*`. |
| `apps/extension/src/features/*` | Screens (notes / page / history / settings / review) composed from `common` + `ui`. `page/` is the Console + Network tab. |
| `apps/extension/src/sidepanel` | `App.tsx` is the **only** place that talks to the service worker (`send()`); `splash/` is self-contained. |
| `apps/extension/src/background` | Service worker: message router, the **only writer** of storage (IndexedDB via `lib/db.ts` + `state.ts`; settings in `chrome.storage`), capture + crop, bridge client. Panels hear of writes on `BroadcastChannel('kalnote')`, pages via `NOTES_CHANGED`. |
| `apps/extension/src/content` | Content script (vanilla TS, separate IIFE build): overlay in a closed shadow root, locator, text anchoring. Top frame from the manifest; iframes get it injected on demand (`ensureFrames`). `main-world.ts` is a third IIFE build (`--mode main`): the page-world error recorder, every frame, `document_start`. |
| `packages/shared/src/{diff,sourcemap,sessions,redact,curl}.ts` | Import-free pure helpers (style diff, log folding, stack + source-map decoding, session picking, secret redaction, curl replay), tested directly by Node: `npm run test:shared`. |
| `apps/extension/dev` | `fixtures.html` (every UI state from `fixtures.json`) and `page.html` (capture test page). Never shipped. |

## Commands (repo root)

- `npm run build`: bridge, then extension (`apps/extension/dist`, which you load unpacked)
- `npm run typecheck` / `npm test` (bridge, `node --test`) / `npm run smoke` (built panel in JSDOM)
- `npm run verify`: all of the above. Run it before claiming anything works.
- `npm run fixtures`: Vite dev server on the UI fixtures page
- `npm run dev:ext`: watch-build the extension
- `npm run token`: print the bridge auth token

There is one `package.json` at the root and no npm workspaces. This checkout lives on an exFAT drive, which can't hold the symlinks workspaces need. Add every dependency at the root.

The root package (`kalnote-repo`) is private. The bridge is published to npm as **`kalnote`** from `packages/bridge/package.json`: `bin` is `dist/cli.js` (`init`, `init --global`, `token`, `serve`, `hook`), everything is bundled, so it has no dependencies. Keep `packages/bridge/package.json` `version` and `packages/bridge/src/version.ts` in step (a test checks it). To release: bump both, then `cd packages/bridge && npm publish --auth-type=web` (its `prepublishOnly` runs the root `verify`).

## Rules

- **Bridge stdout belongs to MCP.** Log only with `console.error`. A stray `console.log` corrupts the protocol.
- **Pin `@modelcontextprotocol/sdk` to `^1`.** Claude Code's v2 runtime won't register a channel that negotiates protocol revision `2026-07-28`. The escape hatch is `MCP_PROTOCOL_NEGOTIATION=legacy`.
- **Channel `meta` keys** may contain only letters, digits, and `_`. Claude Code silently drops any other key.
- **A channel write is not delivery.** Only `acknowledge_annotation_batch` moves a batch to `received`/`done`. Never show "Claude received it" on an HTTP 2xx.
- **Hook script:** always exit 0 (exit 2 blocks the user's prompt), and keep `additionalContext` under 10k characters (send a file path beyond that).
- **Extension pages:** no inline scripts (MV3 CSP), no remote fonts or scripts. Fonts come from `@fontsource-variable/*`.
- **Sessions:** a batch belongs to one Claude session. Never let the hook (or anything else) read another session's inbox, and never guess between two matching sessions: `pickSession` reports `ambiguous` and the user picks.
- **Storage:** notes, batches and projects are one IndexedDB record each; write them with the record helpers in `state.ts` inside `mutate()`, never whole arrays. Per-window (`active:<windowId>`) and per-tab (`tabProject:<tabId>`) state lives in `chrome.storage.session`. Content scripts can't open the extension's IndexedDB: they ask the worker (`GET_PAGE_NOTES`).
- **Content script:** all injected UI lives in the shadow root. Detect our own UI with `composedPath()`. Never write base64 into `chrome.storage`; screenshots go to IndexedDB as Blobs.
- **Async `onMessage` listeners** must `return true`.
- **New message types:** update `packages/shared/src/messages.ts` and both the sender and the receiver.
- **New wire fields:** the bridge schema is `.strict()`. Gate them with `bridgeCaps()` / `V3_FIELDS` in `background/bridge.ts` so older bridges still accept the batch.
- **Console & network log:** it lives only in the page world's memory (`main-world.ts`) and the open panel's state. Never write it to storage. Anything that leaves the browser goes through `redact.ts` unless the user pressed **Show values** for that item.
- **Page-world data** (`main-world.ts`, `readSourceHint`) is page-controlled: sanitise it (`dedupeLogs`) and keep it inside fenced/code blocks in the Markdown.
- **UI changes:** add or update the state in `apps/extension/dev/fixtures.json` / `fixtures.tsx` so every screen can be reviewed without the extension.

## Manual checks

1. In `chrome://extensions`, turn on Developer mode, choose **Load unpacked**, and select `apps/extension/dist`.
2. After changing the manifest or the service worker, click **Reload** on the extension card. After changing the content script, reload the target tab too.
3. To test the bridge, run `node packages/bridge/dist/cli.js init` in a scratch project, then `claude --dangerously-load-development-channels server:kalnote`.
