# Files and pushes that merge (B3's leftover)

Goal: files made from an older version of a project come in without undoing what changed here meanwhile. Today an import with a `base` that isn't the live version is refused (409), a `git push` made while someone edits is refused ("pull first"), a mirror whose commits change the project after the two parted goes to a dated branch, and Update Files… compares the files with the live version, so an older download undoes newer edits.

Approved with B3 ([parity.md](parity.md), "merging instead of refusing"). It uses the merge of B1's copies ([history-everywhere.md](history-everywhere.md)): `DocSession.planHistory()` in mode `merge`.

## Decisions

- The files are compared with the version they were made from, and what they change there is merged into the live version: an item that only one side changed takes that change; one that both changed in different properties keeps both; anything else is a conflict.
- A conflict is never settled silently. An import with conflicts is refused (409, listing them) until the caller says which to take (`take`, KIIDs and paths; the rest stay as they are here). A push with conflicts is refused as today, naming the items, and the person merges with `git pull`. A mirror with conflicts goes to the dated branch as today.
- The project file (`.kicad_pro`) merges by its JSON: each setting on its own, a list as a whole.
- Library, model, and settings files merge as whole files: both sides changing one is a conflict. For that the base names the project's import number too (`base.imports`).
- `force` stays: the files replace what is here.
- In git, a merge is a real merge commit: SharedCopper's edits since the push's base are commits on that base, and the merge commit has both sides as parents. `master` moves on from the pushed commit, so the next `git pull` is a fast-forward.
- Update Files… asks which version the files were made from only when there's something newer than it could be: the default is the last version this browser downloaded, else the live one.

## Steps

- [x] 1. The import: `base` older than live merges (`merge.ts`, `projects.ts importNow`), `take`, the answer's conflicts; project file by JSON; tests in `merge-files-test.ts` (24 checks; part of the gate step `merge-copy`).
- [x] 2. Git: a push made before live edits, and a diverged mirror whose commits change the project (`git.ts`, `git-source.ts`); `git-overlay-test.ts` 80/80 locally; still to run on the build host: the rest of `git-test.ts`, `git-overlay-test.ts`, `mirror-test.ts`.
- [x] 3. Update Files…: "Based on", what newer edits are kept, and a choice per conflict; browser test C7 in `merge-copy.mjs`. What a browser downloaded is kept in a cookie the server sets with the download (exact, unlike a time the page could note); `GET /api/projects/<id>/bases` lists the choices.
- [x] 4. Guide (projects.md, git.md), `docs/deploy.md` (the API), copy review.
- [x] 5. Gate: `merge-copy` and `project` passed, and merged 2026-12-31 (landing 2). The git, mirror, and import tests passed on this machine after their last fixes; they run on the build host again with landing 3.

## Findings

- A mirror whose commits start from a commit that SharedCopper never had as its own (a merge made on the host, say) still goes to the dated branch: there's no version to compare with.
- The plan is always checked against a named version, the live one included: an edit made between the check and "Update Files" merges instead of being undone.

- KiCad fills in the project file's `schematic.top_level_sheets` from the name a board is loaded under, so two handles of one board under different names differ in their project settings. Every handle the import compares has the board's own name now.
- A sheet taken out by one side while the other changed what is in it counted as no conflict (the sheet's own properties were the same), so the merge dropped those edits. Fixed in `planHistory()`: a sheet's files count as part of it.
