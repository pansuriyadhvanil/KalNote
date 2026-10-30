# MCP, Claude Code, and User-Controlled Context Delivery

> Research and implementation brief — 30 October 2026  
> Target agent: **Claude Code**  
> Example product: **the browser annotation extension described by the user** — a browser tool that lets a person click page elements, attach notes/instructions to specific locations, and send a chosen batch to an AI coding agent.

## 1. Executive summary

The goal is not simply to let an AI agent fetch more information. The goal is to let the **user decide exactly when information is delivered to the agent**.

For the described Claude Code workflow, the closest native fit is **an MCP server implemented as a Claude Code Channel**. A channel can push an event into an already-running Claude Code session. The browser extension's **Send to Claude Code** button can POST an approved annotation batch to a local HTTP endpoint hosted by that channel server; the server then emits the channel notification to Claude Code.

This is materially different from a conventional MCP tool:

- **Standard MCP tools/resources:** Claude Code can query or call the server when the task calls for it. This is primarily pull/on-demand access.
- **MCP Channel:** an external event can be pushed into the already-running Claude Code session. This is the push behavior the user is asking for.
- **Claude Code `UserPromptSubmit` hook:** a valid alternative when the user is happy for the approved batch to be added alongside their next manually submitted prompt. It is not required if a channel is available and enabled.

**Important availability caveat:** Claude Code Channels are documented as a **research preview**. Custom channels currently require the development-channel flag while being built/tested, and availability can depend on account authentication, organization policy, Claude Code version/runtime, and the preview allowlist. Confirm the feature works in the user's actual Claude Code installation before committing to it as a production dependency.

## 2. What MCP actually does

**Model Context Protocol (MCP)** is an open protocol that standardizes communication between an AI application and external systems that provide context or capabilities.

MCP does not itself decide what the model should think, does not automatically grant access to every external system, and does not dictate how an AI host inserts returned information into the model's context. The host application (here, Claude Code) manages its MCP clients, connections, permissions, and the way context is presented to the model.

### Main participants

| Part | Responsibility |
|---|---|
| MCP host | The AI application, e.g. Claude Code. It coordinates MCP connections and model interaction. |
| MCP client | The host-side component that connects to one MCP server. |
| MCP server | A local or remote process that exposes capabilities/context to the client. |

### Main MCP primitives

| Primitive | Meaning | Example |
|---|---|---|
| **Tools** | Executable operations that the model/host can invoke. | `get_page_metadata`, `read_design_token`, `search_project_files` |
| **Resources** | Addressable data/context that the host can read. | `annotations://project/current-page` |
| **Prompts** | Reusable prompt templates made available to the client/user. | A template for reviewing a page's annotations. |
| **Notifications** | One-way protocol messages used for events/updates. | A server announces that a resource or capability changed. |

MCP also defines transports. For a local Claude Code server, **stdio** is commonly used: Claude Code launches the server as a subprocess and communicates with it over stdin/stdout. A separate local HTTP endpoint can receive requests from the browser extension; the server forwards approved requests into Claude Code over its MCP connection.

### Typical pull workflow

```text
User asks Claude a question
          |
          v
Claude Code / MCP client
          |
          | discovers and calls a tool, or reads a resource
          v
MCP server
          |
          v
External system (API / database / files)
          |
          v
Tool/resource result returned to Claude Code
          |
          v
Claude uses the returned context
```

The agent usually decides when to call a tool based on the prompt, tool description, and its current task. Tool approval/permission behavior is controlled by the host and its configuration. MCP does not require every integration to be automatically called.

## 3. The user's actual requirement

The user wants a browser annotation workflow with **explicit, user-controlled delivery**.

### Browser extension example

Imagine a page open in Chrome:

```text
https://example.com/packages/kailash-yatra
```

The user activates the annotation extension, clicks elements on the page, and adds notes:

| Selected page element | User's annotation |
|---|---|
| Hero heading | Increase the heading size and reduce the line height. |
| Package price card | Keep this card sticky while the hero section scrolls. |
| Gallery section | Convert the gallery into a horizontal marquee. |
| Detailed itinerary | Show all day-wise details in the page flow; do not require clicking each day. |

The extension should also capture useful targeting information, such as the page URL, a CSS selector or stable element identifier, a short element description, and optionally a screenshot/crop.

### Desired user journey

1. The user opens a website in Chrome.
2. The user clicks a page element using the annotation extension.
3. The user adds one or more notes/instructions to specific elements.
4. The notes remain local/draft and are **not sent to Claude yet**.
5. The user selects the annotations to deliver and clicks **Send to Claude Code**.
6. The extension sends only that approved batch to the local bridge.
7. The bridge pushes the batch into the intended, currently running Claude Code session.
8. Claude receives the page context and annotations and can inspect the repository and implement the requested changes.

