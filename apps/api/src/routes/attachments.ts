/**
 * Attachment serving.
 *
 *   GET /api/attachments/*  →  the gitsheets attachment at the path captured
 *                              by the wildcard segment
 *
 * Per specs/behaviors/storage.md → "Attachments": the key is the attachment's
 * path in the data tree, `<sheet>/<record path>/<name>`. It resolves through
 * the sheet's `getAttachment()`, which reads the blob hash in-core from the
 * sheet's read snapshot. That snapshot is fresh after our own commits
 * (gitsheets auto-refresh) and after a hot reload (`store.public.refresh()`).
 *
 * The blob hash is the `ETag`, so a revalidation is answered with 304 without
 * reading the blob at all; a 200 streams the blob with its `Content-Length`.
 *
 * Raster images render inline, and SVG does under a sandboxing policy; PDF
 * and every other type download. Every response carries nosniff and a
 * sandboxing CSP (see presentationFor).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { ApiNotFoundError, ApiValidationError } from '../lib/errors.js';
import { PUBLIC_SHEET_SCHEMAS, type PublicStore } from '../store/public.js';

type SheetName = keyof typeof PUBLIC_SHEET_SCHEMAS;

function isSheetName(name: string): name is SheetName {
  return Object.hasOwn(PUBLIC_SHEET_SCHEMAS, name);
}

/**
 * The policy on every attachment response that is not an SVG. It governs
 * the attachment's own response, not a page that embeds it with `<img>`:
 * if the blob is ever rendered as a document it loads nothing, and the
 * `sandbox` directive (no `allow-scripts`, no `allow-same-origin`) runs it
 * with script disabled in an opaque origin, so it never sees the site's
 * cookies or session.
 */
const STRICT_CSP = "default-src 'none'; sandbox";

/**
 * The policy SVG is served under, the same one GitHub serves raw SVG with.
 * An SVG is an XML document that can carry script; opened directly from our
 * origin without this policy it would run with the visitor's session.
 * `sandbox` disables its script and gives it an opaque origin;
 * `style-src 'unsafe-inline'` only lets its own inline styles paint.
 */
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

interface InlineType {
  readonly contentType: string;
  /** Every inline type names its policy: SVG renders inline only under SVG_CSP. */
  readonly csp: string;
}

/**
 * Extension → what may render inline from our origin. Raster images cannot
 * run script. SVG can, and is inline (so `<img>` embedding works) only
 * because it carries SVG_CSP; an entry cannot be added without a policy.
 * Uploads that accept SVG must also sanitize it on the way in
 * (specs/behaviors/storage.md → "Attachments").
 */
const INLINE_BY_EXT: Record<string, InlineType> = {
  jpg: { contentType: 'image/jpeg', csp: STRICT_CSP },
  jpeg: { contentType: 'image/jpeg', csp: STRICT_CSP },
  png: { contentType: 'image/png', csp: STRICT_CSP },
  gif: { contentType: 'image/gif', csp: STRICT_CSP },
  webp: { contentType: 'image/webp', csp: STRICT_CSP },
  avif: { contentType: 'image/avif', csp: STRICT_CSP },
  svg: { contentType: 'image/svg+xml', csp: SVG_CSP },
};

/**
 * Types served with their real Content-Type but always as a download. A PDF
 * rendered by the browser's viewer on our origin is a document there (and a
 * PDF can carry its own script), so it is never shown inline.
 */
const DOWNLOAD_MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
};

interface Presentation {
  readonly contentType: string;
  readonly disposition: string;
  readonly csp: string;
}

function presentationFor(name: string): Presentation {
  const dot = name.lastIndexOf('.');
  const ext = dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
  const inline = Object.hasOwn(INLINE_BY_EXT, ext) ? INLINE_BY_EXT[ext] : undefined;
  if (inline) return { contentType: inline.contentType, disposition: 'inline', csp: inline.csp };
  const download = Object.hasOwn(DOWNLOAD_MIME_BY_EXT, ext) ? DOWNLOAD_MIME_BY_EXT[ext] : undefined;
  // Only these characters reach the header, so no quoting or encoding is
  // needed and nothing in a key can break out of the filename parameter.
  const filename = name.replace(/[^A-Za-z0-9._-]/g, '_');
  return {
    contentType: download ?? 'application/octet-stream',
    disposition: `attachment; filename="${filename}"`,
    csp: STRICT_CSP,
  };
}

/**
 * Validate a wildcard-captured attachment key. Returns the key on success;
 * throws ApiValidationError on shape violations. Defense in depth — the key
 * only ever resolves inside a sheet's tree, but rejecting obviously-malformed
 * keys up front gives clearer error messages.
 */
function validateKey(raw: string): string {
  if (raw.length === 0) {
    throw new ApiValidationError('attachment key is required', { key: 'required' });
  }
  if (raw.startsWith('/')) {
    throw new ApiValidationError('attachment key must not start with /', { key: 'no_leading_slash' });
  }
  // Reject any control char or null byte. The eslint-disable is for the
  // explicit \x00-\x1f range — intentional precisely because we DO want
  // to catch control chars in keys (security-relevant input validation).
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(raw)) {
    throw new ApiValidationError('attachment key contains control characters', {
      key: 'invalid_chars',
    });
  }
  // Split on `/` and reject `..`, `.`, or empty segments (`//`, trailing `/`).
  for (const segment of raw.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new ApiValidationError('attachment key contains an invalid segment', {
        key: 'invalid_path',
      });
    }
  }
  return raw;
}

export async function attachmentRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get(
    '/api/attachments/*',
    {
      schema: {
        tags: ['attachments'],
        summary: 'Serve a gitsheets attachment by its on-record key',
        // Wildcard params get folded into params['*']; document the response
        // shape but skip strict param validation (the route does its own).
        response: {
          200: { type: 'string', description: 'Binary blob.' },
        },
      },
    },
    async (request: FastifyRequest, reply) => {
      const raw = (request.params as Record<string, string>)['*'] ?? '';
      const key = validateKey(raw);

      // <sheet>/<record path>/<name>; the record path may itself contain `/`.
      const segments = key.split('/');
      const sheetName = segments[0] ?? '';
      if (segments.length < 3 || !isSheetName(sheetName)) {
        throw new ApiNotFoundError(`attachment not found: ${key}`);
      }
      const name = segments[segments.length - 1] as string;
      const recordPath = segments.slice(1, -1).join('/');

      // Every sheet's getAttachment has the same shape; indexing the store by
      // a union of sheet names is too complex for tsc to type directly.
      const sheet = fastify.store.public[sheetName as 'people'] as Pick<PublicStore['people'], 'getAttachment'>;
      const blob = await sheet.getAttachment(recordPath, name);
      if (!blob) throw new ApiNotFoundError(`attachment not found: ${key}`);

      const etag = `"${blob.hash}"`;
      const { contentType, disposition, csp } = presentationFor(name);
      reply
        .header('ETag', etag)
        .header('Cache-Control', 'public, max-age=3600')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', csp)
        .header('Content-Disposition', disposition);
      if (request.headers['if-none-match'] === etag) {
        return reply.code(304).send();
      }

      // Stream rather than buffer: gitsheets serves small blobs from one
      // in-core read and pipes larger ones from git.
      return reply
        .type(contentType)
        .header('Content-Length', blob.size)
        .send(blob.stream());
    },
  );
}
