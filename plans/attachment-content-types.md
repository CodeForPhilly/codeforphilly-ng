---
status: done
depends: [attachments-serving]
specs:
  - specs/behaviors/storage.md
pr: 283
---

# Plan: serve attachments as raster images or downloads only

## Scope

`GET /api/attachments/*` serves gitsheets attachments from the site's own
origin and picked `Content-Type` from the key's extension, `svg` included
as `image/svg+xml`. An SVG opened directly runs script with the visitor's
session on our origin.

In: the route's type table, its response headers, its tests, and the
storage spec's description of attachment serving.

Out: upload paths and importers. They are listed under Follow-ups where
they can store a type that no longer renders.

## Implements

- [behaviors/storage.md](../specs/behaviors/storage.md#attachments): only
  jpeg, png, gif, webp and avif render inline; PDF keeps its type and
  downloads; everything else, SVG included, is `application/octet-stream`
  and downloads; every `200` and `304` carries `nosniff` and
  `Content-Security-Policy: default-src 'none'; sandbox`.

## Approach

1. Spec first: a table of extension → type → disposition, and the headers.
2. Route: split the table into inline raster types and download-only
   types, drop `svg`, set `X-Content-Type-Options`,
   `Content-Security-Policy` and `Content-Disposition` before the `304`
   branch so revalidations carry them too. The download filename is the
   key's last segment with anything outside `[A-Za-z0-9._-]` replaced.
3. Tests in `attachments.test.ts`.

## Validation

- [x] An `.svg` key is `application/octet-stream`,
      `Content-Disposition: attachment; filename="…"`, `nosniff`, sandbox CSP
- [x] A `.jpg` is `image/jpeg`, `inline`, with the ETag and `304`
      behaviour unchanged; the `304` carries `nosniff` and the CSP
- [x] A PDF is `application/pdf` and downloads
- [x] Unknown, `.html`, `.xml` and extensionless keys download, with a
      sanitized filename
- [x] `type-check` + `lint` + API test suite green

## Notes

- **PDF downloads.** Rendering a PDF inline puts the browser's PDF viewer
  on our origin, and a PDF can carry its own script. Chrome's viewer also
  refuses to run under a `sandbox` CSP, so inline-with-sandbox would show a
  blocked page. The live data holds no PDF today, so nothing changes for
  readers.
- **CSP and `<img>`.** A CSP on the image response governs only that
  response when it is opened as a document; the embedding page's policy
  decides whether an `<img>` may load it. The app sets no global CSP or
  helmet, so the header is not duplicated or weakened.
- **What is served today.** A count of the live data repo's non-record
  files found only jpg, png and gif, so no served attachment changes type.

## Follow-ups

- The laddr importer's blog media (`EXT_BY_MIME` in
  `scripts/import-laddr/importer.ts`) and `scripts/backfill-laddr-events.ts`
  name a stored file from the upstream `Content-Type`, `svg` included, and
  store the bytes as fetched. Both are operator-run against laddr; an SVG
  stored that way would now download instead of showing. Drop `svg` there
  or rasterize it if either runs again.
- `imageUpload.key` on project buzz (`routes/projects-buzz.ts`) is any
  string, so a buzz item can point at any existing attachment. It cannot
  write a blob; worth validating against the buzz item's own path.
