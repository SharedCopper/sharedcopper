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
  `https://sharedcopper.com/api/app-feedback`; `off` disables it; app.sharedcopper.com sets `off`, since it is the
  developers' instance) with backoff, and marks them sent. It sends the instance's `PUBLIC_URL`, the app revision,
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

## Steps

1. [ ] Plan (this file). **(current)**
2. [ ] Server: table, migration, `POST /api/feedback`, blobs, admin APIs, unit tests.
3. [ ] App: button, dialog, details switches, error ring buffer.
4. [ ] App: screenshot capture + annotation editor.
5. [ ] App: point-at-something (board items through the hit-test, UI elements).
6. [ ] Admin Feedback page.
7. [ ] Upstream: outbox + sender, `FEEDBACK_UPSTREAM_URL`; sharedcopper.com receiver; ops R2 bucket (needs yes).
8. [ ] Browser tests (on sentinel via rbuild), Neon review of the copy and UX, docs (user guide + self-hosting
       env var), deploy.

## Findings / gotchas

(none yet)

## Things not to do

- No third-party feedback/crash services. No unredacted pixels uploaded when the sender blacked something out.
- Don't send the reporter's email upstream unless they switched it on.
