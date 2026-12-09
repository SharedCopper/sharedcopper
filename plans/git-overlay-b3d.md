# B3d-1: other files through git, renders, and the README section

> Since B3d-3 (2026-12-08) the renders are on branch `sharedcopper/renders`, not master: see
> [pcb-3d-export-b3d3.md](pcb-3d-export-b3d3.md) and [repo-model.md](repo-model.md) "Renders and README".

Parent: [repo-model.md](repo-model.md) (B3d, "Renders and README"), [parity.md](parity.md) B3d. Issue:
[#3](https://github.com/cinderblock/SharedCopper/issues/3). Asked 2026-12-06 by the main SharedCopper
thread (an agent's brief, not typed by the user). Branch `t3/git-tree-overlay-renders-readme`.

## Goal

- `repo.git` keeps files outside the KiCad project (README, docs, firmware, `.github/`): SharedCopper's
  commits are overlays of their parent instead of `deleteall`, those files never enter `BlobStore` or
  `import_files`, and pushes and mirror syncs that add or change them are taken (other-files-only commits
  move the tip without touching the live seqs; mixed commits import only the project's part, B3a).
- SharedCopper draws the PCB (front, back) and the root sheet into `.sharedcopper/renders/` when the
  board or schematic changes, and keeps its section of `README.md` (renders, board summary, live link)
  between markers. Deterministic, no churn, never force-pushes, starts no CI.

## Decisions already made (don't re-ask)

- Storage: repo-model.md's Option C, one project per repository for now (`isProjectPath` in
  `projects.ts` decides; everything else is opaque). Multi-project, `tree.json`/`refs.json`, the
  `mirrorMergePolicy` setting stay with the rest of B3d.
- README convention: no README → SharedCopper writes one; both markers → only between them is
  SharedCopper's; no markers → never touched; an empty pair opts back in. Link only with `PUBLIC_URL`.
- Render-only commits ("Update renders and README") only at mirror syncs; on `/git` fetches the renders
  ride in SharedCopper's next live-edit commit (a commit of their own would make every pusher pull first).
- A push's ref advertisement makes no live-edit commits, so an other-files push stays a fast-forward
  during live editing; a project-changing push still needs the live state ("pull first").
- Diverged mirror whose new commits touch only other files: merged with `git merge-tree --write-tree`
  (README conflict: the mirror's text wins when SharedCopper's own side changed only its section;
  `.sharedcopper/`: ours). Anything else: B3c's dated branch. Git ≥ 2.38 required.
- `[skip ci]` in every message SharedCopper writes (`git-plan.ts` `SKIP_CI`), so B3c's "SharedCopper's
  pushes start no CI" survives workflows passing through.

## Plan / steps

1. [x] repo-model.md onto this branch (from `9c10c22`), plus the Renders and README section; tier detail
   moved to `plans/private/business.md`.
2. [x] Tree overlay in `FileGitBridge.sync` / `fastImport`; opaque split in `importCommit` and
   `ProjectGitSource.importPushNow`.
3. [x] Renders (`ProjectGitSource.render`: core jobs), `git-readme.ts`, `generatedOps`.
4. [x] Mirror: import first, then live edits + render commit, then push / merge / dated branch.
5. [x] Tests: `server/test/git-overlay-test.ts` (new, fake source), `git-test.ts` and `mirror-test.ts`
   updated; `scripts/git-test.sh overlay`.
6. [x] Docs: `docs/deploy.md` (git, mirrors, `PUBLIC_URL`, storage), `docs/design/collab-protocol.md`.
7. [x] `[skip ci]` on every SharedCopper commit; B3c finding superseded.
8. [x] Copy review (Gemini), applied.
9. [x] Final sentinel run; `7f6b7ba` on master (CI off: nothing built or deployed); issue #3 closed.

## Findings / gotchas

- KiCad's SVG plot puts the date in `<title>SVG Image created as ... date ...</title>`; replaced in
  `stableSvg`, else every redraw churns.
- `pcb export svg` with `mode-single`, `fit-page-to-board`, `exclude-drawing-sheet`; the back view needs
  `mirror` or it reads backwards. Layers: `Edge.Cuts,F.SilkS,F.Mask,F.Cu` (and B.*). Checked by eye on
  ESP-XB2 2026-12-06: front copper red, silk yellow, outline grey; back blue, mirrored; schematic whole.
- Sizes on ESP-XB2: pcb-front 113,741 B, pcb-back 111,222 B, schematic 2,179,664 B (fonts as paths).
- A render-only commit made on fetch broke the "push after pull" flow (the pusher's base was no longer
  the tip): renders moved to the next live-edit commit, render commits to mirror syncs only.
- README copy reviewed by Gemini 4 Neon (2026-12-06): `##` headings under the title, front/back in a
  labelled table (no `width="49%"`), `[Open in SharedCopper](url)`, plainer alt text, "Couldn't render
  <what>: <reason>" (errors stored as `<what>: <reason>`), clearer marker comment.
- GitHub skips push workflows when the **head** commit's message has `[skip ci]`; so a mirror sync whose
  newest commit is the user's own (an other-files push, no live edits since) does run the mirror's CI
  for that commit. Intended: it is their commit.

## Results

- Sentinel (`rbuild`, checkout `~/build/KiCadWeb-708b5134`), before the `[skip ci]` change: overlay 31/31,
  git-test 44/44 (+ kicad-cli 10.0.8 ERC/DRC exit 0 on the clone), mirror-test 35/35.
- Windows, after it and the copy review: overlay 31/31; server and app typecheck clean.
- Sentinel, final (same checkout, `7f6b7ba`'s tree): overlay 31/31, git-test 44/44, mirror-test 35/35;
  kicad-cli 10.0.8 on the clone: ERC exit 0 (247 violations), DRC exit 0 (68 violations, 142 unconnected).

## Open questions

1. A per-mirror switch to let SharedCopper's commits run CI (KiBot and the like)? Recommendation: add it
   with the mirror settings page under accounts, default off (paid CI on private repos).
2. `mirrorMergePolicy` (`auto-disjoint` / `ff-only`) as a setting: today always auto-disjoint for
   other-files-only mirror commits. Recommendation: with Phase 2's repo settings.

## Things not to do

- Don't put opaque files in `BlobStore` or `import_files`.
- Don't make a render-only commit on a `/git/<id>` fetch.
- Don't touch a README.md without both markers.
- Don't drop `[skip ci]` from SharedCopper's messages without a per-mirror opt-in.
