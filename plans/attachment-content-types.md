---
status: done
depends: [attachments-serving]
specs:
  - specs/behaviors/storage.md
pr: 283
---

# Plan: serve attachments as images under a sandbox policy, or as downloads

## Scope

`GET /api/attachments/*` serves gitsheets attachments from the site's own
origin and picked `Content-Type` from the key's extension, `svg` included
as `image/svg+xml`, with no other headers. An SVG opened directly ran
script with the visitor's session on our origin.

The fix makes SVG safe on the way out rather than refusing it: SVG keeps
rendering inline so `<img>` embedding works, but only under a sandboxing
CSP. Sanitizing SVG on the way in waits for the change that first adds an
upload path accepting SVG (see Follow-ups).

In: the route's type table, its response headers, its tests, and the
storage spec's description of attachment serving.

Out: upload paths and importers. They are listed under Follow-ups.

## Implements

- [behaviors/storage.md](../specs/behaviors/storage.md#attachments):
  jpeg, png, gif, webp and avif render inline under
  `default-src 'none'; sandbox`; SVG renders inline only under
  `default-src 'none'; style-src 'unsafe-inline'; sandbox`; PDF keeps its
  type and downloads; everything else is `application/octet-stream` and
  downloads; every `200` and `304` carries `nosniff` and its policy.

## Approach

1. Spec first: a table of extension → type → disposition → policy, and
   the reasons.
2. Route: each inline type names its policy in the table, so SVG cannot
   be inline without one; download-only types get the strict policy. Set
   `X-Content-Type-Options`, `Content-Security-Policy` and
   `Content-Disposition` before the `304` branch so revalidations carry
   them too. The download filename is the key's last segment with anything
   outside `[A-Za-z0-9._-]` replaced.
3. Tests in `attachments.test.ts`.

## Validation

- [x] An `.svg` key is `image/svg+xml`, `inline`, `nosniff`, with the SVG
      policy, on `200` and `304`
- [x] A `.jpg` is `image/jpeg`, `inline`, with the ETag and `304`
      behaviour unchanged; the `304` carries `nosniff` and the strict policy
- [x] Every non-SVG type carries the strict policy
- [x] A PDF is `application/pdf` and downloads
- [x] Unknown, `.html`, `.xml` and extensionless keys download, with a
      sanitized filename
- [x] `type-check` + `lint` + API test suite green

## Notes

- **The SVG policy is GitHub's.** `raw.githubusercontent.com` serves an
  SVG with `Content-Type: image/svg+xml`,
  `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline';
  sandbox` and `X-Content-Type-Options: nosniff` (response headers checked
  2026-12-19).
- **Why it holds.** In the HTML spec, a `sandbox` directive without
  `allow-scripts` sets the sandboxed scripts flag, which blocks script.
  Without `allow-same-origin` it sets the sandboxed origin flag, which
  puts the document in an opaque origin, so it has no cookies or storage
  and fails same-origin checks
  (<https://html.spec.whatwg.org/multipage/browsers.html#sandboxing>,
  <https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/sandbox>).
  An SVG used as an image runs no script and loads no external resources
  (<https://developer.mozilla.org/en-US/docs/Web/SVG/Guides/SVG_as_an_image>).
- **Checked in a browser.** Headless Chrome 157 against a locally started
  API, with an SVG holding `<script>` and an `onload` handler that each
  rewrite the DOM:
  - Opened directly under the SVG policy, neither ran; from a control
    server without the policy, both ran.
  - In `<img>`, neither ran in either case.
  - Opened directly, inline `<style>` and `style=""` painted, and an
    embedded `data:` PNG was blocked. In `<img>` the same `data:` PNG
    rendered, so Chrome does not apply the image response's own CSP in an
    image context.
- **No `img-src data:` / `font-src data:`.** They would matter only when
  an SVG is opened directly; `<img>` embedding is unaffected. Matching
  GitHub keeps the directly opened case as narrow as possible.
- **PDF downloads.** Rendering a PDF inline puts the browser's PDF viewer
  on our origin, and a PDF can carry its own script. Inline-with-sandbox
  was not tried. The live data holds no PDF today, so nothing changes for
  readers.
- **No global CSP.** The app sets no global CSP or helmet, so the header
  is not duplicated or weakened.
- **What is served today.** A count of the live data repo's non-record
  files found only jpg, png and gif, so no served attachment changes type.

## Follow-ups

- **Sanitize SVG on upload.** It belongs to the change that first adds an
  upload path accepting SVG; avatars are re-encoded to JPEG and no other
  upload exists. That path should:
  - run the SVG through DOMPurify's SVG profile (`USE_PROFILES: { svg:
    true, svgFilters: true }`) or an equivalent allowlist sanitizer,
    dropping `<script>`, `on*` handlers, `<foreignObject>`, and
    `href`/`xlink:href` to anything but a fragment or `data:` image;
  - refuse a DOCTYPE or entity declarations before parsing;
  - cap the size;
  - store the sanitized bytes under a `.svg` name only.
- The laddr importer's blog media (`EXT_BY_MIME` in
  `scripts/import-laddr/importer.ts`) and `scripts/backfill-laddr-events.ts`
  name a stored file from the upstream `Content-Type`, `svg` included, and
  store the bytes as fetched. Both are operator-run against laddr. An SVG
  stored that way is served under the SVG policy but not sanitized; run
  it through the same sanitizer if either script runs again.
  `backfill-laddr-events.ts` also names any unrecognised type `.jpg`
  whatever the bytes are.
- `imageUpload.key` on project buzz (`routes/projects-buzz.ts`) is any
  string, so a buzz item can point at any existing attachment. It cannot
  write a blob; worth validating against the buzz item's own path.