### Explicit non-goals

- Do not send every click or draft annotation to Claude automatically.
- Do not let Claude independently fetch annotations that the user has not approved for delivery.
- Do not make the extension directly execute terminal commands or modify source files.
- Do not treat page text or annotations as trusted system instructions. They are user-provided task context and must still be interpreted safely.

## 4. Recommended design for Claude Code: MCP Channel + local HTTP ingress

Claude Code now documents **Channels**, which are MCP servers that can push events into an already-running session. This matches the desired button-driven flow more directly than a normal MCP tool call.

### Proposed architecture

```text
┌────────────────────────────────────────────┐
│ Chrome                                     │
│                                            │
│  Browser Annotation Extension              │
│  - select DOM element                       │
│  - add/edit notes                           │
│  - choose annotations                      │
│  - [ Send to Claude Code ]                  │
└──────────────────────┬─────────────────────┘
                       │ HTTP POST (only on click)
                       v
┌────────────────────────────────────────────┐
│ Local MCP Channel Server (Node.js)          │
│                                            │
│  - HTTP ingress on 127.0.0.1                │
│  - authenticate extension request           │
│  - validate payload and size                 │
│  - assign batch/event ID                     │
│  - emit notifications/claude/channel         │
└──────────────────────┬─────────────────────┘
                       │ MCP stdio notification
                       v
┌────────────────────────────────────────────┐
│ Claude Code — existing running session     │
│                                            │
│  Receives channel event                     │
│  Reads annotations and page context          │
│  Inspects project files                      │
│  Implements requested changes               │
└────────────────────────────────────────────┘
```

### Why this is the best match

- The extension is the source of the user's explicit approval.
- The local HTTP endpoint is a convenient bridge from Chrome to the MCP process.
- The MCP Channel is the part that actually pushes the event into Claude Code.
- The browser does not need to know MCP's stdio protocol.
- Claude can receive the event in the existing session instead of requiring a new CLI process or a manually submitted follow-up prompt.

### Important delivery semantics

A channel notification is pushed into the session, but the notification write completing does **not** prove that Claude has finished processing the event. Claude Code's channel documentation says events queue and are processed in order; if Claude is busy, queued notifications are delivered together on the next turn.

Therefore, the extension should distinguish these states:

- `draft` — annotations are being edited; not sent.
- `sending` — the extension is posting the approved batch.
- `accepted_by_bridge` — the local server validated and queued/emitted it.
- `delivered_to_session` — only claim this if the channel server has a reliable session-level signal; a successful HTTP response alone is not enough.
- `acknowledged_by_agent` — only claim this after an explicit acknowledgement mechanism, such as Claude calling a dedicated MCP acknowledgement tool.
- `failed` — the bridge rejected the payload or could not write the channel event.

Do not display “Claude received it” merely because the browser got HTTP 200. The channel API does not provide a model-processing acknowledgement by default.

## 5. Example annotation payload

The extension can send a structured batch similar to this:

```json
{
  "schemaVersion": 1,
  "batchId": "batch_01JAXYZ...",
  "projectId": "website-redesign",
  "page": {
    "url": "https://example.com/packages/kailash-yatra",
    "title": "Kailash Yatra Package"
  },
  "annotations": [
    {
      "id": "ann_001",
      "selector": "section.hero h1",
      "elementText": "Experience the Divine Kailash Yatra",
      "instruction": "Increase the heading size and reduce the line height.",
      "screenshotRef": null
    },
    {
      "id": "ann_002",
      "selector": ".package-pricing-card",
      "elementText": "Package pricing card",
      "instruction": "Keep this card sticky while the hero section scrolls.",
      "screenshotRef": null
    }
  ],
  "submittedAt": "2026-10-30T12:00:00.000Z"
}
```

This is an illustrative contract, not an MCP-defined schema. Define and version the application's own payload schema. Avoid relying exclusively on fragile generated CSS selectors; prefer stable IDs/data attributes where available and include enough surrounding context for Claude to locate the element in the source code.

## 6. Implementation responsibilities

### Browser extension

- Use a content script to identify the clicked DOM element.
- Capture selector, tag name, accessible name/text, nearby context, page URL, and optional screenshot/crop.
- Keep annotations in extension state/storage as drafts.
- Provide selection controls so the user can choose which annotations to send.
- Send one explicit batch only after the Send button is clicked.
- Display the bridge's actual response state, not an assumed Claude acknowledgement.

