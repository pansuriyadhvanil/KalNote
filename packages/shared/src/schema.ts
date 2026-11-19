import { z } from 'zod';

/** Wire contract between the extension and the bridge (schemaVersion 1).
 *  Every string is length-capped: this crosses a trust boundary and ends up in
 *  Claude's context. `.strict()` rejects unknown fields instead of carrying them. */

export const Rect = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).strict();

export const Viewport = z.object({ w: z.number(), h: z.number(), dpr: z.number() }).strict();

export const SourceHint = z
  .object({
    framework: z.string().max(40),
    components: z.array(z.string().max(120)).max(5),
    file: z.string().max(500).optional(),
  })
  .strict();

/** element/text/region: something on the page. console/network: something the
 *  page logged or requested, picked in the panel's Page tab (bridge ≥ 0.5.0). */
export const AnnotationKind = z.enum(['element', 'text', 'region', 'console', 'network']);
export const SPATIAL_KINDS = ['element', 'text', 'region'] as const;

const headers = z.record(z.string().max(200), z.string().max(4000)).refine((h) => Object.keys(h).length <= 80, 'at most 80 headers');

/** A console message the user picked (page data: untrusted). */
export const ConsoleEntry = z
  .object({
    level: z.enum(['error', 'warn', 'info', 'log', 'debug']),
    /** 'uncaught' / 'rejection': thrown, not logged. */
    origin: z.enum(['console', 'uncaught', 'rejection']).optional(),
    message: z.string().max(4000),
    stack: z.string().max(4000).optional(),
    source: z.string().max(300).optional(),
    count: z.number().int().min(1),
    at: z.string().max(40),
  })
  .strict();

/** A request the user picked, secrets redacted unless they chose to show them. */
export const NetworkEntry = z
  .object({
    type: z.enum(['fetch', 'xhr']),
    method: z.string().max(16),
    url: z.string().max(2048),
    status: z.number().int().optional(),
    statusText: z.string().max(200).optional(),
    durationMs: z.number().int().min(0).optional(),
    requestHeaders: headers.optional(),
    requestBody: z.string().max(60_000).optional(),
    responseHeaders: headers.optional(),
    responseBody: z.string().max(60_000).optional(),
    /** A body was longer than what was kept. */
    truncated: z.boolean().optional(),
    /** Network failure (no response at all). */
    error: z.string().max(500).optional(),
    at: z.string().max(40),
  })
  .strict();

/** A console error, uncaught exception, rejection or failed request the page
 *  logged before the note was made (bridge ≥ 0.3.0). Page-derived: untrusted. */
export const LogEntry = z
  .object({
    kind: z.enum(['error', 'rejection', 'console', 'network']),
    message: z.string().max(500),
    source: z.string().max(300).optional(),
    stack: z.string().max(1500).optional(),
    method: z.string().max(10).optional(),
    url: z.string().max(500).optional(),
    status: z.number().int().optional(),
    /** Identical entries are folded into one. */
    count: z.number().int().min(1),
    /** How long before the note was picked. */
    agoMs: z.number().int().min(0),
  })
  .strict();

/** The element a note says to match ("make this look like that"). */
export const Reference = z
  .object({
    selector: z.string().max(1000).optional(),
    findBy: z.record(z.string(), z.string().max(300)).optional(),
    tag: z.string().max(40).optional(),
    openTag: z.string().max(500).optional(),
    label: z.string().max(200).optional(),
    elementText: z.string().max(300).optional(),
    source: SourceHint.optional(),
  })
  .strict();

/** A note re-sent because Claude's earlier attempt didn't fix it. */
export const FollowUp = z
  .object({
    batchId: z.string().max(64),
    previousNote: z.string().max(4000),
    summary: z.string().max(2000).optional(),
  })
  .strict();

