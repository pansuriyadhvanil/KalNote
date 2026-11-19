/**
 * Hides secrets in captured requests before anything leaves the browser (or
 * is shown, until the user asks to see values). Pure and import-free, so
 * `node --test` runs it as-is (packages/shared/test/redact.test.ts).
 *
 * Deliberately broad: a hidden harmless value costs a click on "Show values";
 * a leaked token can't be taken back.
 */

export const REDACTED = '<redacted>';

const SECRET_HEADER =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|apikey|x-auth-token|x-access-token|x-refresh-token|x-csrf-token|x-xsrf-token|x-amz-security-token|x-goog-api-key)$/i;

/** JSON keys / form fields / query params whose value is a secret. */
const SECRET_KEY =
  /(pass(word|wd|phrase)?$|secret|token|api[-_]?key|^auth(orization)?$|^session(_?id)?$|^sid$|jwt|bearer|credit[-_]?card|card[-_]?(number|no)$|^cvv$|^cvc$|^ssn$|private[-_]?key|^otp$|^pin$)/i;

const JWT = /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{6,}/g;
const AUTH_SCHEME = /\b(Bearer|Basic|Token)\s+[\w.~+/=-]{8,}/gi;

export const isSecretKey = (key: string) => SECRET_KEY.test(key);

/** JWTs and "Bearer …" anywhere in free text. */
export function redactText(s: string): string {
  return s.replace(JWT, REDACTED).replace(AUTH_SCHEME, (_m, scheme: string) => `${scheme} ${REDACTED}`);
}

export function redactHeaders(h: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!h) return h;
  return Object.fromEntries(Object.entries(h).map(([k, v]) => [k, SECRET_HEADER.test(k) || isSecretKey(k) ? REDACTED : redactText(v)]));
}

function redactJson(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(redactJson);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, isSecretKey(k) && x !== null && typeof x !== 'object' ? REDACTED : redactJson(x)]));
  }
  return typeof v === 'string' ? redactText(v) : v;
}

function redactParams(s: string): string {
  const params = new URLSearchParams(s);
  let hit = false;
  for (const [k] of params) {
    if (isSecretKey(k)) {
      params.set(k, REDACTED);
      hit = true;
    }
  }
  return hit ? params.toString().replaceAll(encodeURIComponent(REDACTED), REDACTED) : s;
}

/** A request/response body: JSON keys, form fields, then free-text tokens. */
export function redactBody(body: string | undefined): string | undefined {
  if (body === undefined || body === '') return body;
  const t = body.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      return JSON.stringify(redactJson(JSON.parse(t)));
    } catch {
      /* not JSON after all (or clipped mid-way): fall through */
    }
  }
  if (/^[\w.%+-]+=[^&\s]*(&[\w.%+-]+=[^&\s]*)*$/.test(t)) return redactText(redactParams(t));
  return redactText(body);
}

/** Secret-looking query parameters. Keeps the rest of the URL as is. */
export function redactUrl(url: string): string {
  const q = url.indexOf('?');
  if (q < 0) return redactText(url);
  const hash = url.indexOf('#', q);
  const query = url.slice(q + 1, hash < 0 ? undefined : hash);
  return redactText(url.slice(0, q + 1) + redactParams(query) + (hash < 0 ? '' : url.slice(hash)));
}

type Redactable = {
  url: string;
  requestHeaders?: Record<string, string>;
  requestBody?: string;
  responseHeaders?: Record<string, string>;
  responseBody?: string;
  error?: string;
};

/** A captured request with every secret hidden. */
export function redactRequest<T extends Redactable>(e: T): T {
  return {
    ...e,
    url: redactUrl(e.url),
    ...(e.requestHeaders ? { requestHeaders: redactHeaders(e.requestHeaders) } : {}),
    ...(e.requestBody !== undefined ? { requestBody: redactBody(e.requestBody) } : {}),
    ...(e.responseHeaders ? { responseHeaders: redactHeaders(e.responseHeaders) } : {}),
    ...(e.responseBody !== undefined ? { responseBody: redactBody(e.responseBody) } : {}),
    ...(e.error ? { error: redactText(e.error) } : {}),
  };
}

/** Console text: only free-text tokens (messages rarely have key/value shape). */
export function redactConsole<T extends { message: string; stack?: string }>(e: T): T {
  return { ...e, message: redactText(e.message), ...(e.stack ? { stack: redactText(e.stack) } : {}) };
}