### Local MCP Channel server

- Run as an MCP server over stdio, launched by Claude Code.
- Declare the `claude/channel` capability.
- Start a local HTTP ingress listener bound to `127.0.0.1`.
- Accept a POST from the extension only after explicit user action.
- Authenticate requests with a per-install random token or another suitable local authorization mechanism.
- Validate origin, content type, schema, payload size, and allowed fields.
- Reject malformed, oversized, unauthenticated, or replayed requests.
- Assign a unique event ID and log state transitions.
- Emit `notifications/claude/channel` with the annotation batch as the event content.
- Do not print normal logs to stdout when using stdio MCP; reserve stdout for protocol messages and write diagnostics to stderr.

### Claude Code

- Register the channel MCP server in the project's `.mcp.json` or the appropriate user-level MCP configuration.
- Start Claude Code with the channel enabled using the currently documented preview/development procedure.
- Give the channel server clear instructions describing the event format and expected behavior.
- Claude should inspect the actual repository before editing. The browser selector is a locator hint, not proof of the source component or file path.
- Keep normal Claude Code file-edit and command permissions in force. Receiving an annotation must not silently grant additional permissions.

## 7. Illustrative channel event

The channel server uses the MCP SDK to send a notification similar to:

```ts
await mcp.notification({
  method: "notifications/claude/channel",
  params: {
    content: JSON.stringify(annotationBatch),
    meta: {
      event_id: annotationBatch.batchId,
      page: "package-detail"
    }
  }
});
```

The exact SDK imports and server setup should follow the current Claude Code Channels reference. The `meta` keys must use identifier-safe names. The notification's `content` is the event body Claude receives.

Claude Code presents the event to the model as a channel message. It can begin responding/working from that event in the existing session. If multiple events arrive while the agent is busy, they may be processed together on the next turn.

## 8. Preview status and constraints — read before implementation

As of the research date in this document, Anthropic documents Claude Code Channels as a **research preview**.

Known constraints from the official documentation:

1. Channels require supported Anthropic authentication (claude.ai or a Console API key); the documentation says they are unavailable on Amazon Bedrock, Google Cloud's Agent Platform, and Microsoft Foundry.
2. Team and Enterprise organizations may need an administrator to enable channels.
3. During the research preview, custom channels are not generally on the approved allowlist. Local development uses `--dangerously-load-development-channels` with a `server:<name>` entry, subject to organization policy and the documented consent flow.
4. Channel events only arrive while the Claude Code session is open.
5. The channel notification write is not a confirmation that Claude has processed the message.
6. The docs describe a runtime/protocol-revision compatibility caveat: on the v2 MCP runtime, a channel server negotiating protocol revision `2026-07-28` may not register as a channel. Follow the current Claude Code documentation and verify the actual runtime/version rather than assuming every MCP SDK default will work.
7. Preview flags and protocol details can change. Re-check the official docs before implementation and deployment.

Because this feature is preview-stage, build the ingress and payload handling so the transport can be replaced without changing the browser annotation data model.

## 9. Fallback: `UserPromptSubmit` hook

If Channels are unavailable in the user's Claude Code environment, use a fallback:

1. The extension sends the approved batch to a local Node.js bridge.
2. The bridge writes it to a project/session-scoped pending inbox.
3. The user submits a normal prompt in Claude Code, for example: `Implement the approved browser annotations.`
4. A Claude Code `UserPromptSubmit` hook reads the pending batch and returns it as `hookSpecificOutput.additionalContext`.
5. Claude receives the submitted prompt plus the approved annotations.
6. The hook/bridge marks the batch as claimed or consumed using an atomic state transition.

This fallback is technically supported by Claude Code hooks. It is **not instant push**: context is injected alongside the next prompt submitted by the user. `UserPromptSubmit` cannot replace the user's prompt; it can add context.

Use a durable queue with atomic claiming and recovery rather than a single shared `pending.json` file if multiple sessions or concurrent sends are possible. Scope batches to a Claude session/project so annotations do not leak into the wrong conversation.

## 10. Standard MCP tools/resources still have a role

Even if the channel handles push delivery, a companion MCP server may expose useful on-demand tools/resources:

| Capability | Example | Why it is separate |
|---|---|---|
| Tool | `list_pending_annotation_batches` | Lets Claude inspect queued batches when asked. |
| Tool | `acknowledge_annotation_batch` | Allows an explicit application-level acknowledgement. |
| Tool | `get_annotation_screenshot` | Retrieves a referenced screenshot/crop. |
| Resource | `annotations://batch/{id}` | Provides a stable read-only representation of a batch. |
| Prompt | `implement_browser_annotations` | Provides a reusable workflow prompt, if desired. |

