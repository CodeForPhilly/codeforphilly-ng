/**
 * Tests for GET /api/attachments/:key — implements
 * specs/behaviors/storage.md → "Attachments".
 *
 * Seeds binary blobs at the path the attachment key points to, then
 * exercises the route via Fastify inject. Path-traversal + missing-key
 * cases verify the validator and the git-cat-file failure translation.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createFullDataRepo, createPrivateStorageDir } from './helpers/test-full-repo.js';
import { seedRawBlob } from './helpers/seed-fixtures.js';

let dataRepo: { path: string; cleanup: () => Promise<void> };
let privateStore: { path: string; cleanup: () => Promise<void> };
let app: FastifyInstance | undefined;

async function bootApp(): Promise<FastifyInstance> {
  return buildApp({
    serverOptions: { logger: false },
    overrideEnv: {
      CFP_DATA_REPO_PATH: dataRepo.path,
      STORAGE_BACKEND: 'filesystem',
      CFP_PRIVATE_STORAGE_PATH: privateStore.path,
      CFP_JWT_SIGNING_KEY: 'test-jwt-signing-key-at-least-32-chars!!',
      NODE_ENV: 'test',
    },
  });
}

// Minimal valid PNG: 8-byte signature + IHDR + IEND. Not a real image
// (no IDAT), but byte-comparable through git cat-file and the route.
const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // PNG signature
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, // IHDR chunk header
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x00, 0x00, 0x00, 0x00, 0x3b, 0x7e, 0x9b,
  0x55, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

const STRICT_CSP = "default-src 'none'; sandbox";
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

beforeEach(async () => {
  dataRepo = await createFullDataRepo();
  privateStore = await createPrivateStorageDir();
});

afterEach(async () => {
  if (app) {
    await app.close();
    app = undefined;
  }
  await dataRepo.cleanup();
  await privateStore.cleanup();
});

describe('GET /api/attachments/*', () => {
  it('serves a seeded avatar by key with image/png Content-Type', async () => {
    await seedRawBlob(
      dataRepo.path,
      'people/chris/avatar.png',
      TINY_PNG,
      'seed avatar for chris',
    );
    app = await bootApp();

    const res = await app.inject({
      method: 'GET',
      url: '/api/attachments/people/chris/avatar.png',
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toContain('max-age=3600');
    expect(Buffer.from(res.rawPayload).equals(TINY_PNG)).toBe(true);
  });

  it('infers Content-Type from each known extension', async () => {
    const cases: Array<{ path: string; type: string }> = [
      { path: 'people/a/avatar.jpg', type: 'image/jpeg' },
      { path: 'people/b/avatar.jpeg', type: 'image/jpeg' },
      { path: 'people/c/avatar.webp', type: 'image/webp' },
      { path: 'people/d/avatar.gif', type: 'image/gif' },
      { path: 'people/e/avatar.avif', type: 'image/avif' },
      { path: 'people/f/doc.pdf', type: 'application/pdf' },
      { path: 'people/h/avatar.svg', type: 'image/svg+xml' },
      { path: 'people/i/AVATAR.PNG', type: 'image/png' },
      { path: 'people/g/unknown.xyz', type: 'application/octet-stream' },
    ];
    for (const { path } of cases) {
      await seedRawBlob(dataRepo.path, path, Buffer.from([0x00, 0x01]), `seed ${path}`);
    }
    app = await bootApp();

    for (const { path, type } of cases) {
      const res = await app.inject({ method: 'GET', url: `/api/attachments/${path}` });
      expect(res.statusCode, `${path} status`).toBe(200);
      expect(res.headers['content-type'], `${path} content-type`).toBe(type);
      expect(res.headers['content-security-policy'], `${path} csp`).toBe(
        type === 'image/svg+xml' ? SVG_CSP : STRICT_CSP,
      );
    }
  });

  it('serves an .svg inline as image/svg+xml only under the SVG sandbox policy, on 200 and 304', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    await seedRawBlob(dataRepo.path, 'people/svg/avatar.svg', svg, 'seed svg');
    app = await bootApp();

    const first = await app.inject({ method: 'GET', url: '/api/attachments/people/svg/avatar.svg' });
    expect(first.statusCode).toBe(200);
    expect(first.headers['content-type']).toBe('image/svg+xml');
    expect(first.headers['content-disposition']).toBe('inline');
    expect(first.headers['x-content-type-options']).toBe('nosniff');
    expect(first.headers['content-security-policy']).toBe(SVG_CSP);
    expect(Buffer.from(first.rawPayload).equals(svg)).toBe(true);

    const second = await app.inject({
      method: 'GET',
      url: '/api/attachments/people/svg/avatar.svg',
      headers: { 'if-none-match': first.headers.etag as string },
    });
    expect(second.statusCode).toBe(304);
    expect(second.headers['x-content-type-options']).toBe('nosniff');
    expect(second.headers['content-security-policy']).toBe(SVG_CSP);
  });

  it('serves a .jpg inline as image/jpeg with nosniff and the sandbox CSP, 304 unchanged', async () => {
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    await seedRawBlob(dataRepo.path, 'people/jpg/avatar.jpg', jpg, 'seed jpg');
    app = await bootApp();

    const first = await app.inject({ method: 'GET', url: '/api/attachments/people/jpg/avatar.jpg' });
    expect(first.statusCode).toBe(200);
    expect(first.headers['content-type']).toBe('image/jpeg');
    expect(first.headers['content-disposition']).toBe('inline');
    expect(first.headers['x-content-type-options']).toBe('nosniff');
    expect(first.headers['content-security-policy']).toBe(STRICT_CSP);
    expect(first.headers['cache-control']).toBe('public, max-age=3600');
    const etag = first.headers.etag as string;
    expect(etag).toMatch(/^"[0-9a-f]{40,64}"$/);

    const second = await app.inject({
      method: 'GET',
      url: '/api/attachments/people/jpg/avatar.jpg',
      headers: { 'if-none-match': etag },
    });
    expect(second.statusCode).toBe(304);
    expect(second.body).toBe('');
    expect(second.headers.etag).toBe(etag);
    expect(second.headers['x-content-type-options']).toBe('nosniff');
    expect(second.headers['content-security-policy']).toBe(STRICT_CSP);
  });

  it('serves a PDF with its real type but as a download', async () => {
    await seedRawBlob(dataRepo.path, 'people/pdf/scan.pdf', Buffer.from('%PDF-1.4'), 'seed pdf');
    app = await bootApp();

    const res = await app.inject({ method: 'GET', url: '/api/attachments/people/pdf/scan.pdf' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe('attachment; filename="scan.pdf"');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBe(STRICT_CSP);
  });

  it('downloads unknown and script-capable types, with a sanitized filename', async () => {
    const cases: Array<{ path: string; url?: string; filename: string }> = [
      { path: 'people/u/unknown.xyz', filename: 'unknown.xyz' },
      { path: 'people/u/page.html', filename: 'page.html' },
      { path: 'people/u/feed.xml', filename: 'feed.xml' },
      { path: 'people/u/noext', filename: 'noext' },
      { path: 'people/u/we"ird name.bin', url: 'people/u/we%22ird%20name.bin', filename: 'we_ird_name.bin' },
    ];
    for (const { path } of cases) {
      await seedRawBlob(dataRepo.path, path, Buffer.from('<x/>'), `seed ${path}`);
    }
    app = await bootApp();

    for (const { path, url, filename } of cases) {
      const res = await app.inject({ method: 'GET', url: `/api/attachments/${url ?? path}` });
      expect(res.statusCode, `${path} status`).toBe(200);
      expect(res.headers['content-type'], `${path} content-type`).toBe('application/octet-stream');
      expect(res.headers['content-disposition'], `${path} disposition`).toBe(`attachment; filename="${filename}"`);
      expect(res.headers['x-content-type-options'], `${path} nosniff`).toBe('nosniff');
      expect(res.headers['content-security-policy'], `${path} csp`).toBe(STRICT_CSP);
    }
  });

  it('returns 404 for a key not in HEAD', async () => {
    app = await bootApp();
    const res = await app.inject({
      method: 'GET',
      url: '/api/attachments/people/nobody/avatar.png',
    });
    expect(res.statusCode).toBe(404);
    const body = res.json();
    expect(body.success).toBe(false);
    expect(body.error?.code).toBe('not_found');
  });

  it('does not serve files outside the data repo via URL-based traversal', async () => {
    // Fastify normalizes `..` segments in the URL path before our handler
    // sees them, so `/api/attachments/../etc/passwd` becomes `/etc/passwd`
    // (no route match → 404). Our validator catches `..` segments too as
    // defense in depth, but the operative contract is: traversal never
    // serves a 200 from a file outside the data repo.
    app = await bootApp();
    const cases = [
      '/api/attachments/../etc/passwd',
      '/api/attachments/people/../../foo',
    ];
    for (const url of cases) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).not.toBe(200);
    }
  });

  it('rejects keys with embedded null bytes with 422', async () => {
    app = await bootApp();
    // %00 decodes to a null byte; the validator rejects control chars
    // explicitly so even if Fastify lets it through to the route, we 422.
    const res = await app.inject({
      method: 'GET',
      url: '/api/attachments/people/chris/avatar%00.png',
    });
    expect(res.statusCode).toBe(422);
  });

  it('serves binary content byte-identical (no transcoding)', async () => {
    // Include all bytes 0-255 to verify the streaming path is byte-clean.
    const allBytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    await seedRawBlob(
      dataRepo.path,
      'people/binary-test/data.bin',
      allBytes,
      'seed binary test',
    );
    app = await bootApp();

    const res = await app.inject({
      method: 'GET',
      url: '/api/attachments/people/binary-test/data.bin',
    });
    expect(res.statusCode).toBe(200);
    expect(Buffer.from(res.rawPayload).equals(allBytes)).toBe(true);
  });

  it('sends the blob hash as an ETag and answers a matching If-None-Match with 304', async () => {
    await seedRawBlob(dataRepo.path, 'people/etag/avatar.png', TINY_PNG, 'seed etag avatar');
    app = await bootApp();

    const first = await app.inject({ method: 'GET', url: '/api/attachments/people/etag/avatar.png' });
    expect(first.statusCode).toBe(200);
    const etag = first.headers.etag as string;
    expect(etag).toMatch(/^"[0-9a-f]{40,64}"$/);

    const second = await app.inject({
      method: 'GET',
      url: '/api/attachments/people/etag/avatar.png',
      headers: { 'if-none-match': etag },
    });
    expect(second.statusCode).toBe(304);
    expect(second.body).toBe('');
  });

  it('serves an empty blob as 200 with an empty body', async () => {
    await seedRawBlob(dataRepo.path, 'people/empty/blank.bin', Buffer.alloc(0), 'seed empty blob');
    app = await bootApp();

    const res = await app.inject({ method: 'GET', url: '/api/attachments/people/empty/blank.bin' });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.length).toBe(0);
  });

  it('returns 404 for a key outside any sheet', async () => {
    app = await bootApp();
    const res = await app.inject({ method: 'GET', url: '/api/attachments/not-a-sheet/x/y.png' });
    expect(res.statusCode).toBe(404);
  });

  it('streams a blob larger than 1 MiB intact, with Content-Length', async () => {
    const big = Buffer.alloc(3 * 1024 * 1024 + 17);
    for (let i = 0; i < big.length; i++) big[i] = (i * 31 + 7) & 0xff;
    await seedRawBlob(dataRepo.path, 'people/big/scan.pdf', big, 'seed a large attachment');
    app = await bootApp();

    const res = await app.inject({ method: 'GET', url: '/api/attachments/people/big/scan.pdf' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-length']).toBe(String(big.length));
    expect(res.rawPayload.equals(big)).toBe(true);
  });
});

