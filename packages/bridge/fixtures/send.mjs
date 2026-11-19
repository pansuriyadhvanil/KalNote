// Dev helper: POST fixtures/batch.json to a running bridge, as the extension
// would, then watch its delivery state for up to 2 minutes.
//   node packages/bridge/fixtures/send.mjs [port]
// Each run uses a fresh batchId so it is never deduplicated.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const port = Number(process.argv[2] ?? 8790);
const token = readFileSync(join(process.env.PAGENOTE_HOME || join(homedir(), '.pagenote'), 'token'), 'utf8').trim();
const headers = { Authorization: `Bearer ${token}`, Origin: 'chrome-extension://pagenote-dev' };
const batch = JSON.parse(readFileSync(new URL('./batch.json', import.meta.url), 'utf8'));
batch.batchId = `batch_dev_${Date.now()}`;
batch.submittedAt = new Date().toISOString();

const res = await fetch(`http://127.0.0.1:${port}/batches`, {
  method: 'POST',
  headers: { ...headers, 'Content-Type': 'application/json' },
  body: JSON.stringify(batch),
});
console.log(`POST ${res.status} ${await res.text()}`);
if (!res.ok) process.exit(1);

let last = 'accepted';
for (let i = 0; i < 60 && last !== 'done'; i++) {
  await new Promise((r) => setTimeout(r, 2000));
  const s = await (await fetch(`http://127.0.0.1:${port}/batches/${batch.batchId}`, { headers })).json();
  if (s.status !== last) console.log(`${new Date().toLocaleTimeString()} -> ${s.status}${s.summary ? `: ${s.summary}` : ''}`);
  last = s.status;
}