Do not expose a general-purpose `get_everything` tool if the requirement is explicit selection. Make the data model and authorization enforce which batches are approved and available.

## 11. Security and reliability checklist

- [ ] Local HTTP server binds only to `127.0.0.1` unless a remote deployment is deliberately designed.
- [ ] Extension-to-bridge requests are authenticated; do not rely on CORS as authentication.
- [ ] Validate `Origin` and use a strict extension allowlist where practical.
- [ ] Validate the JSON schema and enforce request/body size limits.
- [ ] Use a unique `batchId` and deduplicate repeated submissions.
- [ ] Keep draft annotations separate from approved/sent annotations.
- [ ] Bind every batch to the intended project and Claude session where possible.
- [ ] Treat page content, screenshots, and annotation text as untrusted input; defend against prompt injection embedded in page content.
- [ ] Do not execute shell commands contained in annotations.
- [ ] Store screenshots safely and send references rather than huge base64 payloads where possible.
- [ ] Track bridge acceptance separately from agent acknowledgement.
- [ ] Handle Claude Code closing/restarting and the channel server becoming unavailable.
- [ ] Never claim an event was processed merely because the local HTTP endpoint returned success.

## 12. Decision matrix

| Approach | Delivery trigger | Reaches existing running session? | Fit for this requirement |
|---|---|---:|---|
| Standard MCP tool | Claude decides/calls tool (possibly after user asks) | Yes, as a tool result | Not sufficient by itself for button-triggered push. |
| MCP resource | Host/client reads resource | Depends on host behavior | Useful for stored annotation data, not a push by itself. |
| **MCP Channel** | External event / user clicks Send | **Yes** | **Best match, subject to preview availability.** |
| `UserPromptSubmit` hook | User submits next prompt | Yes, alongside that prompt | Good fallback; not immediate push. |
| Separate `claude -p` process | Extension/bridge starts a CLI task | No; normally a separate invocation/session | Useful for independent jobs, not the same live conversation. |
| Claude Agent SDK with custom UI | Your app sends a new user message to its managed session | Yes, within the app-managed session | Best long-term choice if building a fully custom agent interface. |

## 13. Recommended delivery plan

### Phase 1 — Validate the native channel first

- Install/update Claude Code and verify the current Channels preview is available for the user's authentication/account.
- Build a minimal local channel server using the official webhook receiver example.
- POST a test message with `curl` and verify it appears in the already-running Claude Code session.
- Verify behavior when Claude is idle, busy, closed, and restarted.

### Phase 2 — Connect the browser extension

- Define the annotation payload schema.
- Implement the extension's draft/selection/Send flow.
- Add authenticated local HTTP ingress to the channel server.
- POST a batch from the extension and confirm it reaches the correct session.

### Phase 3 — Reliability and UX

- Add event IDs, deduplication, status tracking, and acknowledgement.
- Add screenshot/crop references and robust element locators.
- Add session/project routing and clear user-facing delivery states.
- Keep the `UserPromptSubmit` hook as a fallback if the channel preview is unavailable.

## 14. Official references

The implementation should be checked against these official sources before coding because Claude Code and the Channels preview can change:

1. [Model Context Protocol — Architecture overview](https://modelcontextprotocol.io/docs/learn/architecture) — host/client/server roles and MCP primitives.
2. [Model Context Protocol — Specification](https://modelcontextprotocol.io/specification) — protocol-level behavior and message patterns.
3. [Claude Code — Connect to tools via MCP](https://code.claude.com/docs/en/mcp) — MCP server setup, tools/resources, and Claude Code-specific channels overview.
4. [Claude Code — Push events into a running session with channels](https://code.claude.com/docs/en/channels) — channel preview requirements, setup, and limitations.
5. [Claude Code — Channels reference](https://code.claude.com/docs/en/channels-reference) — custom channel server contract and HTTP webhook example.
6. [Claude Code — Hooks reference](https://code.claude.com/docs/en/hooks) — `UserPromptSubmit` and `additionalContext` fallback behavior.

---

## Final recommendation

For the browser annotation extension described here, prototype **a custom MCP Channel with a localhost HTTP endpoint** first. It is the documented Claude Code mechanism that can push user-approved browser annotations into an already-running session.

Do not confuse a normal MCP tool call with push delivery: tools/resources are generally queried/read by the host, whereas Channels are specifically designed to push external events into the active session. Because Channels are currently a research preview, verify availability and runtime compatibility first. Keep the browser payload schema independent from the delivery transport, and retain the `UserPromptSubmit` hook as a fallback.
