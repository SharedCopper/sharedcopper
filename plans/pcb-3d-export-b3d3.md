# B3d-3: the board's 3D model (STEP, STL, then GLB) on a ref of its own, viewable on GitHub

Parent: [pcb-iso-renders.md](pcb-iso-renders.md) (B3d-2), [repo-model.md](repo-model.md) ("Renders and README",
LFS for large CAD files), [parity.md](parity.md) M13 (3D viewer, OCCT as a lazily loaded module) and M11g (3D
exports left out: they need OCCT). Asked 2026-12-06 by the user ("is there an open and possibly embeddable 3d
model we should export as well?", then "yes" to this plan). Not started.

## Goal

- Each board state gets its 3D model, as KiCad exports it with the footprints' models: **STEP** (mechanical CAD:
  enclosures), **STL** (GitHub's file viewer shows it in 3D), later **GLB** (glTF: SharedCopper's own page, M13's
  viewer, `<model-viewer>` on a project's website).
- In git without growing anyone's clone: one snapshot commit on a ref of SharedCopper's own, replaced on each
  board change, pushed to mirrors with the rest.
- The README section links to them ("View in 3D" to GitHub's STL viewer, "Download STEP").
- Deterministic (same board → same bytes → same snapshot commit), no churn, CI off, no deploy without asking.

## Decisions (user, 2026-12-06)

- Formats: STL and STEP first; GLB with the project page's viewer (M13).
- Where: a ref outside `refs/heads` and `refs/tags` (default clones and fetches don't take it), pointing at a
  one-commit snapshot, replaced each update; not an orphan branch (every clone would carry it), not git notes
  (their ref keeps a history; GitHub doesn't show notes), not tags (`git clone` fetches every tag).
- Engine: runs in both the browser and the server (user: "can we make the exporter run in browser or
  backend?"). Proposed answer (Claude, not yet confirmed): one wasm build, the core with OCCT linked
  ("kicad-web-core-mcad"). The server's job worker runs it, and browsers load it lazily on "Export 3D", as they
  already do the board converter. Both get the same bytes, and the browser core stays without OCCT.
- Model contents: an option to include copper, silkscreen, and solder mask (user: "add option to include the
  prettier. I think it's valuable"). Its default is open question 2.
- Temporary private test repositories on the user's GitHub are allowed (user: "you may create temp private test
  repos").

## Proposed design (Claude, 2026-12-06; not yet the user's)

- **The ref:** `refs/sharedcopper/model` in the project's repository → a commit with no parent: `pcb.step`,
  `pcb.stl` (and later `pcb.glb`), plus `index.json` (the state, the inputs hash, the models summary, sizes).
  Fixed author/committer/dates like SharedCopper's other commits, so the same board makes the same commit.
  Old snapshots become unreachable; git's gc drops them. One copy at a time, no LFS. For files over GitHub's
  100 MB limit, see open question 3.
- **Serving it:** the bridge hides `refs/sharedcopper` today (`transfer.hideRefs`, git.ts): add
  `!refs/sharedcopper/model` after it so it's advertised (git: a later `!` entry un-hides). Default fetches still
  skip it; `git fetch origin refs/sharedcopper/model` gets it. Pushes to it are refused (the bridge accepts only
  master).
- **Mirrors:** `syncMirror` pushes `+<snapshot sha>:refs/sharedcopper/model` with master and the tags; the `+`
  (forced) only on this ref, which is SharedCopper's and read-only to users. Master is never forced.
- **When:** with the renders (generatedOps), when the board's 3D inputs change: the same hash as B3d-2's 3D views
  (`BoardRenderer.prepare().inputs`, with the export options in place of the views), so a schematic-only change
  keeps the snapshot.
- **README:** links in SharedCopper's section, relative so they work on the mirror: on GitHub and GitLab,
  `../<snapshot sha>/pcb.stl` from `blob/master/README.md` lands on `blob/<sha>/pcb.stl` (GitHub draws STL in
  3D). Forgejo's URLs (`src/branch/master` vs `src/commit/<sha>`) differ: verify, else link SharedCopper's page.
  SharedCopper's own page links its own download URLs.
- **The engine:** KiCad's own exporter (`pcbnew/exporters/step/exporter_step.cpp`, `kicad-cli pcb export 3d`
  / `step` / `stl` / `glb`, `JOB_EXPORT_PCB_3D`) needs both the board (pcbnew) and OCCT. The core has the board,
  not OCCT (browsers load it); the models module has OCCT, not the board. See open question 1.
- Models: the exporter reads STEP models itself (with `--subst-models` a VRML's STEP sibling); the files come
  from B3d-2's fetch (`Packages3D`, the project's tree).

## Plan / steps

1. [x] Check GitHub takes a push to `refs/sharedcopper/model` and shows `blob/<sha>/pcb.stl` from it, and the
       README's relative link, on a scratch repository. Done 2026-12-06 on
       [tmp-sharedcopper-model-ref](https://github.com/cinderblock/tmp-sharedcopper-model-ref) (private, Actions
       off). It stays until B3d-3 lands, then gets deleted. Findings below. Not yet tested: replacing the ref
       with a forced push, which needs the user's approval for that push.
2. [ ] The engine (open question 1), with `pcb export 3d` through PCB_EXPORT_JOBS as M11g did the others.
3. [ ] ESP-XB2: sizes of STEP and STL (and GLB), time, determinism (STEP's header has a timestamp and the file
       name: make them fixed; check OCCT's output order). Record in Findings.
4. [ ] Server: the snapshot commit and ref (git.ts), its inputs hash and reuse, the mirror refspec, README links.
5. [ ] Tests: overlay (fake source: ref made, replaced, kept on schematic-only, advertised, push to it refused,
       mirror gets it forced and master not), git-test (real STEP/STL, same SHAs after restart and from scratch),
       mirror-test, pcb-render-test-like check of the export (bytes the same twice and in a new core).
6. [ ] Docs: repo-model.md, deploy.md (time and disk), parity.md M11g/M13, upstream list if KiCad patches.
7. [ ] Copy review (Gemini 4 Neon) of the README lines; sentinel suites; commit; ask before merging.

## Findings / gotchas

- `transfer.hideRefs refs/sharedcopper` (git.ts) hides the staging and mirror refs: the model ref must be
  un-hidden explicitly.
- KiCad 10's `JOB_EXPORT_PCB_3D::FORMAT`: STEP, STEPZ, BREP, XAO, GLB, PLY, STL, U3D, PDF; options include
  `--subst-models`, `--no-dnp`, `--include-tracks/pads/zones/silkscreen/soldermask`, `--fuse-shapes`.
- Step 1 on GitHub (2026-12-06), with binary STLs of 2 KB, 5, 25, 60 and 95 MB:
  - GitHub accepted the push to `refs/sharedcopper/model` (`* [new reference]`) and lists the ref in
    `ls-remote`.
  - A fresh `git clone` gets only master: 2.47 KiB pack, no model ref.
  - The README's `../<sha>/pcb.stl` resolves to `blob/<sha>/pcb.stl`.
  - The blob page shows "This commit does not belong to any branch on this repository…" and still draws the
    STL in 3D (Solid, Wireframe). All five sizes drew, 95 MB included.
  - The push only warns for files over 50 MB (`File grid-60mb.stl is 57.13 MB; this is larger than GitHub's
    recommended maximum file size of 50.00 MB`). GitHub refuses files over 100 MB.
  - An STL stored with Git LFS on the ref also draws ("Stored with Git LFS").
- Git LFS on GitHub is a poor fit for a ref that's replaced on every board change. Free plans include 10 GiB of
  storage and 10 GiB of bandwidth a month, with metered overage after that
  ([billing](https://docs.github.com/en/billing/concepts/product-billing/git-lfs)). Objects from replaced
  snapshots stay stored: github.com frees them only through support or by deleting the repository
  ([removing files](https://docs.github.com/en/repositories/working-with-files/managing-large-files/removing-files-from-git-large-file-storage)).
  Every mirror host would also need an LFS upload.
- STL has no colour, so GitHub's viewer draws one grey. Silkscreen and mask add little there; copper shows as
  relief. The colours belong to GLB.

## Open questions

1. Confirm the engine: one core+OCCT wasm build, run by the server and lazily by browsers (Decisions above).
   The alternative, a second copy of the board code inside the models module, duplicates the core. Recommend
   the core+OCCT build.
2. The default for the copper, silkscreen, and mask option. Recommend on for GLB and STL (they're for viewing)
   and off for STEP (enclosure work wants the plain bodies and the smaller file), each settable per project.
3. Large files, after step 1:
   - Recommend plain git on the ref for anything under GitHub's 100 MB limit (95 MB drew fine), and no LFS.
   - Shrink first: STEPZ (gzipped STEP) for STEP, meshopt compression for GLB.
   - A file still over 100 MB isn't pushed to mirrors. SharedCopper keeps it in its own copy of the ref,
     which is the server's disk storage already, and the README links SharedCopper's page for it.
   - Object storage (S3/R2) isn't needed unless the server's disk becomes the limit; that would be an infra
     change, asked separately.

## Things not to do

- Don't put the model on master, a branch or a tag; don't keep old snapshots reachable.
- Don't force any ref but `refs/sharedcopper/model`.
- Don't link OCCT into the browsers' core; browsers load the core+OCCT build only on export.
- Don't use Git LFS for the snapshots on mirrors.
- Don't enable Actions or deploy.
