import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { basename } from 'node:path';
import { Batch, DEFAULT_PORT, PORT_RANGE, type BatchState, type BridgeHealth } from '@kalnote/shared';
import { ackFooter, type Store } from './store';

export const MAX_BODY = 8 * 1024 * 1024;

type Options = {
  store: Store;
  token: string;
  project: string;
  account: string;
  version: string;
  /** This bridge's session: batches addressed to another one are refused. */
  session: { id: string; claudePid: number | null; startedAt: string; branch?: string };
  channelConfirmed: () => boolean;
  /** Called once per newly accepted batch (not for duplicates). */
  onBatch: (batchId: string, count: number) => Promise<void>;
};

const digest = (s: string) => createHash('sha256').update(s).digest();

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      if (size > MAX_BODY) return; // already answered 413; discard the rest
      size += c.length;
      if (size > MAX_BODY) {
        chunks.length = 0;
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * Localhost ingress. There are deliberately no CORS headers: the extension's
 * service worker fetches with host permissions, and a web page can neither
 * read responses nor send the Authorization header without a preflight we
 * never answer.
 */
export function handler(opts: Options, port: () => number) {
  const tokenDigest = digest(opts.token);

  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      // DNS-rebinding guard: only literal loopback names, on our port.
      const host = req.headers.host ?? '';
      if (host !== `127.0.0.1:${port()}` && host !== `localhost:${port()}`) return json(res, 403, { error: 'bad host' });

      // Browsers always send Origin on cross-origin page requests, so a web
      // page is refused here. Chrome may omit it on an extension's own GETs,
      // so a missing Origin passes and the token below is the real gate.
      const origin = req.headers.origin;
      if (origin !== undefined && !origin.startsWith('chrome-extension://')) return json(res, 403, { error: 'bad origin' });

      const auth = req.headers.authorization ?? '';
      const given = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      if (!given || !timingSafeEqual(digest(given), tokenDigest)) return json(res, 401, { error: 'bad token' });

      const url = new URL(req.url ?? '/', 'http://127.0.0.1');

      if (req.method === 'GET' && url.pathname === '/health') {
        const body: BridgeHealth = {
          ok: true,
          name: 'kalnote',
          version: opts.version,
          project: basename(opts.project),
          cwd: opts.project.replaceAll('\\', '/'),
          port: port(),
          channelConfirmed: opts.channelConfirmed(),
          account: opts.account,
          sessionId: opts.session.id,
          ...(opts.session.claudePid ? { claudePid: opts.session.claudePid } : {}),
          startedAt: opts.session.startedAt,
          ...(opts.session.branch ? { branch: opts.session.branch } : {}),
        };
        return json(res, 200, body);
      }

      const stateMatch = /^\/batches\/([\w-]{8,64})$/.exec(url.pathname);
      if (req.method === 'GET' && stateMatch) {
        const state = opts.store.state(stateMatch[1]!);
        return state ? json(res, 200, state) : json(res, 404, { error: 'unknown batch' });
      }

      if (req.method === 'POST' && url.pathname === '/batches') {
        if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
          return json(res, 415, { error: 'expected application/json' });
        }
        if (Number(req.headers['content-length'] ?? 0) > MAX_BODY) return json(res, 413, { error: 'batch too large' });
        const raw = await readBody(req);
        if (raw === null) {
          // Answer first, then drop the connection so the sender stops streaming.
          res.setHeader('Connection', 'close');
          res.on('finish', () => req.destroy());
          return json(res, 413, { error: 'batch too large' });
        }

        let data: unknown;
        try {
          data = JSON.parse(raw);
        } catch {
          return json(res, 400, { error: 'invalid JSON' });
        }
        const parsed = Batch.safeParse(data);
        if (!parsed.success) {
          const issues = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
          return json(res, 400, { error: 'invalid batch', issues });
        }
        // Meant for another session (it restarted and someone else got its port): never deliver here.
        if (parsed.data.targetSessionId && parsed.data.targetSessionId !== opts.session.id) {
          return json(res, 409, { error: 'wrong_session', sessionId: opts.session.id });
        }

        const { created, state } = opts.store.save(parsed.data, ackFooter);
        if (!created) return json(res, 200, state satisfies BatchState);
        await opts.onBatch(parsed.data.batchId, parsed.data.annotations.length);
        return json(res, 202, state satisfies BatchState);
      }

      return json(res, req.method === 'OPTIONS' ? 405 : 404, { error: 'not found' });
    } catch (err) {
      console.error('[kalnote] request failed:', err);
      if (!res.headersSent) json(res, 500, { error: 'internal error' });
    }
  };
}

/** Binds 127.0.0.1 on the first free port in 8790..8799 (one bridge per Claude session). */
export async function listen(opts: Options, first = DEFAULT_PORT): Promise<{ server: Server; port: number }> {
  let bound = 0;
  const server = createServer(handler(opts, () => bound));
  for (let port = first; port < first + PORT_RANGE; port++) {
    const ok = await new Promise<boolean>((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.off('listening', onListening);
        if (err.code === 'EADDRINUSE' || err.code === 'EACCES') resolve(false);
        else reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve(true);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });
    if (ok) {
      bound = port;
      return { server, port };
    }
  }
  throw new Error(`no free port in ${first}-${first + PORT_RANGE - 1}`);
}