export const Annotation = z
  .object({
    id: z.string().regex(/^[\w-]{4,40}$/),
    kind: AnnotationKind,
    pageUrl: z.url().max(2048),
    pageTitle: z.string().max(300),
    note: z.string().trim().min(1).max(4000),
    rect: Rect, // document coordinates
    viewport: Viewport,
    selector: z.string().max(1000).optional(),
    /** Greppable anchors in priority order: testid, name, ariaLabel, id, label, text, cls. */
    findBy: z.record(z.string(), z.string().max(300)).optional(),
    tag: z.string().max(40).optional(),
    openTag: z.string().max(500).optional(),
    elementText: z.string().max(300).optional(),
    label: z.string().max(200).optional(),
    ordinal: z.string().max(80).optional(),
    styles: z.record(z.string(), z.string().max(100)).optional(),
    source: SourceHint.optional(),
    quote: z.string().max(2000).optional(),
    prefix: z.string().max(200).optional(),
    suffix: z.string().max(200).optional(),
    headings: z.array(z.string().max(200)).max(6).optional(),
    // Bridge ≥ 0.3.0 (older bridges reject unknown fields; the extension strips these for them).
    logs: z.array(LogEntry).max(15).optional(),
    reference: Reference.optional(),
    /** Computed style differences: property → [this element, reference]. */
    styleDiff: z
      .record(z.string().max(40), z.tuple([z.string().max(100), z.string().max(100)]))
      .refine((r) => Object.keys(r).length <= 30, 'at most 30 style differences')
      .optional(),
    /** Set when the note was made inside an iframe; pageUrl is the top page.
     *  Not z.url(): `about:srcdoc` frames are real targets too. */
    frameUrl: z.string().max(2048).optional(),
    followUp: FollowUp.optional(),
    // Bridge ≥ 0.5.0: what a console/network note is about.
    console: ConsoleEntry.optional(),
    network: NetworkEntry.optional(),
    createdAt: z.string().max(40),
    /** Wire-only: a JPEG crop. Never stored in chrome.storage. */
    screenshot: z.string().startsWith('data:image/jpeg;base64,').max(1_400_000).optional(),
  })
  .strict()
  .refine((a) => (a.kind === 'console' ? !!a.console : a.kind === 'network' ? !!a.network : true), {
    message: 'a console note needs `console`, a network note needs `network`',
  });

export const Batch = z
  .object({
    schemaVersion: z.literal(1),
    batchId: z.string().regex(/^[\w-]{8,64}$/), // filesystem-safe; dedupe key
    annotations: z.array(Annotation).min(1).max(100),
    submittedAt: z.string().max(40),
    /** KalNote project name (bridge ≥ 0.2.0). */
    project: z.string().max(200).optional(),
    /** The session (bridge `sessionId`) this batch is for; any other bridge refuses it (≥ 0.4.0). */
    targetSessionId: z.string().regex(/^[\w-]{8,64}$/).optional(),
  })
  .strict();

export const BatchStatus = z.enum(['accepted', 'injected', 'received', 'done']);

export const BatchState = z.object({
  batchId: z.string(),
  status: BatchStatus,
  summary: z.string().max(2000).optional(),
  updatedAt: z.string(),
});

export type Rect = z.infer<typeof Rect>;
export type Viewport = z.infer<typeof Viewport>;
export type SourceHint = z.infer<typeof SourceHint>;
export type AnnotationKind = z.infer<typeof AnnotationKind>;
export type LogEntry = z.infer<typeof LogEntry>;
export type ConsoleEntry = z.infer<typeof ConsoleEntry>;
export type NetworkEntry = z.infer<typeof NetworkEntry>;
export type SpatialKind = (typeof SPATIAL_KINDS)[number];
export type Reference = z.infer<typeof Reference>;
export type FollowUp = z.infer<typeof FollowUp>;
export type Annotation = z.infer<typeof Annotation>;
export type Batch = z.infer<typeof Batch>;
export type BatchStatus = z.infer<typeof BatchStatus>;
export type BatchState = z.infer<typeof BatchState>;

/** Shape of GET /health. */
export type BridgeHealth = {
  ok: true;
  name: 'kalnote';
  version: string;
  project: string;
  cwd: string;
  port: number;
  channelConfirmed: boolean;
  /** Claude account the session runs under ("personal" for CLAUDE_CONFIG_DIR=~/.claude-personal,
   *  "default" for ~/.claude). Missing from bridges older than 0.2.1. */
  account?: string;
  /** One per running bridge, so two sessions in the same folder are told apart (≥ 0.4.0). */
  sessionId?: string;
  /** Claude Code's process id (CLAUDE_PID): how hooks find their own session's inbox. */
  claudePid?: number;
  startedAt?: string;
  /** The project's git branch when the session was started. */
  branch?: string;
};

export { DEFAULT_PORT, PORT_RANGE } from './constants';
