# Jobsets: KiCad's `.kicad_jobset`, run on the server

Status (2026-12-31): **built; the gate is left.** From [parity.md](parity.md), M11 g: "KiCad jobsets (`.kicad_jobset`) run as server jobs", which g left for later.

## Goal

A jobset is a list of a project's outputs with their options (Gerbers, a BOM, a PDF of the schematic, DRC, a STEP file), and of the destinations that get them. A project that comes from desktop KiCad with one runs it here with one click, and gets the same files. A project without one gets one from the export dialogs, and desktop KiCad can run it.

## Decisions

- **The file is the project's own.** It is read and written as KiCad has it (`jobs`, `outputs`, `meta`), and kept with the project's files, so it goes to git and into the download like the others. What isn't known here (a job of a newer KiCad) stays in the file.
- **KiCad's own job objects run.** The core makes a job from its registry (`JOB_REGISTRY`), gives it the settings (`JOB::FromJson()`), and runs it as the exports run already (`pcb_exports.cpp`, `sch_exports.cpp`). No option is translated.
- **One request per job, sent by the page.** `POST /api/projects/<id>/job` runs one job on the design as it was at one version. So the page shows which job is running, what each said, and can stop between two. All the jobs of a run get the same versions.
- **A job runs once for all destinations** that want it.
- **A destination is a download.** On a desktop it is a folder or a zip next to the project. Here each destination is a zip with the same paths in it. Nothing is written into the project.
- **As KiCad does:** the other jobs still run after one fails. A destination with a failed job has no files; DRC or ERC with violations ("fail on error") counts as failed, but its files are given.
- **What can't run here says so and is skipped:** *Execute Command* starts a program on the computer. The other files are still made.
- **No second set of forms.** The export dialogs have the options already, so a job is added from there: **Add to Jobset**. The core says what settings the options mean (`JOB::ToJson()`).

## Steps

- [x] a. Core: `PcbJobsetJob()`, `SchJobsetJob()`, and the settings of an export; a core test on the demos against the exports themselves
- [x] b. Server: `job` (every type; 3D models and libraries where a job needs them; Copy Files, and Archive Project)
- [x] c. The page: Jobsets on the `⋯` menu: run, stop, what each job said, downloads
- [x] d. The page: add from the export dialogs, rename, order, remove, destinations
- [x] Guide, unit tests, a browser test (`jobsets`), gate steps, Gemini review
- [x] The gate, merge: passed and merged 2026-12-31

## Findings

- 2026-12-31: the browser test passes on its own machine (`app/test/jobsets.mjs`: R1–R5, A1, A2, E1, E2, V1, P1, and D1's rendering). **D1's STEP file needs the core with OpenCASCADE, so only the gate can say.** What the test found: a jobset counted as one of KiCad's settings files, so saving one loaded everybody's page anew; now open pages take it as they take a simulator workbook, and an open Jobsets dialog shows the new version.
- A setting that a jobset leaves out has the job's default in KiCad, which isn't always `kicad-cli`'s: Gerbers have a drawing sheet and a precision of 5 then. Files that KiCad writes have every setting.

- KiCad's registry has 28 types, 3 of them with no part of KiCad's behind them ("special"): Execute Command, Copy Files, and Archive Project.
- 2026-12-31: `jobsets-smoke` passes on pic_programmer, complex_hierarchy, interf_u, and video (70 checks). The exports whose code moved for it give the same files as the engine before (46 exports on each of the four).
