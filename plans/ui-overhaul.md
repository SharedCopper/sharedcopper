# App UI overhaul (everything around the editors)

## Goal

Make the app outside the schematic and PCB editors work nicer (owner, 2026-12-10): the home page and `/new`,
sign-in, settings, org pages, repo settings, the header and account menu, and the guide's shell. One visual
language, coherent navigation, clear states, good phone layout. Started on Gemini 4 Neon (baseline screenshots
only, then out of quota); finished by Claude in branch `ui-overhaul`.

## Scope

- In: `app/boards.html` + `app/src/boards.ts` + `app/src/boards.css` (home, `/new`), `app/account.html` +
  `app/src/pages/*` (login, settings, org, repo settings, menu, shared controls), `app/docs.html`'s header.
- Out: the editor page (`app/index.html`, `main.ts`, `view.ts`, `schematic/`, `collab/`, `style.css`), server APIs,
  and the login page's "New server?" card (a pending decision for the owner).

## Decisions

- Plain TypeScript DOM via `h()` stays; no framework. Accessible custom controls only (segmented, switch, menu
  button), no native select/radio/checkbox, no `title=`, no alert/confirm/prompt.
- One header on every non-editor page: brand, Repositories (home), Guide, and the account menu (with a
  New repository button when signed in). Same width as the page.
- Upload moves to `/new` only; the home page gets a New repository button. (Tests that uploaded from `/` go to
  `/new`.)
- Times: compact local (today: time only; this year: no year), 12-hour per locale with zone, UTC a tap away.
- Downloads collapse into one Download menu per project/board; Delete stays a `button.link-btn.danger` (tests).
- Keep every id and data- attribute the browser tests use (accounts, convert, project, deploy).

## Audit (baseline: Neon's screenshots of master `4c34c80`, mock server)

1. No navigation: the header has the brand and the account menu only; the home page's header has a tagline the
   others don't; home is 1100 px wide, account pages 820 px, so the page jumps between them.
2. Home is a dump of four cards: repos, a large upload form, projects, boards. Projects and boards repeat the
   repo list. Each project has five underlined text links (Open, Board Only, Zip (KiCad 10), Zip (Nightly),
   Delete); at phone width they overflow and Delete is clipped.
3. The upload form: org chips, drop zone, and title squeezed onto one row; the disabled button is a pale blob;
   a five-line paragraph of fine print under it.
4. Boards table at phone width: dates wrap into four lines, the "Now" column floats, actions wrap.
5. Times are long ("Dec 10, 2026, 12:40 AM PST") with a dotted underline everywhere: noisy in dense rows.
6. Org page: the only owner's row is laid out differently from the others; role chips and "Since" don't line up;
   the "New repositories start as" segmented control stretches the full card width.
7. Repo settings: Transfer preselects a destination and shows a red Transfer button by default; the mirror status
   reads "pushed: Pushed 3 commits"; the slug field is short beside a long display name field.
8. Login: providers are half-width buttons in a full-width card; the header shows "Sign in" on the sign-in page.
9. Buttons: one accent style for nearly everything (Save, Add a passkey, Create token, Invite) beside outlined
   and link-styled ones; no consistent hierarchy or sizes.
10. Silent failure: the home list's 10 s refresh swallows errors (`.catch(() => {})`).

## Steps

1. [x] Plan and audit (this file)
2. [x] Tokens and base styles: type scale, spacing, buttons (primary, secondary, quiet, danger), inputs, focus,
       cards, dark theme; header shell shared by home, account pages, and the guide
3. [x] Home: hero for signed-out visitors, repositories first with New repository, projects and boards tidied,
       Download menus, phone layout; `/new` as its own page
4. [x] Account pages: login, settings, org, repo settings layout and copy fixes
5. [x] Tests updated (`/new` uploads), typecheck, unit tests, browser tests on sentinel
6. [x] Screenshots after, land on master, deploy, check `/health`

## Findings

- A `[hidden]` element with a class that sets `display` (`a.btn`) still shows: shell.css has a global
  `[hidden] { display: none !important }` first.
- `.card h3` (uppercase section labels in settings) also caught the project titles on the home page: they're
  `.card h3.project-title`, styled back.
- The home list's refresh used to swallow errors (`.catch(() => {})`) and treat a failing `/api/projects` as empty:
  both now say so in the list's status line (and clear once a refresh works).
- Signed out, the lists showed Delete on public projects (the server refuses it): hidden signed out. Signed-in
  viewers still see it (the list API doesn't say who may delete); the server's refusal shows in the row.
- Copy is not yet reviewed by Gemini 4 Neon (out of quota until about 2026-12-12): the hero text, the upload notes,
  and the new labels (Download menu items, "Board alone", "Your page") want that review.
- `actions.after(error)` is a no-op while `actions` has no parent: the board row's refused-delete reason never
  showed (project P19, `waiting for locator('#boards tr[data-board=…]').locator('.row-error')`). The actions cell
  is built before `addDelete` now.
- A fresh rbuild tree on sentinel lacks the fixtures: `.cache/testboards/esp-xb2-head` (tar from the main checkout),
  `build/wasm/kicad/extra/core-harness` and `build/src/kicad` (copied from tree `603bc109`; project and convert
  need `build/src/kicad/demos` and `qa/data/pcbnew/plugins`).
- WebKit screenshots on the mock fail (`Emulation.setAuthCredentials … can't be processed`): walk.py's http
  credentials; phone checks ran in Chromium only.

## Progress

- 2026-12-10: Neon captured baseline screenshots, then hit its quota. Claude took over: shared shell (`shell.css`,
  one header on home, account pages, and the guide), home and `/new` rebuilt, account pages tidied, guide wording
  and browser tests updated. Screens checked on the mock server (desktop light and dark, phone): no horizontal
  overflow, no forbidden controls.
- 2026-12-10: Browser suites on sentinel pass: accounts 25/25, guide, convert 33/33, project 20/20 (cairo and
  webgpu), after two fixes (Cancel's `quiet-btn`, the row error). Landed on master.
- 2026-12-10 3:36 PM PST (23:36Z): `a174e5d` on master; CI "Build image" run 48669398112 passed. Not live:
  app.sharedcopper.com `/health` still says `c3ddea4`. The ops Renovate runs stalled since 2026-12-09 05:58Z
  (plans/app-docs.md); the deploy waits on Cameron's yes to start ops' `renovate.yml` by hand.
- 2026-12-10 ~5:15 PM PST (2026-12-11 ~01:15Z): Cameron approved the manual ops Renovate run (48687763511, success;
  ops#28 `renovate/ghcr.io-apps` merged). app.sharedcopper.com `/health` reports `a174e5d`.
- The sign-in page's "New server?" card stays (Cameron: keep it while no users exist): it already shows only
  when `userCount() === 0`; prod reports `firstAccount: false`.
- Open: Gemini 4 Neon review of the new copy once its quota resets (about 2026-12-12).
