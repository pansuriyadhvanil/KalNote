// End-to-end check of the built bridge: real stdio MCP connection, real HTTP
// ingress, real hook process. Run with `npm test` from the repo root.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('../fixtures/batch.json', import.meta.url)), 'utf8'));

const project = mkdtempSync(join(tmpdir(), 'kalnote-proj-'));
// A git checkout on a feature branch: /health reports it.
mkdirSync(join(project, '.git'));
writeFileSync(join(project, '.git', 'HEAD'), 'ref: refs/heads/feature/pricing\n');
const home = mkdtempSync(join(tmpdir(), 'kalnote-home-'));
// A second Claude account, like `claude-work` (CLAUDE_CONFIG_DIR=~/.claude-work).
// CLAUDE_PID is Claude Code's pid, shared by a session's bridge and hooks; this
// test process stands in for "session A" (pinned: the runner may itself run inside Claude Code).
const env = {
  ...process.env,
  CLAUDE_PROJECT_DIR: project,
  KALNOTE_HOME: home,
  CLAUDE_CONFIG_DIR: join(home, '.claude-work'),
  CLAUDE_PID: String(process.pid),
};

let client, port, token, sessionId;
const notifications = [];
/** This session's inbox (0.4: one per session). */
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const inbox = (batchId) => join(project, '.kalnote', 'sessions', sessionId, 'batches', batchId);

function http(method, path, { headers = {}, body, host, to = port } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: to,
        // A fresh connection each time: Node's client keeps sockets alive, and a
        // request on one the bridge just closed after 5 s idle fails with ECONNRESET.
        agent: false,
        method,
        path,
        // undefined drops a header (e.g. Origin, which Chrome may omit on extension GETs)
        headers: Object.fromEntries(
          Object.entries({
            Host: host ?? `127.0.0.1:${to}`,
            Origin: 'chrome-extension://testextensionid',
            Authorization: `Bearer ${token}`,
            ...headers,
          }).filter(([, v]) => v !== undefined),
        ),
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, json: data ? JSON.parse(data) : null }));
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

const post = (body, headers = {}, to = port) =>
  http('POST', '/batches', { body, to, headers: { 'Content-Type': 'application/json', ...headers } });

/** Runs the prompt hook as a session would; `pid` overrides CLAUDE_PID (null: unset). */
const runHook = (pid = String(process.pid)) => {
  const hookEnv = { ...env };
  if (pid === null) delete hookEnv.CLAUDE_PID;
  else hookEnv.CLAUDE_PID = pid;
  return execFileSync(process.execPath, [join(dist, 'hook.js')], { input: JSON.stringify({ cwd: project }), env: hookEnv }).toString();
};

/** Starts another bridge (another Claude session) in the same project. */
async function startBridge(extraEnv) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(dist, 'index.js')], env: { ...env, ...extraEnv }, stderr: 'pipe' });
  const listening = new Promise((resolve) => {
    let buf = '';
    transport.stderr.on('data', (c) => {
      buf += c;
      const m = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(buf);
      if (m) resolve(Number(m[1]));
    });
  });
  const c = new Client({ name: 'test-b', version: '0' });
  await c.connect(transport);
  return { client: c, port: await listening };
}

before(async () => {
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(dist, 'index.js')], env, stderr: 'pipe' });
  const listening = new Promise((resolve) => {
    let buf = '';
    transport.stderr.on('data', (c) => {
      buf += c;
      const m = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(buf);
      if (m) resolve(Number(m[1]));
    });
  });
  client = new Client({ name: 'test', version: '0' });
  client.setNotificationHandler(
    z.object({ method: z.literal('notifications/claude/channel'), params: z.object({ content: z.string(), meta: z.record(z.string(), z.string()) }) }),
    (n) => notifications.push(n.params),
  );
  await client.connect(transport);
  port = await listening;
  token = readFileSync(join(home, 'token'), 'utf8').trim();
  sessionId = (await http('GET', '/health')).json.sessionId;
});

after(async () => {
  await client?.close();
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

test('declares the claude/channel capability and three tools', async () => {
  assert.deepEqual(client.getServerCapabilities()?.experimental?.['claude/channel'], {});
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'acknowledge_annotation_batch',
    'get_annotation_batch',
    'list_pending_annotation_batches',
  ]);
});

