# B3d-3: the board's 3D model (STEP, STL, then GLB) and the renders on a branch of their own, viewable on GitHub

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
- The README section links to them ("3D model: View STL · Download STEP", the STL in GitHub's viewer).
- Deterministic (same board → same bytes → same snapshot commit), no churn, CI off, no deploy without asking.

## Decisions (user, 2026-12-06)

- Formats: STL and STEP first; GLB with the project page's viewer (M13).
- Where: a ref outside `refs/heads` and `refs/tags` (default clones and fetches don't take it), pointing at a
  one-commit snapshot, replaced each update; not an orphan branch (every clone would carry it), not git notes
  (their ref keeps a history; GitHub doesn't show notes), not tags (`git clone` fetches every tag).
- Engine (user 2026-12-07, "1/2, sounds good. go."): one wasm build, the core with OCCT linked
  ("kicad-web-core-mcad"). The server's job worker runs it, and browsers load it lazily on "Export 3D", as they
  already do the board converter. Both get the same bytes, and the browser core stays without OCCT.
- Model contents: an option to include copper, silkscreen, and solder mask (user: "add option to include the
  prettier. I think it's valuable"). Default on for STL and GLB, off for STEP, each settable per project
  (user 2026-12-07).
- Large files (user 2026-12-08, Q3: "yes"): a file over the host's limit goes to SharedCopper's own store (the
  BlobStore seam, blobs.ts: files under the data directory now, R2 on the hosted service), linked from the renders
  branch's README.
- Releases (user 2026-12-08, Q4: "one per release is ok too", and "SharedCopper only"): each release tag keeps its
  own renders and 3D model on SharedCopper (`refs/sharedcopper/releases/<tag>`, hidden, never pushed), served by
  SharedCopper and listed in the renders branch's README. Mirrors and clones don't grow with releases.
- STEP needn't be the same bytes every time (user 2026-12-07: "byte identical is nice... not required"). The
  inputs hash keeps snapshots from churning; a rebuild from scratch may make a different snapshot SHA.
- Temporary private test repositories on the user's GitHub are allowed (user: "you may create temp private test
  repos").
- **Where (replaces the model ref, user 2026-12-08: "do it", to open question 6):** every generated file (the
  renders, the 3D model, `index.json`, and a details `README.md`) on branch `sharedcopper/renders`, one commit with
  no parent, replaced on each change (the gh-pages pattern), pushed forced to mirrors. Hidden on SharedCopper's own
  server (`transfer.hideRefs`), so its clones skip it. Master keeps only README.md's section, fixed text that
  embeds and links the files by the branch's name; B3d-2's `.sharedcopper/renders/` leaves master. Replaced
  snapshots are pruned on the server (`git gc --prune`, at most daily).

## Built design (2026-12-08)

- Drawn only at mirror syncs: SharedCopper's own clones never see the branch, so a fetch draws nothing. A render
  that asks for a retry makes the mirror sync once more 10 minutes later, then daily.
- Pushed only when the mirror's branch ends at SharedCopper's master (pushed, up to date, imported, merged), not
  when diverged or blocked. On a mirror's first sync it goes in a second push after master, so an empty GitHub
  repository takes master as its default branch.
- No reflog for it (`-c core.logAllRefUpdates=false`), so replaced snapshots are unreachable at once.
- Master's section depends only on the title, the server's URL and whether the project has a PCB.
- `refs/sharedcopper/model` is gone (never merged or deployed).

## First design (Claude, 2026-12-06; built 2026-12-07, replaced 2026-12-08 by the renders branch above)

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

## Large files (proposed, Claude 2026-12-07; not yet the user's)

Two uses, two answers: **viewing** (GitHub's STL viewer, SharedCopper's GLB viewer) needs a file that's small
enough. **Download** (STEP for enclosure work) needs the full-fidelity file wherever it fits.

1. **Make them small at the source.** STEP from KiCad's exporter already instances repeated models (one shape
   per model file, placed many times). The copper, silkscreen, and mask option is what makes STEP big, so it's
   off by default. GLB gets instancing plus meshopt quantization, typically several times smaller. STL can't
   instance, so its size is set by the tessellation tolerance.
2. **The viewing STL always fits.** Export it, and if it's over the host's file limit, export again with a
   coarser tessellation until it fits. If that still doesn't fit, leave the copper, silkscreen, and mask out of
   it. GitHub's viewer then always has something to show; the README says when it was coarsened.
3. **Everything that fits goes on the model ref, in plain git.** The limit is per mirror host (GitHub 100 MB per
   file, from the mirror's config); git already zlib-compresses blobs in packs, so a large text STEP costs less
   to transfer and store than its size suggests.
4. **What doesn't fit goes to a large-file store** (a seam, `LargeFileStore { put(sha256, bytes); url(sha256) }`):
   - Real backend now: SharedCopper's own disk, content-addressed (`<data>/large/<sha256>`), served by
     SharedCopper under the project's access rules. The model ref's `index.json` names the file, its sha256,
     and its URL. The README links there.
   - Later backends, each a yes from the user first: S3-compatible object storage (R2 or self-hosted MinIO, if
     the server's disk becomes the limit), and per-mirror publishing: a GitHub release asset allows 2 GiB per
     file, with no limit on a release's total size or bandwidth
     ([About releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)).
     A release needs a tag. One fixed tag on the root commit, never moved, would hold the assets replaced on
     each update. Clones would get that one tag but no extra objects.
5. **No LFS** (Findings: GitHub never frees replaced snapshots' objects; each host needs its own upload).
6. **Old snapshots:** older commits' READMEs link to the snapshot of their time. After a replacement, GitHub
   still serves the old SHA (tested 2026-12-07) until it garbage-collects, with no promised timing. Release
   tags could keep theirs (`refs/sharedcopper/model-tags/<tag>`, kept until the tag is deleted), so a released
   revision's model never breaks. See open question 4.

## Large files and releases (design, 2026-12-08)

- **Store:** GitBridge gets the server's BlobStore. A render file over MAX_FILE_BYTES goes to
  `projects/<id>/renders/<sha256>` instead of the branch. `index.json` lists it under `large` (name: sha256 and
  size). The details README links it at `<PUBLIC_URL>/api/projects/<id>/renders/<name>`, or says it's kept on
  SharedCopper when the server has no public URL.
- **Releases:** after the renders at a mirror sync, each tag without `refs/sharedcopper/releases/<tag>` gets one:
  the current renders commit when it shows the tag's state, else a renders commit drawn for the tag's commit
  (no parent, its own index and README). A render that asks for a retry waits for the next sync. `index.json`
  and the details README list the releases (`releases`); a new one rewrites only those two files.
- **Serving:** `GET /api/projects/<id>/renders/<name>` (the latest) and `/api/projects/<id>/releases/<tag>/<name>`,
  each from the commit's tree or, for a large file, the store.
- **Clean-up:** after the renders branch is replaced, store files that neither it nor a release lists are deleted.
- **Coarser STL (step 11, built 2026-12-09):** a viewing STL over the limit is exported again coarser, then also
  without the copper, silkscreen and mask (section 2 above), before the store. Only a file still over the limit
  goes to the store, where master's "View STL" link finds nothing on the branch.

## Environment

- Branch `t3/pcb-3d-export` (from master `5a7a745`). KiCad patch source: branch `web-3d` in `upstream/kicad`
  (`web-iso` + 0099, 0100, 0101); regenerate with
  `git -C upstream/kicad format-patch -q --zero-commit --no-signature -N --full-index -o "$PWD/patches/kicad" 4cf93977..web-3d`.
- Sentinel checkout: `~/build/KiCadWeb-b5cd05d4` (B3d-2's, rbuild). Build:
  `rbuild -- bash -c 'bash scripts/build-deps-wasm.sh occt && env KEEP_GOING=1 bash scripts/build-kicad-wasm.sh build kicad-web-core-mcad'`.
- Engine test: `rbuild -- bash scripts/pcb-model-test.sh` (ESP-XB2 head board; `MODEL_EXPORTS` to try options).

## Plan / steps

1. [x] Check GitHub takes a push to `refs/sharedcopper/model` and shows `blob/<sha>/pcb.stl` from it, and the
       README's relative link, on a scratch repository. Done 2026-12-06 on
       [tmp-sharedcopper-model-ref](https://github.com/cinderblock/tmp-sharedcopper-model-ref) (private, Actions
       off). It stays until B3d-3 lands, then gets deleted. Findings below. The forced replacement was tested
       2026-12-07 (approved: "you can test").
2. [x] The engine (2026-12-07; sentinel: pcb-model-test M1–M5, and render, git, mirror and pcb-exports suites pass
       on the job worker's new core):
       - KiCad patch 0099: `JobExportStep` into PCB_EXPORT_JOBS, in `pcbnew/exporters/step/pcb_export_jobs_3d.cpp`,
         so the web core's existing `exporters/step` filter leaves it out.
       - Patch 0100: the STEP header's time stamp from `SOURCE_DATE_EPOCH`; the server sets it to 0.
       - deps.sh: OCCT's STL, VRML, glTF, PLY and RWMesh toolkits, and RapidJSON for glTF.
       - core-harness: `core_harness_3d_export` (the exporter's sources against the real OCCT headers) and
         `kicad-web-core-mcad`, which is embind.cpp plus `pcb_exports_3d.cpp`. That file registers kicad-cli's
         step, stpz, stl, glb, brep, xao and ply commands through `KICADWEB::AddPcbExport`.
       - Server: the job worker loads `kicad-web-core-mcad`; there's a `pcbModel` job, and
         `BoardRenderer.prepareModel()`, which shares the model lookup and the inputs hash with the views.
       - Test: `server/test/pcb-model-test.ts`.
3. [x] ESP-XB2: sizes and times recorded (Findings). STL is deterministic; STEP isn't, accepted. GLB comes with
       M13's viewer.
4. [x] Server (2026-12-07): `generatedOps` makes the snapshot with the renders (`modelSnapshot`: hash-object,
       mktree, commit-tree; MODEL_REF moves with master), kept when `PreparedModel.inputs` match (the index's
       `model`), un-hidden by a second `transfer.hideRefs` entry (`configure` fixes older repositories), pushed
       `+<sha>:refs/sharedcopper/model` to mirrors, README links `../<sha>/pcb.stl` and `../../raw/<sha>/pcb.step`.
       Files over 100 MB are left out with a README note (the large-file store waits on open question 3).
       Per-project option settings are not built (defaults: STEP plain, STL with copper, silkscreen and mask).
5. [x] Tests (2026-12-07): overlay 47/47 (Windows and sentinel), git-test 51/51 (from scratch: the tips differ, as
       expected), mirror-test 36/36, KiCad ERC/DRC on the clone, pcb-model-test M1–M5: overlay (fake source: ref made, replaced, kept on schematic-only, advertised, push to it refused,
       mirror gets it forced and master not), git-test (real STEP/STL, the same snapshot after a restart; from scratch, the same STL),
       mirror-test, pcb-render-test-like check of the export (bytes the same twice and in a new core).
6. [x] Docs: repo-model.md, deploy.md (time and disk), parity.md M11g/M13, upstream list if KiCad patches.
7. [x] The renders branch (Decisions, "Where"): git-readme.ts, git.ts, git-source.ts, git-mirror.ts retry,
       overlay, git and mirror tests, docs; links checked on the temp repo. Gemini 4 Neon reviewed the copy
       (2026-12-08). Taken: "rendered" for "drew"; the STEP and STL lines say what each holds; the back plot is
       "viewed from the back"; "2D plot" for the flat views; the master section says the images live on the branch
       and doesn't imply errors; the branch README links back to SharedCopper; "whenever the schematic or PCB
       changes" for "they". Kept: "schematic version N" (every SharedCopper commit and trailer says "version"),
       the error wording (from git-source.ts), and no sheet count on master (its section is fixed text).
8. [x] Merged to master (user approved, 2026-12-08): `cfbbe0d`, then the merge `d621cdd`. Master's board module
       moved the schematic bindings to embind_sch.cpp, so kicad-web-core-mcad now lists it too (without it the
       worker's schLoad was missing). git-test, mirror-test and overlay pass on sentinel after the merge.
9. [x] The temp repo `cinderblock/tmp-sharedcopper-model-ref` deleted (by the user, 2026-12-08).
10. [x] Large files and releases (Decisions; "Large files and releases" below): overlay 53/53 (10g store, 10h
    releases), git-test 43/43 and mirror-test 45/45 (the routes) on sentinel.
11. [x] A coarser viewing STL (user, 2026-12-09: "we can patch kicad"): KiCad patch 0103 (`--mesh-deflection`,
    `--mesh-angle`; 0102 is now on `web-3d` too). The worker's `ModelFit` exports again with each smaller option
    set until one fits (git-source.ts SMALLER: 0.5 mm and 60°, then also without the copper, silkscreen and
    mask); `index.json` `coarser`, and the README line says so (Gemini 4 Neon: "Coarser" first, the size and
    limit in one parenthesis). Overlay 56/56 (10g2); on sentinel pcb-model-test M1–M6, git-test 56/56,
    mirror-test 45/45.

## Findings / gotchas

- STL size by mesh tolerance, ESP-XB2 head board with copper, silkscreen and mask (2026-12-09, patch 0103):
  0.14 mm/30° (KiCad's) 2.78 MB; 0.5 mm/60° 1.79 MB; 1 mm/45° 1.73 MB; 2 mm/90° 1.66 MB. Without the copper,
  silkscreen and mask 0.79 MB, and 0.65 MB at 2 mm/90°. The flat copper and silkscreen dominate, so past the first
  step a coarser mesh barely helps; leaving them out does. kicad-cli refuses `--mesh-deflection 0`.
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
- Replacing the ref (2026-12-07): `+ a9817ac...1335647 … -> refs/sharedcopper/model (forced update)`, accepted.
  Right after it, the old snapshot's commit and `pcb.stl` (2484 bytes) were still served by SHA.
- Today's web core leaves `exporters/step` and `exporters/u3d` out of pcbnew (pcbnew/CMakeLists.txt, the
  KICAD_WEB_CORE filter), and its OCCT is a version-header stub (web/cmake/FindOCC.cmake). The exporter's OCCT
  packages: XCAFDoc, TDF, STEPCAFControl, IGESCAFControl, VrmlAPI, StlAPI, RWGltf, RWPly, BRepMesh, and more.
  deps.sh builds only the STEP, IGES, XCAF, Mesh, BO, Prim and TObj toolkits on top of the defaults.
- OCCT leaves TKDEGLTF out without RapidJSON (`-- Info: TKDEGLTF and TKXSDRAWGLTF toolkits excluded due to RapidJSON
  usage is disabled`), and KiCad's exporter links `RWGltf_CafWriter` from it, so the core with OCCT needs it even
  before GLB is used: `Could not find KICADWEB_OCCT_TKDEGLTF`. RapidJSON (header-only) is in deps.sh now, pinned to
  master `297637bc` (its last release, 1.1.0 from 2016, doesn't build with current compilers).
- Link (2026-12-07): `libTKernel.a(OSD_MemInfo.cxx.o): undefined symbol: mallinfo` (the cores use mimalloc;
  Emscripten's mallinfo comes with dlmalloc only: `web/stubs/mallinfo_stub.c`, zeros), and
  `libcommon.a(vrml_layer.cpp.o): undefined symbol: gluTessNormal` / `gluErrorString` (KiCad's VRML exporter
  tessellates with GLU: two more entries in `web/stubs/GLU_stub.c`, which abort; the VRML command isn't offered).
- **ESP-XB2 head board, sentinel (2026-12-07), first run in a core** (54 of 65 models found; 11 are not in the
  library or the repository, as in B3d-2):
  - `pcb.step` (bodies and components): 1.73 MB, 0.8 s.
  - `pcb-detail.step` (+ tracks, pads, zones, silkscreen, mask): 6.31 MB, 1.3 s.
  - `pcb-plain.stl`: 5.02 MB, 0.5 s (ASCII; 0.79 MB binary).
  - `pcb.stl` (+ the detail): 17.69 MB, 1.6 s (ASCII; 2.78 MB, 1.1 s binary).
  - KiCad writes ASCII STL (OCCT's `StlAPI_Writer` default), caught by git-test (`solid ` header): patch 0101
    writes binary.
  - Whole job with the library fetch: 4.8 s cold, 3.6 s warm.
- **STL is the same bytes every time** (again in the same core, and in a new core). **STEP isn't**, three ways:
  - The header's time stamp: fixed by patch 0100 (`FILE_NAME('esp-xb2-head.step','1970-01-01T00:00:00',…`).
  - OCCT keeps counters across writes in one process. `STEPConstruct_Assembly::MakeRelationship` has
    `static int id` for the NEXT_ASSEMBLY_USAGE_OCCURRENCE ids (`'2','R5'` then `'143','R5'`), and the shared
    actor's `STEPConstruct_ContextTool::myLevel` numbers the products (`PRODUCT('esp-xb2-head 1'…` then
    `'esp-xb2-head 3'`).
  - In a fresh core, everything up to the colour styles is the same (line 32580 of 44k). The
    MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION's styled items differ in order and content: the
    first item is `STYLED_ITEM('color',(#31518),#10772)` with a surface and a curve style in one run, and
    `#1121` with only a surface style in the other. Not traced yet; it looks like the order KiCad or OCCT adds
    styled shapes, likely from thread timing or addresses.
  - It doesn't cause churn: the snapshot is made only when its inputs hash changes, as with the 3D views.
    It means two servers, or a rebuild from scratch, can make different STEP bytes and a different
    snapshot SHA. Accepted (Decisions).
- README links on GitHub (2026-12-07, temp repo, repo home page): `../<sha>/pcb.stl` becomes
  `/blob/<sha>/pcb.stl`, `../../raw/<sha>/pcb.stl` becomes `/raw/<sha>/pcb.stl` (200, then raw.githubusercontent.com).
  Web URLs don't take the ref's name: `/blob/refs/sharedcopper/model/pcb.stl` is a 404 (the API's `?ref=` takes
  it). So the README links the snapshot by SHA.
- Because the README links the snapshot by SHA and STEP isn't the same bytes in another core, two rebuilds of a
  repository from scratch differ in their tip commit (README.md and the render index); the commits before it, the
  tip's other files, and the STL are the same. git-test checks that. A rebuild never matched the original history
  anyway (renders only on the last commit of a sync).
- GitLab (`/-/blob/master/README.md` → `/-/blob/<sha>/…`, `/-/raw/<sha>/…`) and Forgejo (`src/branch/…`) links are
  not verified.
- STL has no colour, so GitHub's viewer draws one grey. Silkscreen and mask add little there; copper shows as
  relief. The colours belong to GLB.

## Open questions

6. **Answered (user 2026-12-08: "do it"): the renders branch, Decisions "Where".** Repository growth (user 2026-12-07: "i just don't want to end up with a system that makes huge bloat in a repo
   over time"). Measured on ESP-XB2: the model ref adds nothing to clones, but B3d-2's renders on master do: each
   commit that changes the board adds two new 3D-view PNGs (174 KB and 180 KB) to every clone's history forever,
   and each schematic change a new `schematic.svg` (1.9 MB of text; git stores it as a delta). And SharedCopper's own
   `repo.git` keeps replaced model snapshots until `git gc` prunes them, which `gc --auto` rarely does (8.3 MB
   after git-test, 2.9 MB rebuilt). Recommend: (a) every generated file (the renders and the model) on the snapshot
   ref, master keeping only README.md, which embeds the images from it by SHA (tested on GitHub: `<img
   src="../<sha>/pcb-iso-front.png">` loads from `raw/<sha>/`); (b) prune replaced snapshots on the server (a
   `git gc --prune` when snapshots were replaced, at most daily). Cost: an old commit's README loses its images
   once GitHub garbage-collects that snapshot (release tags keep theirs with question 4); renders already on
   master stay (no history rewrite).
   User 2026-12-07 on (a): "can it use a named ref? so that new versions can automatically get shown on latest
   readme?" and, on master changing per edit, "this seems excessive". A custom ref can't be named in GitHub's web
   URLs (404, above), but a branch can (tested 2026-12-07 on the temp repo: `<img src="../sharedcopper/renders/
   pcb-iso-front.png">` loads from `raw/sharedcopper/renders/`, `../sharedcopper/renders/pcb.stl` opens the viewer,
   `../../raw/sharedcopper/renders/pcb.stl` downloads). Revised recommendation: branch `sharedcopper/renders`, one
   commit with no parent replaced on each change (the gh-pages pattern), holding every generated file plus a
   README.md with the details (board facts, missing models, errors); master's section is then fixed text (images
   and links by the branch's name) and changes only when its template does. Cost: every clone carries the current
   snapshot (about 4 MB packed for ESP-XB2), never its history; the branch shows in the host's branch list, and
   GitHub may offer "Compare & pull request" for it.

3. **Answered (user 2026-12-08: "yes")**: the large-file store (Decisions).
4. **Answered (user 2026-12-08: "one per release is ok too"; "SharedCopper only")**: release renders (Decisions).

## Things not to do

- Don't add binary files to master's history on every edit (question 6).
- Don't put generated files on master; don't keep replaced snapshots reachable (no reflog, no mirror copy).
- Don't force any ref but `sharedcopper/renders`.
- Don't link OCCT into the browsers' core; browsers load the core+OCCT build only on export.
- Don't use Git LFS for the snapshots on mirrors.
- Don't enable Actions or deploy.
