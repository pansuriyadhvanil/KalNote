// Redaction and curl. Node 24 runs this .ts file directly: `npm run test:shared`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { toCurl } from '../src/curl.ts';
import { REDACTED, redactBody, redactConsole, redactHeaders, redactRequest, redactText, redactUrl } from '../src/redact.ts';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';

test('secret headers are hidden, the rest kept', () => {
  assert.deepEqual(redactHeaders({ Authorization: 'Bearer abc.def.ghi', 'Content-Type': 'application/json', Cookie: 'sid=1', 'X-API-Key': 'k' }), {
    Authorization: REDACTED,
    'Content-Type': 'application/json',
    Cookie: REDACTED,
    'X-API-Key': REDACTED,
  });
});

test('JSON bodies: secret keys at any depth, tokens in values, shape kept', () => {
  const body = JSON.stringify({ email: 'a@b.c', password: 'hunter2', profile: { apiKey: 'k1', name: 'Ann' }, items: [{ token: 't', qty: 2 }], note: `use ${JWT}` });
  assert.deepEqual(JSON.parse(redactBody(body)!), {
    email: 'a@b.c',
    password: REDACTED,
    profile: { apiKey: REDACTED, name: 'Ann' },
    items: [{ token: REDACTED, qty: 2 }],
    note: `use ${REDACTED}`,
  });
});

test('form bodies, URLs and free text', () => {
  assert.equal(redactBody('user=ann&password=hunter2&remember=1'), `user=ann&password=${REDACTED}&remember=1`);
  assert.equal(redactUrl('https://api.test/v1/items?page=2&access_token=abc#top'), `https://api.test/v1/items?page=2&access_token=${REDACTED}#top`);
  assert.equal(redactUrl('https://api.test/v1/items'), 'https://api.test/v1/items');
  assert.equal(redactText(`Authorization: Bearer abcdefghijkl and ${JWT}`), `Authorization: Bearer ${REDACTED} and ${REDACTED}`);
  assert.equal(redactBody('{"broken": '), '{"broken": ', 'clipped JSON stays readable');
});

test('a whole request and a console entry', () => {
  const r = redactRequest({ url: '/login?token=x', requestHeaders: { authorization: 'Basic dXNlcjpwYXNzd29yZA==' }, requestBody: '{"password":"p"}', responseBody: `{"jwt":"${JWT}"}` });
  assert.equal(r.url, `/login?token=${REDACTED}`);
  assert.equal(r.requestHeaders!.authorization, REDACTED);
  assert.equal(r.requestBody, `{"password":"${REDACTED}"}`);
  assert.equal(r.responseBody, `{"jwt":"${REDACTED}"}`);
  assert.equal(redactConsole({ message: `token ${JWT}`, stack: 'at x' }).message, `token ${REDACTED}`);
});

test('toCurl builds a command a shell reads back exactly', () => {
  const cmd = toCurl({
    method: 'post',
    url: "https://api.test/q?x=1&y='2'",
    requestHeaders: { 'Content-Type': 'application/json', Authorization: REDACTED, 'Content-Length': '12' },
    requestBody: `{"name":"O'Brien"}`,
  });
  assert.match(cmd, /^curl 'https:\/\/api\.test\/q\?x=1&y='\\''2'\\'''/);
  assert.match(cmd, /-X POST/);
  assert.doesNotMatch(cmd, /Content-Length/i, 'browser-set headers are left out');
  // Let a real POSIX shell parse it: the arguments must round-trip byte for byte.
  let sh: string | null = null;
  for (const candidate of ['sh', 'C:/Program Files/Git/bin/sh.exe']) {
    try {
      execFileSync(candidate, ['-c', 'true']);
      sh = candidate;
      break;
    } catch {
      /* not here */
    }
  }
  if (!sh) return; // no POSIX shell on this machine: the regexes above still hold
  const args = execFileSync(sh, ['-c', `printf '%s\\n' ${cmd.replace(/^curl /, '').replaceAll(' \\\n  ', ' ')}`]).toString().split('\n');
  assert.equal(args[0], "https://api.test/q?x=1&y='2'");
  assert.ok(args.includes(`Authorization: ${REDACTED}`));
  assert.ok(args.includes(`{"name":"O'Brien"}`));
});
