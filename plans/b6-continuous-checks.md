# B6: continuous checks

Status (2026-12-30): **being built.** From [parity.md](parity.md), "B track": "server-side DRC/ERC after every op group, results live for everyone; named versions produce fab outputs automatically".

## Goal

Nobody has to remember to run the checks. While people edit, the server keeps DRC and ERC up to date, and everyone on the page sees the count and the markers. A version that somebody names has its fabrication files ready.

## Decisions

- **After the edits, not after each one.** A check starts once a document has been quiet for a moment, and at most a while after the first unchecked change, so a check never runs behind every step of a drag. One check covers all the edits before it.
- **Only while somebody looks.** A document with nobody on it isn't checked. Opening one whose last result is old checks it.
- **A lane of its own.** Automatic checks run in a second job worker, one at a time for the whole server, on a thread with the lowest priority. What a person asks for (exports, DRC on the server, fills) never waits behind them. The worker ends when there has been nothing to check for a while, so an idle server doesn't keep a second core in memory.
- **A slow board is checked less often.** After a check that took N seconds, the next one of that document waits at least 4 × N. So one document never takes more than a fifth of one thread.
- **Not counted against anybody's job minutes.** It's the server's own work, as thumbnails are. The two rules above bound it instead.
- **On for every project, with a switch** in the repository's settings (owners). The panels say that the checks are automatic. A repository in which nobody wants them turns them off.
- **A person's own run stays theirs.** A result that a page made itself, at the same revision or a later one, isn't replaced by the server's.
- The checks of plugins don't run by themselves: they'd run on every page at once.

## Steps

- [x] a. The server: the lane, when to check, and the switch. Tests: a server test with a stand-in worker, and one with the real core
- [x] b. The page: the panels and the **DRC** and **ERC** buttons say that the result is automatic and whether it's up to date; markers change under the person's hands without disturbing a selection, an open menu, or a comment being typed
- [x] c. A named version has its fabrication files: Gerbers, drill files, positions, and the BOM, made once and kept, offered in **History**
- [x] d. The guide, a Gemini review, and the gate's steps (the gate itself is still to run)
- [x] e. ERC knows KiCad's libraries, on the server and in the page (see Findings)

## Findings

- The server has one job worker with one core for everything (`server/src/jobs.ts`), and its jobs run in the order they come. A DRC of a large board would hold up a person's export there.
- A server's DRC result already goes to every page and draws its markers there (`DrcPanel.showServer`), and the count is on the **DRC** button. So most of the page's work is to say where a result came from, and to leave alone what the person is doing.

- The server's DRC ran without the schematic, so it left out what a page's own run finds (the parity tests). It now takes the project's schematic, and an edit of the schematic checks the board again.
- ERC never had KiCad's libraries, neither on the server nor in the page: "The current configuration does not include the symbol library" for every part from one (189 warnings on `complex_hierarchy`). With the count on the button, that hides what matters. Now both take them from `CHECK_LIBRARIES` (`core-harness/src/lib_tables.h`): the named items of each official library alone, so a whole library isn't parsed. `SchErcLibraryNeeds()` tells the page and the job what to bring. The organization's libraries count too; a user's own only in their page.
- `kicad-cli` names the placement file and the BOM alike (`<board>.csv`), so in one folder one replaces the other: they're `<board>-positions.csv` and `<board>-bom.csv`.
- Local checks (2026-12-30): `checks.mjs` 13/13, `drc.mjs` 9/9, `board-setup.mjs` 25/25, `collab.mjs`, the server's `checks`, `jobs`, `mcp`, `accounts`, `repos`, and `routes` tests. Only on the build host: `drc-libraries-test.ts` (needs all the footprint libraries; with step e it and `erc-libraries-test.ts` run in the `drc` step, on `kicad-web-core-mcad`, which this machine hasn't linked since) and the rest of `history.mjs`.

## Don't

- Don't run an automatic check in the pages: each would do the same work.
- Don't fill zones for a check. An automatic check doesn't change the design.
