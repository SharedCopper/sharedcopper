# In-app feedback: a Send feedback button, screenshots, pointing at things

## Goal

A **Send feedback** button at the top right of the app (owner, 2026-12-10: "the app needs a feedback system too. like
a top right button to 'send feedback' and gives options to include metadata, screenshots, click on certain things in
particular, etc."). Feedback lands on the server it was sent from, where its admins read it, and the sender can opt in
to a copy for the SharedCopper developers.

## Decisions already made (don't re-ask)

- **Destination: the instance, plus opt-in upstream** (owner, 2026-12-10). Stored on the server it was sent from
  (SQLite metadata, screenshots in the blob store), read on an admin-only Feedback page. The dialog offers "Also
  send a copy to the SharedCopper developers", which the server forwards to sharedcopper.com.
- **Screenshots: in-app capture** (owner, 2026-12-10): the app renders its board canvas and the page around it into
  an image, with no browser prompt (works on iPhone), and the sender can draw highlight and black-out boxes first.
  Not `getDisplayMedia`.
- Self-hosted, no vendor relays: no Sentry or similar service.
- UI rules: plain TypeScript DOM via `h()`, accessible custom controls (switches, segmented chips), no native
  select/radio/checkbox, no `title=`, no alert/confirm/prompt. Public-facing copy gets a Gemini 4 Neon review.

## Design

### The button and dialog (app/)

- **Where:** a "Feedback" button in the editor's `.toolbar-right` (left of help, `#feedback-btn`), and the same in
  the shared header of the non-editor pages (`app/src/pages/menu.ts` area). Signed-in users only in v1; the login
  page doesn't have it.
- **Dialog:** kind as segmented chips (Bug, Idea, Question, Other), the message (required, 5,000 chars), then
  attachments:
  - **Screenshot** (up to 3): "Add screenshot" hides the dialog, captures the window, and opens a small editor:
    draw a box to highlight (outline) or to black out (filled), undo, done. The black-out is burned into the image
    before upload; nothing unredacted leaves the browser.
  - **Point at something** (up to 10): the dialog shrinks to a banner ("Click the thing you mean. Esc to finish.");
    hovering outlines the target; a click adds it as a removable chip. Targets:
    - Board/schematic items, through the editor's own hit-test: type, reference, UUID, layer, net, position in mm,
      and the document + seq.
    - UI elements: the nearest element with an accessible name (aria-label or text), its role, a short CSS path,
      and `data-feedback-id` where we add one.
    - Each pick also draws a numbered marker on screenshots taken after it.
  - **Details to include**, each a switch with a disclosure that shows exactly what is sent:
    - App: version and revision, page path, repo/project/board ids, document seq. On.
    - Browser and device: user agent, platform, screen and window size, pixel ratio, locale, time zone. On.
    - Graphics: WebGPU adapter info and renderer state. On.
    - Recent errors: the last 20 console errors and unhandled rejections (a ring buffer from page start). On.
    - Collaboration: connection state, peers, and the last 50 edits' kinds and times (no content). On.
    - **A copy of this board/schematic file**. Off.
  - **Send a copy to the SharedCopper developers**: off; shown only when the server has upstream enabled. With it, a
    second switch "Let the developers reply to me (sends my email)", off.
- **After sending:** "Thanks" with the feedback id.

### Capture

- The board/schematic canvas: read back from the WebGPU renderer (render a frame and copy it, as `gpu.ts` allows;
  no `preserveDrawingBuffer` hacks on the live context), then the DOM around it with `modern-screenshot`
  (maintained DOM-to-image), with the canvas element swapped for the read-back image. WebP at the device pixel
  ratio, capped at 2 MB per image.

### Server (server/)

- `POST /api/feedback` (multipart: `feedback` JSON, `screenshot-N` images, optional `file`), signed-in users,
  per-user rate limit, size caps (3 images × 2 MB, file 20 MB).
- Table `feedback` (Drizzle migration): id (UUIDv7), user id, kind, text, picks JSON, metadata JSON, created at,
  status (new, read, done), upstream (none, pending, sent, failed + error, attempts). Blobs at
  `feedback/<id>/screenshot-<n>.webp` and `feedback/<id>/<file name>` through `BlobStore`.
- Upstream: an outbox; a sender loop POSTs pending rows to `FEEDBACK_UPSTREAM_URL` (default
  `https://sharedcopper.com/api/app-feedback`; `off` disables it; app.sharedcopper.com keeps it on: it is the
  production instance and its users' copies should reach the developers too (owner, 2026-12-10)) with backoff, and marks them sent. It sends the instance's `PUBLIC_URL`, the app revision,
  and the reporter's email only when that switch was on.
- `GET /api/admin/feedback`, `GET /api/admin/feedback/<id>`, `PATCH` (status), screenshot/file downloads: server
  admins only.
- Admin page **Feedback** (account pages, server admins): list (new first, filter by status), detail with the
  screenshots, picks (each pick on a board links to the board, zoomed to the item), the metadata, and status
  buttons. Signed-in non-admins get 404.

### Upstream receiver (sharedcopper.com repo, separate)

- `POST /api/app-feedback` in the site's Worker: the same multipart shape; no Origin check or Turnstile (server to
  server), per-IP rate limit, size caps. D1 table `app_feedback`; images and files in an R2 bucket (an ops change).
  Read with wrangler (as `bun run feedback` does).
- **Contract** (the parent thread's, 2026-12-10; the instance side matches it, `server/src/feedback.ts`
  `FeedbackUpstream`, `upstreamJson`):
  - `multipart/form-data`, no auth header, no Origin. Total body at most 16 MB.
  - `feedback`: a JSON object, at most 64 KB. Required: `id` (the instance's feedback UUIDv7; the receiver dedupes
    on instance + id, so retries are safe), `instance` (the server's `PUBLIC_URL`, an absolute http(s) URL),
    `revision` (the app's git revision; `"unknown"` when the server has no `SHAREDCOPPER_REVISION`), `kind` (bug,
    idea, question, other), `text` (1 to 5,000 characters). Optional: `email` (only when the sender switched on "let
    the developers reply"). Extra keys, stored as-is, that the instance sends:
    - `createdAt` (ISO 8601 UTC), `page` (path and query it was sent from)
    - `screenshots` (how many `screenshot-N` parts follow), `file` (`{name, size}` or null)
    - `fileOmitted` (a string, only when the attached file is over 10 MB and stays on the instance)
    - `picks` (the FeedbackPick list, `app/src/feedback-types.ts`: `{kind: "board", type, class, text, uuid, ref?,
      layer?, net?, bboxMm, doc, seq}`, `{kind: "schematic", type, uuid?, ref?, value?, net?, sheet?, bboxMm?, doc,
      seq}`, `{kind: "ui", name, role, path, feedbackId?}`)
    - `metadata` (the sections the sender left on: `app`, `browser`, `graphics`, `errors`, `collab`)
    - `metadataOmitted` / `picksOmitted` (strings, when those would push the JSON over 64 KB: they stay on the
      instance)
  - Files: `screenshot-0` .. `screenshot-2` (`image/webp` or `image/png`, each at most 2 MB; checked by their bytes
    on the instance), optional `file` (at most 10 MB, `application/octet-stream`, its sanitized name).
  - Answers: 201 `{"id"}` stored, 200 same for a duplicate (both: `sent`, the id kept as `upstream_id`); 400
    `{"error"}` and 413: `failed` for good; 429, 5xx, 404 and connection errors: retried. Backoff from 1 minute,
    doubling, capped at 2 hours apart; given up (`failed`, with the last error) 24 hours after it was sent to the
    instance or after 20 tries. One send at a time, 15 s apart (the receiver allows 5 a minute per IP).

## Steps

1. [x] Plan (this file).
2. [x] Server: table, migration, `POST /api/feedback`, blobs, admin APIs, unit tests (`server/src/feedback.ts`,
       `node --test server/test/feedback-test.ts`: 10/10). The upstream outbox and sender came with it (step 7's
       instance side).
3. [x] App: button, dialog, details switches, error ring buffer (`app/src/feedback/`).
4. [x] App: screenshot capture + annotation editor (`capture.ts`, `annotate.ts`).
5. [x] App: point-at-something (board and schematic items through the hit-test, UI elements; `pick.ts`).
6. [x] Admin Feedback page (`app/src/pages/feedback-admin.ts`, `/admin/feedback`).
7. [x] Upstream: [x] outbox + sender, `FEEDBACK_UPSTREAM_URL` (instance side); [x] sharedcopper.com receiver, live
       2026-12-10 (its repo's `040bd63`: contract checked against the outbox; R2 bucket through ops `b986a65d`; D1
       migration 0002 applied; a prod probe stored a row and a screenshot, then was deleted).
8. [x] [x] Browser tests (`scripts/feedback-test.sh` on sentinel: server 10/10, browser F1–F6 all pass);
       [x] docs (`docs/guide/feedback.md`, `docs/deploy.md#feedback`); [x] deploy (app.sharedcopper.com runs `95e1726` since 2026-12-10, through ops `2cd8cfc4`; upstream copies left on);
       [x] Neon review of the copy (2026-12-12): the dialog says the admins get your name, email, and page, and what
       the developers' copy holds (no name; email only with replies; a file over 10 MB stays); **App and page** no
       longer claims the address (always sent); live session and graphics described as sent; IDs; the counter is
       described by the textarea, not announced per keystroke; each **Show what's sent** names its section; **Point at
       something (n of 10)**; "Feedback sent"; admin page: section names as the dialog's, "pointed at", developer
       copy states, a filter name, link names per pick, a space before the handle; guide fixed to match (schematic
       picks, the file has no preview, **All**, only a new one is marked read). Kept: the server's lowercase errors
       (every API's style). A longer pick banner covered the top nav (F2 failed), so it stays short: "Click what you
       mean, then Done (or Esc)." It still covered the nav after the header overhaul, so it sits at the bottom now
       (2026-12-18, `plans/ui-overlaps.md`). `scripts/feedback-test.sh` on sentinel: server 10/10, browser F1-F6.

## Findings / gotchas

- Blobs: the file goes to `feedback/<id>/file/<name>` (not `feedback/<id>/<name>`), so a file named like a
  screenshot can't collide. The name is its base name with plain characters only (`safeFileName`).
- Screenshots are checked by their bytes (RIFF/WEBP or the PNG signature), not the browser's content type; the
  extension stored follows the bytes. Safari's `toBlob` can't encode WebP and returns PNG: accepted.
- Without `PUBLIC_URL` a copy can't name its instance (the receiver requires it): upstream is off by default then, and
  an explicit `FEEDBACK_UPSTREAM_URL` without `PUBLIC_URL` stops the server (`needs PUBLIC_URL`).
- The server runs on Node's type stripping (`erasableSyntaxOnly`): no constructor parameter properties
  (`error TS1294: This syntax is not allowed when 'erasableSyntaxOnly' is enabled.`).
- Rate limit: 10 per user per hour, counted from the table (survives restarts).
- Admin page path: `/admin/feedback` ("admin" is a reserved slug, so no org can shadow it). Admin APIs answer 401
  signed out and 404 to non-admins.

- Picking: Esc ends pick mode, but the same keydown then reached the reopened `<dialog>` as a close request and
  closed it (F3: the dialog was gone after picking). The pick handler now `preventDefault()`s Esc and resolves on
  the next task.
- The first account on a server is its admin, so the browser test's usual "Test" user sees the admin page; the
  non-admin checks sign in as Bob.
- modern-screenshot 4.7 copies only the `value` attribute of form controls into its clone: ticked checkboxes showed
  unticked (the layer panel), chosen options showed the first, and textareas their markup text. `captureWindow`
  marks the live state in `data-fb-*` attributes for the capture and `onCloneEachNode` turns them into
  `checked` / `selected` / text content on the clones. Clones may live in another document: no `instanceof`.
- Sentinel test fixtures (core harness, test boards, fonts, downloads) were copied into this worktree's sentinel
  checkout from another one; a cold checkout needs them built or fetched first, as for the other browser tests.
- The image copies only the app files the server imports at run time (`Dockerfile`, "The server imports ..."):
  `server/src/feedback.ts` imports values from `app/src/feedback-types.ts`, so the first image's server didn't start
  (CI smoke test: `curl: (7) Failed to connect to 127.0.0.1 port 8080`). A new run-time import from `app/` needs
  its `COPY` line.

## Things not to do

- No third-party feedback/crash services. No unredacted pixels uploaded when the sender blacked something out.
- Don't send the reporter's email upstream unless they switched it on.
