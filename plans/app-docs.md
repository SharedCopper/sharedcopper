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

- [ ] Neon writes `docs/guide/` (current, in a worktree)
- [ ] Plumbing: Vite plugin, `/docs` page, server route, header Help links
- [ ] `?` shortcut overlay from `shortcuts.md`
- [ ] Help links in dialogs/panels
- [ ] Review Neon's prose against the code (UI labels, keys, behaviour)
- [ ] Neon review of the UI text Claude adds (Help labels, overlay)
- [ ] Typecheck, unit tests, browser check on sentinel; commit, push, deploy check

## Findings

## Things not to do

- No `title=` tooltips, no native selects or `alert`/`confirm`.
- Don't hand-maintain a second shortcut list in code: the overlay reads `shortcuts.md`.
