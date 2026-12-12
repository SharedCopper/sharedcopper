# App docs: user guide and contextual help

## Goal

User (2026-12-10): "app needs docs". Picked option 4: an in-app guide **and** contextual help, with Gemini 4 Neon
writing the main prose and Claude reviewing it (not the other way round).

## Decisions already made

- Source: Markdown in `docs/guide/*.md` (reads on GitHub too), rendered **at build time** by a Vite plugin
  (`marked`), served by the app at `/docs` and `/docs/<page>` (both slugs `docs` and `help` are already reserved in
  `server/src/slugs.ts`). No runtime Markdown library.
- Pages (slug: scope): `index` getting started; `accounts` sign-in, orgs, repos, visibility, tokens; `projects`
  upload, import from other tools, download, delete and trash, Update Files; `board-editor`; `schematic-editor`;
  `sync` schematic and board together; `history`; `git` clone/pull/push and mirrors; `shortcuts`.
- `shortcuts.md` is the single source for the `?` overlay: `## Board editor` / `## Schematic editor` /
  `## Everywhere` sections, each a `| Keys | Action |` table; the plugin exports them as data.
- Contextual help: a Help link in every page header (board page, home, account pages); `?` opens the shortcut
  overlay in the editors; dialogs and panels built on the shared shells link their guide section.
- Neon writes the guide in its own worktree (only `docs/guide/`); Claude builds the plumbing on `master`
  meanwhile, then reviews the prose against the code and lands both.

## Progress

- [x] Neon writes `docs/guide/` (worktree commit `faf1d82`, copied in)
- [x] Plumbing: `app/guide-plugin.ts`, `docs.html` + `src/docs/`, server route, header Help links, Docker build
- [x] `?` shortcut overlay from `shortcuts.md` (`src/shortcuts-overlay.ts`, toolbar button)
- [x] Help links in dialogs/panels (`src/help.ts`: one topic map; DialogShell, panelFrame, SetupPanel, 6 own heads,
      History/MCAD dock heads)
- [x] Review Neon's prose against the code: 3 parallel Claude reviewers, ~60 findings; Neon applied them all
- [x] Neon review of the UI text Claude adds: applied all but "Help" → "Guide" for the header link (kept "Help":
      the conventional label people look for)
- [x] Build, 22 unit tests, server typecheck, and `scripts/guide-test.sh` (G1–G7) pass on sentinel
- [x] Pushed (`8e69963`, `8e519fa`); CI "Build image" run 48527194446 passed on attempt 2 (attempt 1: the fonts
      download from ftpmirror.gnu.org timed out, ISSUES.md)
- [x] Live on app.sharedcopper.com: 2026-12-10 3:41 PM PST (23:41Z), `/health` revision `a174e5d` (contains
      `8e519fa`), `/docs` and `/docs/shortcuts` answer 200. How it got there:
      - None of ops' scheduled Renovate runs had started since 2026-12-08 9:58 PM PST (2026-12-09 05:58Z, run
        48240014423), so Cameron OK'd a manual run (48663338449).
      - Its batch failed app-check on sentinel (PR cinderblock/ops#28): the image stops without `PUBLIC_REPOS`
        ("PUBLIC_REPOS must be "allow" ... or "deny" (got undefined)") and has no `/healthz`. Cameron OK'd ops
        `7008d975` (sentinel `PUBLIC_REPOS: deny`, smoke on `/health`); the next run (48673961068) merged the batch.
- [x] (Decided: retire it, [retire-sentinel-instance.md](retire-sentinel-instance.md).) Sentinel (sharedcopper.tomsawyerlabs.com) is crash-looping on the new image and answers 502: "/data/sharedcopper.db
      is from before the repo model (accounts phase 2), which started over without a migration ... back up the data
      dir, then start with an empty one". Its `sharedcopper_data` volume holds 61 MB (3 boards). Needs Cameron's call:
      back up and start empty, roll sentinel back to `e60ce37`, or retire the sentinel instance.

## Findings

- Board and schematic key events never reach KiCad's tool framework in the core: only the JS handlers in
  `app/src/collab/` and `app/src/schematic/` define shortcuts. Desktop KiCad hotkeys don't carry over by themselves.
- Code bugs found by the review and fixed: `Shift+Space` (zone 45°/free) was eaten by the local-origin `Space`
  handler (`collab/ui.ts`); `Alt+T`, `Alt+Shift+V`, `Alt+/` compared `e.key`, which macOS's Option changes (now
  `e.code` too).
- Neon's first draft had placeholders like `<Provider>` in prose: GitHub drops them as HTML tags; the plugin now
  refuses raw HTML.
- The overlay's segmented control inside the scrolling grid collapsed to 0 px tall (`overflow: hidden` makes a grid
  item's minimum height 0): it now sits outside the scrolling body. Found by G6 ("shortcuts-body intercepts
  pointer events").
- sentinel's rbuild checkout for this tree had a core from 2026-11-24 (`core.fontIndex is not a function`);
  `scripts/guide-test.sh` takes `CORE=` (the test copied a 2026-12-09 core into `build/core-1209`). The Playwright
  container sees only this checkout, so a core from another checkout must be copied in.
- Guard rails in `app/test/unit/guide.test.ts`: every link between guide pages, every `src/help.ts` topic, and every
  `/docs` link in `app/*.html` must land on an existing page and heading.

## Things not to do

- No `title=` tooltips, no native selects or `alert`/`confirm`.
- Don't hand-maintain a second shortcut list in code: the overlay reads `shortcuts.md`.