test('rejects bad host, origin and token', async () => {
  assert.equal((await http('GET', '/health', { host: 'evil.example:80' })).status, 403);
  assert.equal((await http('GET', '/health', { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await http('GET', '/health', { headers: { Authorization: 'Bearer nope' } })).status, 401);
});

test('a missing Origin passes (token is the gate)', async () => {
  assert.equal((await http('GET', '/health', { headers: { Origin: undefined } })).status, 200);
  assert.equal((await http('GET', '/health', { headers: { Origin: undefined, Authorization: undefined } })).status, 401);
});

test('health reports the project', async () => {
  const { status, json } = await http('GET', '/health');
  assert.equal(status, 200);
  assert.equal(json.name, 'kalnote');
  assert.equal(json.port, port);
  assert.equal(json.cwd, project.replaceAll('\\', '/'));
  assert.equal(json.channelConfirmed, false);
});

test('rejects wrong content type, invalid batch and oversized body', async () => {
  assert.equal((await post(fixture, { 'Content-Type': 'text/plain' })).status, 415);
  const bad = await post({ ...fixture, batchId: 'x' });
  assert.equal(bad.status, 400);
  assert.match(bad.json.issues.join(), /batchId/);
  assert.equal((await post({ ...fixture, extra: 1 })).status, 400);
  assert.equal((await post('x'.repeat(8 * 1024 * 1024 + 10))).status, 413);
});

test('accepts a batch, stores it and pushes one channel event', async () => {
  const res = await post(fixture);
  assert.equal(res.status, 202);
  assert.equal(res.json.status, 'accepted');

  await new Promise((r) => setTimeout(r, 200));
  assert.equal(notifications.length, 1);
  const n = notifications[0];
  assert.equal(n.meta.batch_id, fixture.batchId);
  assert.equal(n.meta.count, '2');
  assert.match(n.content, /# KalNote batch batch_fixture_0001/);
  assert.match(n.content, /Increase the heading size/);
  assert.match(n.content, /acknowledge_annotation_batch/);

  const dir = inbox(fixture.batchId);
  assert.ok(existsSync(join(dir, 'ann_01.jpg')));
  assert.match(n.content, /ann_01\.jpg/);
  assert.equal(readFileSync(join(project, '.kalnote', '.gitignore'), 'utf8'), '*\n');
  assert.ok(!readFileSync(join(dir, 'batch.json'), 'utf8').includes('base64'));
});

test('a re-sent batchId is idempotent', async () => {
  const res = await post(fixture);
  assert.equal(res.status, 200);
  assert.equal(notifications.length, 1);
});

test('ack moves the state forward and confirms the channel', async () => {
  const r = await client.callTool({ name: 'acknowledge_annotation_batch', arguments: { batch_id: fixture.batchId, status: 'received' } });
  assert.ok(!r.isError);
  assert.equal((await http('GET', `/batches/${fixture.batchId}`)).json.status, 'received');
  assert.equal((await http('GET', '/health')).json.channelConfirmed, true);

  await client.callTool({ name: 'acknowledge_annotation_batch', arguments: { batch_id: fixture.batchId, status: 'done', summary: 'Bigger hero' } });
  const s = (await http('GET', `/batches/${fixture.batchId}`)).json;
  assert.equal(s.status, 'done');
  assert.equal(s.summary, 'Bigger hero');
  assert.equal((await http('GET', '/batches/does_not_exist')).status, 404);
});

test('hook injects an unclaimed batch exactly once', async () => {
  assert.equal(runHook(), '', 'acked batch must not be re-injected');

  const second = { ...fixture, batchId: 'batch_fixture_0002' };
  assert.equal((await post(second)).status, 202);
  const tools = await client.callTool({ name: 'list_pending_annotation_batches', arguments: {} });
  assert.match(tools.content[0].text, /batch_fixture_0002/);

  const out = JSON.parse(runHook());
  assert.equal(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(out.hookSpecificOutput.additionalContext, /batch_fixture_0002/);
  assert.equal((await http('GET', '/batches/batch_fixture_0002')).json.status, 'injected');
  assert.equal(runHook(), '', 'second prompt injects nothing');

  // A late ack still moves state forward, and the hook's injected never regresses it.
  await client.callTool({ name: 'acknowledge_annotation_batch', arguments: { batch_id: 'batch_fixture_0002', status: 'received' } });
  assert.equal((await http('GET', '/batches/batch_fixture_0002')).json.status, 'received');
});

test('hook sends a file path when the batch is too long to inline', async () => {
  const many = {
    ...fixture,
    batchId: 'batch_fixture_0003',
    annotations: Array.from({ length: 40 }, (_, i) => ({ ...fixture.annotations[1], id: `ann_${1000 + i}`, note: 'Long note '.repeat(30) })),
  };
  assert.equal((await post(many)).status, 202);
  const ctx = JSON.parse(runHook()).hookSpecificOutput.additionalContext;
  assert.ok(ctx.length < 10000);
  assert.match(ctx, /batch_fixture_0003\/content\.md/);
});

test('a batch can name its KalNote project, and Claude sees it', async () => {
  assert.match((await http('GET', '/health')).json.version, /^0\.([2-9]|\d\d)\./); // the extension sends `project` from 0.2.0 on
  const named = { ...fixture, batchId: 'batch_fixture_0004', project: 'Homepage redesign' };
  assert.equal((await post(named)).status, 202);
  const md = readFileSync(join(inbox(named.batchId), 'content.md'), 'utf8');
  assert.match(md, /Project: `Homepage redesign`/);
});

test('0.3 fields: page errors, reference, frame and follow-up reach Claude as their own sections', async () => {
  const [first, second] = fixture.annotations;
  const v3 = {
    ...fixture,
    batchId: 'batch_fixture_0005',
    annotations: [
      {
        ...first,
        logs: [
          { kind: 'error', message: 'TypeError: price is undefined', source: 'src/Price.tsx:12', count: 3, agoMs: 1500 },
          { kind: 'network', message: '', method: 'GET', url: '/api/prices', status: 500, count: 1, agoMs: 200 },
        ],
        reference: { selector: 'a.btn-book', tag: 'a', elementText: 'Book now' },
        styleDiff: { padding: ['8px 12px', '12px 20px'] },
        frameUrl: 'http://localhost:6006/iframe.html?id=button--primary',
      },
      { ...second, followUp: { batchId: 'batch_fixture_0001', previousNote: 'Make the card sticky', summary: 'Added position: sticky' } },
    ],
  };
  assert.equal((await post(v3)).status, 202);
  const md = readFileSync(join(inbox(v3.batchId), 'content.md'), 'utf8');
  assert.match(md, /\*\*Page errors before this note\*\*/);
  assert.match(md, /Uncaught error ×3, 2s before at `src\/Price.tsx:12`/);
  assert.match(md, /GET \/api\/prices → 500/);
  assert.match(md, /\*\*Make it match this element:\*\*/);
  assert.match(md, /- padding: `8px 12px` → `12px 20px`/);
  assert.match(md, /Inside iframe: `http:\/\/localhost:6006\/iframe.html\?id=button--primary`/);
  assert.match(md, /\*\*Follow-up:\*\* the user checked the result of batch `batch_fixture_0001`/);
  assert.match(md, /What you reported doing then: Added position: sticky/);

  // Still strict: a malformed log entry is refused, not carried.
  const bad = await post({ ...v3, batchId: 'batch_fixture_0006', annotations: [{ ...first, logs: [{ kind: 'warn', message: 'x', count: 1, agoMs: 0 }] }] });
  assert.equal(bad.status, 400);
});

test('0.5: console and network notes picked in the panel reach Claude with bodies and a replay', async () => {
  const [first] = fixture.annotations;
  const base = { ...first, rect: { x: 0, y: 0, w: 0, h: 0 }, screenshot: undefined, findBy: undefined, selector: undefined, openTag: undefined, tag: undefined, elementText: undefined, styles: undefined };
  const v5 = {
    ...fixture,
    batchId: 'batch_fixture_0007',
    annotations: [
      {
        ...base,
        id: 'ann_con1',
        kind: 'console',
        note: 'This appears every time the cart opens',
        console: { level: 'error', origin: 'uncaught', message: "TypeError: Cannot read properties of undefined (reading 'price')", stack: 'at Cart (src/Cart.tsx:42:9)', source: 'src/Cart.tsx:42', count: 3, at: '2026-11-19T10:00:00.000Z' },
      },
      {
        ...base,
        id: 'ann_net1',
        kind: 'network',
        note: 'Checkout fails',
        network: {
          type: 'fetch',
          method: 'POST',
          url: 'http://localhost:5173/api/checkout?coupon=SAVE10',
          status: 500,
          statusText: 'Internal Server Error',
          durationMs: 182,
          requestHeaders: { 'content-type': 'application/json', authorization: '<redacted>' },
          requestBody: '{"items":[{"id":7,"qty":2}]}',
          responseBody: '{"error":"price is null"}',
          at: '2026-11-19T10:00:01.000Z',
        },
      },
    ].map((a) => JSON.parse(JSON.stringify(a))), // drop the undefineds
  };
  assert.equal((await post(v5)).status, 202);
  const md = readFileSync(join(inbox(v5.batchId), 'content.md'), 'utf8');
  assert.match(md, /### 1\. Console error/);
  assert.match(md, /\*\*Uncaught error\*\* ×3 at `src\/Cart\.tsx:42`/);
  assert.match(md, /### 2\. Request POST \/api\/checkout/);
  assert.match(md, /`POST http:\/\/localhost:5173\/api\/checkout\?coupon=SAVE10` → 500 Internal Server Error in 182 ms/);
  assert.match(md, /```json\n\{"error":"price is null"\}\n```/);
  assert.match(md, /```sh\ncurl 'http:\/\/localhost:5173\/api\/checkout\?coupon=SAVE10' \\\n  -X POST/);
  assert.doesNotMatch(md, /Box: 0×0/, 'log notes have no box');

  // A network note without its request is refused, not carried.
  const bad = { ...v5, batchId: 'batch_fixture_0008', annotations: [{ ...v5.annotations[1], network: undefined }] };
  assert.equal((await post(JSON.parse(JSON.stringify(bad)))).status, 400);
});

test('health tells sessions apart: session id, Claude pid, start time and git branch', async () => {
  const h = (await http('GET', '/health')).json;
  assert.match(h.sessionId, /^[\w-]{8,64}$/);
  assert.equal(h.claudePid, process.pid);
  assert.ok(!Number.isNaN(Date.parse(h.startedAt)));
  assert.equal(h.branch, 'feature/pricing');
  const owner = readJson(join(project, '.kalnote', 'sessions', h.sessionId, 'owner.json'));
  assert.equal(owner.port, port);
});

test('two Claude sessions in one folder never get each other\'s batches', async () => {
  runHook(String(process.pid)); // deliver A's own leftovers from earlier tests first
  // Session B: another bridge in the same folder, owned by another live process.
  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)']);
  const b = await startBridge({ CLAUDE_PID: String(sleeper.pid) });
  try {
    const bHealth = (await http('GET', '/health', { to: b.port })).json;
    assert.notEqual(bHealth.sessionId, sessionId);
    assert.equal(bHealth.cwd, (await http('GET', '/health')).json.cwd, 'same folder');

    // Addressed to A, posted to B (A restarted and B took its port): refused.
    const forA = { ...fixture, batchId: 'batch_iso_wrong01', targetSessionId: sessionId };
    const wrong = await post(forA, {}, b.port);
    assert.equal(wrong.status, 409);
    assert.equal(wrong.json.error, 'wrong_session');

    // A batch for B, channels off: only B's prompt hook may deliver it.
    const forB = { ...fixture, batchId: 'batch_iso_forb01', targetSessionId: bHealth.sessionId };
    assert.equal((await post(forB, {}, b.port)).status, 202);
    assert.doesNotMatch(runHook(String(process.pid)), /batch_iso_forb01/, "session A's hook must not take B's batch");
    assert.equal(runHook(null), '', 'no CLAUDE_PID and two live sessions: deliver nothing');
    assert.match(JSON.parse(runHook(String(sleeper.pid))).hookSpecificOutput.additionalContext, /batch_iso_forb01/);

    // A batch from before 0.4 (shared folder, no owner) isn't claimed while it's ambiguous…
    const legacy = join(project, '.kalnote', 'batches', 'batch_legacy_0001');
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, 'content.md'), '# KalNote batch batch_legacy_0001\nfrom 0.3\n');
    writeFileSync(join(legacy, 'state.json'), JSON.stringify({ batchId: 'batch_legacy_0001', status: 'accepted', updatedAt: new Date().toISOString() }));
    writeFileSync(join(legacy, 'pending'), '');
    assert.equal(runHook(String(process.pid)), '');
  } finally {
    await b.client.close();
    sleeper.kill();
  }
  // …and is, once this is the only session left.
  await new Promise((r) => setTimeout(r, 300));
  assert.match(JSON.parse(runHook(String(process.pid))).hookSpecificOutput.additionalContext, /from 0\.3/);
  assert.ok(!existsSync(join(project, '.kalnote', 'batches', 'batch_legacy_0001', 'pending')));
});

const cli = join(dist, 'cli.js');
const ourHooks = (settings) => settings.hooks.UserPromptSubmit.flatMap((g) => g.hooks).map((h) => h.command);

test('the published package and the running bridge report the same version', async () => {
  const pkg = readJson(fileURLToPath(new URL('../package.json', import.meta.url)));
  assert.equal(pkg.name, 'kalnote');
  assert.equal((await http('GET', '/health')).json.version, pkg.version);
  assert.equal(execFileSync(process.execPath, [cli, '--version'], { env }).toString().trim(), pkg.version);
});

test('init sets up a project with absolute paths, upgrades old entries, and is idempotent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kalnote-init-'));
  // A 0.1 setup: bare `node` + hook.js, next to the user's own hook.
  mkdirSync(join(dir, '.claude'));
  writeFileSync(
    join(dir, '.claude', 'settings.json'),
    JSON.stringify({
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command: 'node "/old/kalnote/packages/bridge/dist/hook.js"', timeout: 10 }] },
          { hooks: [{ type: 'command', command: 'echo mine' }] },
        ],
      },
    }),
  );
  for (let i = 0; i < 2; i++) {
    const r = spawnSync(process.execPath, [cli, 'init'], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
  const server = readJson(join(dir, '.mcp.json')).mcpServers.kalnote;
  assert.equal(server.command, process.execPath, 'absolute node, not a bare "node" that needs PATH');
  assert.deepEqual(server.args, [cli.replaceAll('\\', '/'), 'serve']);
  const settings = readJson(join(dir, '.claude', 'settings.json'));
  const hooks = ourHooks(settings);
  assert.equal(hooks.length, 2, 'the old entry is replaced, not duplicated');
  assert.ok(hooks.includes('echo mine'));
  assert.ok(hooks.some((h) => h.startsWith(`"${process.execPath}"`) && h.endsWith('cli.js" hook')));
  assert.ok(settings.permissions.allow.includes('mcp__kalnote__acknowledge_annotation_batch'));
});

test('kalnote serve and kalnote hook run the bridge from the single command', async () => {
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, 'serve'], env: { ...env, KALNOTE_HOME: mkdtempSync(join(tmpdir(), 'kalnote-h2-')) }, stderr: 'pipe' });
  const c = new Client({ name: 'test', version: '1.0.0' });
  await c.connect(transport);
  const { tools } = await c.listTools();
  assert.ok(tools.some((t) => t.name === 'acknowledge_annotation_batch'));
  await c.close();
  const hook = spawnSync(process.execPath, [cli, 'hook'], { input: JSON.stringify({ cwd: project }), env, encoding: 'utf8' });
  assert.equal(hook.status, 0);
});

test('init --global writes the account settings', () => {
  const configDir = mkdtempSync(join(tmpdir(), 'kalnote-cfg-'));
  const r = spawnSync(process.execPath, [cli, 'init', '--global', '--config-dir', configDir], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const settings = readJson(join(configDir, 'settings.json'));
  assert.equal(ourHooks(settings).length, 1);
  assert.ok(settings.permissions.allow.includes('mcp__kalnote__get_annotation_batch'));
  assert.match(r.stdout, /every project of/);
  // With Claude Code installed, the server is registered in that account's own config.
  if (existsSync(join(configDir, '.claude.json'))) {
    const server = readJson(join(configDir, '.claude.json')).mcpServers?.kalnote;
    assert.deepEqual(server?.args, [cli.replaceAll('\\', '/'), 'serve']);
  }
});

test('health says which Claude account the session runs under', async () => {
  // So the extension can tell two sessions in the same folder apart.
  assert.equal((await http('GET', '/health')).json.account, 'work');
});
