# SharedCopper for SolidWorks

A SolidWorks add-in for two-way ECAD-MCAD sync with SharedCopper over IDX 4.5.
See `plans/mcad-sync.md` for the goal and `docs/design/idx-reference.md` for the dialect;
`server/src/mcad/idx.ts` is the other side of every message.

Built on .NET Framework 4.8, COM and [xCAD.NET](https://xcad.net) 0.8.3 (MIT), with a
WebView2 task pane.

## What it does

- **Import** a board from an IDX baseline (a file, or the server over HTTPS): an
  assembly holding the board part and one component per footprint.
  - Board part: the outline sketch extruded to the board's thickness; drilled holes
    as one cut; one body per copper area (zone outlines, filled copper shapes) and
    keepout, each on its own sketch, from its IDX z range (copper drawn 1–2 µm proud so
    it doesn't flicker against the board; the sidecar keeps the exact range). These are
    what SolidWorks can change.
  - Read-only copper (tracks, pads, zone fills) is flat sheets without sketches
    (`Sync/SwBoard.Copper.cs`): pads in their component's part, so a footprint's move is
    one transform; the rest in `<name>-copper.SLDPRT`. **Copper to show** (none, pads
    only, all) is set per board.
  - Footprints: a part per package (its outline extruded to its height, 1 mm when
    SharedCopper doesn't know it; components of one package share it unless their pads
    differ), or the SolidWorks part named like the IDX 3D model when one is found beside
    the baseline (its pads are then in the copper part). Top side up at z = thickness;
    bottom side upside down at z = 0, R(θ)·diag(1, −1, −1) for IDX's R(θ)·diag(1, −1).
- **Send** SolidWorks' changes as an IDX proposal: footprints moved, rotated or
  flipped; the board outline; copper areas and keepouts changed, added or removed.
  One transaction per object; an edit is the object's next sequence with its old
  state as predecessor; a new copper area gets the add-in's own SystemScope
  (`SHAREDCOPPER_SOLIDWORKS`) and Sequence 0.
- **Apply** SharedCopper's proposals, each transaction whole or refused, and answer
  them (header times copied, per IDX §5.3); **take** SharedCopper's answers:
  accepted states become agreed, a refused change is put back in SolidWorks.
- **In place, keeping mates**: a change edits what is there. Sketch entities are
  matched to the new outline and moved (`Sync/SketchEdit.cs`), so the faces and
  edges mates hold keep their names; a component moves by its transform; only
  removed items are deleted. A component that mates hold in place (anything but
  under-defined) is answered "no", with the mates' names, and so are its holes and
  pads.
- **Live** (`Sync/LiveSync.cs`): the board's event stream (`GET <link>/events`,
  `Ecad/EventStream.cs`; reconnects with backoff and pulls once on each connect).
  A board change is pulled and applied in place when SolidWorks is idle (no
  command, open sketch or drag), else held for **Apply**. A rebuild or save of the
  board sends what changed once edits have settled for 2 s: the copper and keepouts
  SolidWorks made as their own proposal (the board takes those at once), the rest
  as another, for review. Answers are taken as they arrive. A link removed on the
  board page (`unlinked`, or 410 when SolidWorks wasn't listening) stops live sync
  and forgets the link code.
- Beside the assembly, `<assembly>.sharedcopper.xml` keeps each object's last
  agreed state and identifier and where it lives (feature id or component name).
  Link codes are kept per Windows user, encrypted with DPAPI, in
  `%APPDATA%\SharedCopper\SolidWorks\links.xml`: never beside the files people share.
- **One seam to the ECAD side**: everything the add-in asks of a board goes through
  `IEcadLink` (`Ecad/IEcadLink.cs`). `SharedCopperLink` is its one backend; nothing
  else in the add-in knows URLs, link codes or HTTP.
- A board imported before 0.3 (a sketch and an extrude per pad) is redrawn the new way
  by the next change the board sends, and says so; it needs no new import. Mates on
  those old pads and tracks break; all others hold.

The board's frame is the part's model frame: X right, Y up, Z out of the board's
top, z = 0 at its bottom face, mm in IDX (metres in SolidWorks). Sketch planes are
found by their transform, not their name (templates differ).

## Task pane

"SharedCopper" in the task pane (a WebView2 page, user data in
`%LOCALAPPDATA%\SharedCopper\SolidWorks\WebView2`):

- **Link and import…**: the link and code from the board page (board menu, *Link
  MCAD tool…*), then a folder for the SolidWorks files.
- **Live** switch (on once linked; per board, on this computer): its state, and
  **Board changed** with **Apply** when a change came in while SolidWorks was busy.
- **Get board changes** (also offers again what SolidWorks refused before, say a
  part since freed from its mates; live pulls leave those out), **Send my changes**
  (with a note for the reviewers), **Check answers**.
- **Copper to show**: None, Pads only, or All, at import or later. Editable copper
  areas and keepouts always show.
- **Make a copper area from the selected sketch** (one closed outline, holes
  allowed; a layer and a net the board has).
- Files, offline: **Import a baseline**, **Write my changes**, **Open a change or
  answer**.
- **Report a problem…** (also under any error, and after SolidWorks crashed during
  the add-in's work): [Problem reports](#problem-reports).

## Supported SolidWorks

The add-in embeds the interop types it uses (from `api\redist` of the local
install), so one build serves several SolidWorks versions. Tested on SolidWorks 2026
only (`Report.TestedYear`). Other versions aren't blocked: the pane says they aren't
tested, and a problem report has what we need to fix what breaks.

## Problem reports

For failures on a SolidWorks we don't have. Nothing leaves the computer until the user
presses **Send report**.

- `src/Diagnostics.cs` records the add-in's steps, each failure (the exception with its
  HRESULT and line, the steps before it, and SolidWorks' own messages and What's Wrong),
  and crashes: a file in `running\` while the add-in works in SolidWorks, which a
  SolidWorks that dies leaves behind for the next start to find.
- `src/Report.cs` adds the versions (add-in, its git revision and interop, SolidWorks,
  Windows, .NET, WebView2, loaded assemblies), number format, templates, and the board's
  counts; takes out folder paths, the Windows user name, and the computer's name; and makes
  the file: `report.json`, `addin.log`, and the board's design (its sync state and last IDX
  message) only if the user switches it on. Link codes are never in it.
- `src/Ui/ReportForm.cs` shows it, then sends it to the board's server (`POST
  <link>/report`, also for a link whose import just failed) or saves it. The server's
  admins read it at `/admin/feedback`, under the tool's name; a copy goes to the SharedCopper
  developers if the user asks for that too.
- The add-in doesn't load at all: `tools\report.ps1` writes a similar zip (registration,
  files, versions, SolidWorks crashes in Windows' event log, and the add-in's log) and sends
  nothing.

## Build

Needs MSBuild 17 (Visual Studio 2022 or its free Build Tools) and Python 3. It
does not need a .NET SDK or the .NET Framework 4.8 targeting pack:
`tools/restore.py` fetches the 4.8 reference assemblies, xCAD.NET and WebView2
from nuget.org into `packages/`.

```powershell
.\build.ps1              # Debug; .\build.ps1 Release
```

Output: `bin\Debug\SharedCopper.SolidWorks.dll`, and the test harness in `bin\harness\`.
Building against another SolidWorks install: `/p:SwApiRedist=<install>\api\redist\`.

## Register

SolidWorks only loads add-ins listed in `HKLM\SOFTWARE\SolidWorks\AddIns`; it has
no per-user list. So registration has two parts:

| Who | What | Command |
| --- | --- | --- |
| Admin, once per machine | List the add-in (title and description only) | `tools\register.ps1 -Machine` (elevated) |
| Each user, no admin | The build copied to `%LOCALAPPDATA%\SharedCopper\SolidWorks\addin`, COM class in `HKCU\Software\Classes`, load-at-startup flag | `tools\register.ps1` |

It installs the Release build (`.\build.ps1 Release` first; `-Configuration Debug` for the Debug one), in Windows
PowerShell 5.1 or PowerShell 7.
`-NoStartup` registers without loading at startup (turn it on in Tools > Add-Ins).
`-InPlace` registers the build where it is instead of copying it; SolidWorks 2026
didn't load the add-in from a deep build folder under a dot folder
(`C:\Users\...\.t3\scratch\...`), so install it somewhere plain.

How SolidWorks loads it (found on 2026 SP4.1; `src/AddIn.cs`):

- It loads the DLL on its own and lists its types to find the `ISwAddin` class,
  before any add-in code runs. Every type must load without the add-in's
  dependencies, so WebView2 and xCAD appear only inside method bodies.
- It keeps its own SolidWorks interop beside `SLDWORKS.exe` (34.4), with no GAC
  entry or publisher policy, so xCAD 0.8.3 (built against 34.1) can't bind to it.
  So `AddIn` implements `ISwAddin` itself rather than deriving from xCAD's
  `SwAddInEx`, and its static constructor resolves SolidWorks interop to the copy
  SolidWorks has and other dependencies from the add-in's folder; xCAD wraps
  SolidWorks after that (`SwApplicationFactory.FromPointer`).
- `GetAddInObject` returns the add-in only after `SetAddinCallbackInfo2`.

Unregister: `tools\register.ps1 -Unregister` (this user), plus `-Machine` from an
elevated shell to remove the machine-wide entry.

## Tests

All in a hidden SolidWorks started through COM: no window, no focus. The harness
refuses to run while SolidWorks is open (COM would attach to that session), keeps
every document hidden for the whole session (`DocumentVisible`: otherwise
`OpenDoc6` brings SolidWorks' main window up), hides SolidWorks' notification
balloons the moment they show, and kills SolidWorks by PID if any other window
appears. It mutes SolidWorks' own audio session (Windows' per-app volume, never the
system's), so error sounds stay quiet, and unmutes it before SolidWorks exits. The
add-in's code runs out of process, as the task pane calls it.

From `mcad/solidworks` (node: the server's own IDX code, `server/node_modules` needs
`fast-xml-parser`):

```powershell
node ..\..\server\test\mcad-idx-test.ts --out <dir>                       # the server's test files
bin\harness\Debug\SwHarness.exe import <dir>\sharedcopper-idx-4.5_baseline_00.idx <work> rt <work>\import.png
#   the baseline as an assembly; it must read back unchanged
bin\harness\Debug\SwHarness.exe edit <work>\rt.SLDASM <work>\proposal.idx  # SolidWorks edits, then their proposal
node test\roundtrip.ts proposal <work>\proposal.idx <work>\server-answer.idx  # the server's readProposal of it
bin\harness\Debug\SwHarness.exe apply <work>\rt.SLDASM <work>\server-answer.idx  # take the server's answer
bin\harness\Debug\SwHarness.exe import <dir>\sharedcopper-idx-4.5_baseline_00.idx <work2> rt
bin\harness\Debug\SwHarness.exe apply <work2>\rt.SLDASM <dir>\sharedcopper-idx-4.5_change_01.idx <work2>\answer.idx
node test\roundtrip.ts answer <work2>\answer.idx <dir>\sharedcopper-idx-4.5_change_01.idx  # the server's readAnswer
node test\link-test.ts <work3>        # the server link over HTTP, against test\mock-server.ts
node test\mates-test.ts <work4>       # board changes in place keep 7 mates (edges, faces, holes, components)
node test\live-test.ts <work5>        # live sync: events, busy and Apply, sends after 2 s, reconnect, unlink
node test\copper-test.ts <work7>      # read-only copper: every pad, track and fill where the board has it, after
#   moves, edits, Copper to show, and on a board from an earlier add-in
node test\report-test.ts <work6> [<dir>\sharedcopper-idx-4.5_baseline_00.idx]  # problem reports, against the
#   server's own report route; without the baseline it needs no SolidWorks
```

The bottom-side check (required): `test\bottom-side\README.md`.

`SwHarness smoke %LOCALAPPDATA%\SharedCopper\SolidWorks\addin\SharedCopper.SolidWorks.dll`
loads the installed add-in (registered as above), calls it and unloads it. Run it
unelevated: COM ignores per-user (HKCU) classes in an elevated process, so there
the add-in isn't found ("not loaded"). From an elevated shell, start it through
`explorer.exe` (a `.vbs` that runs it hidden), which runs it as the desktop user.
SolidWorks saves the unload as "don't load at startup" when it exits, so run
`tools\register.ps1` again after a smoke test (or any test that loads the add-in).
2026-12-10, SolidWorks 2026 SP4.1: loads, answers `Ping`, unloads, and SolidWorks
exits cleanly.

Log: `%LOCALAPPDATA%\SharedCopper\SolidWorks\addin.log` (at 5 MB it becomes `addin.1.log`).

## Speed

`test\bench.ts` writes a board the size of a real one (131 footprints, 703 pads, two
100-pin connectors; `--tracks <n>` adds tracks) and changes to it; `SwHarness bench` times
the installed add-in on them, inside a hidden SolidWorks:

```powershell
node test\bench.ts <dir>
bin\harness\Debug\SwHarness.exe bench <addin>\SharedCopper.SolidWorks.dll <dir> <work>  # unelevated
```

`SwHarness bench-apply <dll> <assembly> <change.idx>` times one change on a board imported
before, twice (the second time with the board already open).

The add-in does the work on SolidWorks' own thread, as from the pane. That matters: the
same calls from another process, or from another thread of SolidWorks, are 20 to 200 times
slower, so times from the other tests say nothing about what a person waits. The add-in
logs each import's and change's times by step. Numbers: `plans/mcad-sync.md` step 8.

`AddIn.Import` and `AddIn.Apply` (late bound, from `GetAddInObject`) are what it calls;
scripts can too.

## Not yet

- 3D models: only a SolidWorks part named like the model is used; STEP import
  shows a dialog in a hidden SolidWorks, so STEP models aren't imported yet.
- Board thickness and stackup changes from SharedCopper are logged, not rebuilt.
