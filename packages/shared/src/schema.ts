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

export const AnnotationKind = z.enum(['element', 'text', 'region']);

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
    createdAt: z.string().max(40),
    /** Wire-only: a JPEG crop. Never stored in chrome.storage. */
    screenshot: z.string().startsWith('data:image/jpeg;base64,').max(1_400_000).optional(),
  })
  .strict();

export const Batch = z
  .object({
    schemaVersion: z.literal(1),
    batchId: z.string().regex(/^[\w-]{8,64}$/), // filesystem-safe; dedupe key
    annotations: z.array(Annotation).min(1).max(100),
    submittedAt: z.string().max(40),
    /** PageNote project name (bridge ≥ 0.2.0). */
    project: z.string().max(200).optional(),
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
export type Annotation = z.infer<typeof Annotation>;
export type Batch = z.infer<typeof Batch>;
export type BatchStatus = z.infer<typeof BatchStatus>;
export type BatchState = z.infer<typeof BatchState>;

/** Shape of GET /health. */
export type BridgeHealth = {
  ok: true;
  name: 'pagenote';
  version: string;
  project: string;
  cwd: string;
  port: number;
  channelConfirmed: boolean;
  /** Claude account the session runs under ("personal" for CLAUDE_CONFIG_DIR=~/.claude-personal,
   *  "default" for ~/.claude). Missing from bridges older than 0.2.1. */
  account?: string;
};

export { DEFAULT_PORT, PORT_RANGE } from './constants';
