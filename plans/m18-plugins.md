# M18: plugins

Status (2026-12-30): **built, on the branch.** Cameron said yes on 2026-12-30: **the sandbox may go to `master` once its tests pass on the build host**, and the simulator with it. It goes with the third landing. The browser's side of the sandbox was tried in Chromium, Firefox, and WebKit (findings below).

## Goal

Someone can add a feature to SharedCopper without changing SharedCopper, and it feels like part of the app. A plugin reads the design, changes it as a named collaborator, and shows its commands, panels, and drawings in our own UI. Our optional features ship the same way: the PCB Calculator first, then the simulator (M15). KiCad's own Python plugins that use its IPC API run too, where a browser can run them.

A plugin is code from someone else, running where a person is signed in and has private designs open. So the design starts from what a plugin can't do.

## Already decided (don't re-ask)

- The simulator and the PCB Calculator are first-party plugins on this API (Cameron, 2026-12-06).
- The design's data is read and written through KiCad's IPC API, the plugin's edits are ops by a named collaborator, and the order of the extension points is the list in parity.md (Cameron, 2026-12-06).
- KiCad's old in-process Python plugins (`import pcbnew`) aren't supported. KiCad 11 drops them too ([plugin-ecosystem.md](../docs/research/plugin-ecosystem.md)).

## The box in the browser

Plugin code runs in a **Worker inside a sandboxed frame**, one for each running plugin:

- The frame has `sandbox="allow-scripts"`, so its origin is nobody's: no cookies, no storage, and no way into the page.
- The frame's own headers carry a Content Security Policy of `default-src 'none'`, which the Worker inherits: **no request leaves the box**, to us or to anyone.
- The Worker keeps the plugin off the page's thread. A plugin that never stops computing doesn't slow the editor, and one call ends it.
- One message port joins the box to the app. Everything a plugin can do is a message on that port, and the app checks each one against what the plugin was allowed.

The frame holds only our few lines that start the Worker. **Plugin code never runs in the frame or the page**, so a plugin gives its panels as data and the app draws them with its own controls. That is also what makes plugins look and feel like the rest of the app, work on a phone, and follow the theme.

### Findings (2026-12-29, Chromium 156, Firefox 157, and WebKit 27.2, on a cross-origin isolated page like ours)

- With the right headers the box works in all three: requests to our own server and to another one fail, IndexedDB and `eval` are refused, the page's document can't be reached, and WebAssembly compiles.
- The policy is what blocks requests. Without it, the same Worker reached both servers.
- **The Worker must start from a `data:` URL.** WebKit refuses a `blob:` one there ("blocked by Cross-Origin-Embedder-Policy").
- **The frame needs `Cross-Origin-Resource-Policy: cross-origin`.** With `same-origin`, Firefox doesn't load it.
- In Chromium, a Worker in an endless loop didn't slow the page (its longest pause was 10 ms), and ending it worked.
- **Chromium has no `SharedArrayBuffer` in the box; Firefox and WebKit have it**, as the frame is in an isolated page. So a plugin there can keep exact time. In theory that helps an attack on the processor itself (Spectre), which browsers defend against by process: Chromium gives a sandboxed frame its own, the other two may not. No page can change that; it's the same for any frame from elsewhere.
- WebKit lets the box open a cache (`caches`). It is empty in each box, and none of the page's is there.
- Plugins can't count on `SharedArrayBuffer`. A WebAssembly plugin has one thread, and Python's blocking calls need the browsers' stack switching (JSPI: Chrome 137, Firefox 153, and Safari 27).

## What a plugin may do

A plugin says in its manifest what it needs. The person sees that list in plain words before it is turned on, and again when an update asks for more.

| Permission | What it gives | Shown as |
| --- | --- | --- |
| `design:read` | The open project's sheets, boards, and libraries | Read this project |
| `design:write` | Edits, as ops (below) | Change this project |
| `net:<host>` | Requests to that one host, made by the app without cookies | Send data to `<host>` |
| `files` | A file picker, and downloads | Open and save files you choose |
| `clipboard` | Copy, on a click | Copy to your clipboard |

- Without a permission there is still something useful: commands, panels, and a plugin's own settings need none. The calculator asks for nothing.
- `net` and `design:read` together mean the design can leave. The dialog says so in one sentence, naming the host.
- **A plugin never has more access than the person running it.** On a view-only project, `design:write` does nothing.
- The app never gives a plugin the person's name, email, or account, or the names of other projects.

## Edits

- A plugin's edits go through the person's own session, labelled with both: "Teardrop Helper · Ana". People see it in the history that way.
- One run is one undo step. KiCad's `BeginCommit` opens it, `EndCommit` lands it, and a plugin that ends halfway leaves nothing behind.
- While a commit is open, others' edits still come in. When it lands, it goes through the same conflict rules as a person's edit made at that moment: an item somebody deleted stays deleted, and the plugin is told which edits didn't land.
- The project's **review setting for agents covers plugins too**: where agents' edits wait for a person, a plugin's edits wait in the same panel.

## Limits

| What | Limit | When it is reached |
| --- | --- | --- |
| Starting | 10 s | The plugin is stopped, and its name says it didn't start |
| Working without an answer | None while its panel or progress is visible, else 60 s | A visible one says that it's busy, with a Stop button, once its code has answered nothing for 2 s (the app sends it a `ping` with whatever it's given to do) |
| Requests to the app | 4 at once, 200 waiting | More are refused, and the plugin can try again |
| One message | 32 MB | Refused |
| Messages | 5,000 a second | The plugin is stopped: the page has to read each one |
| Items changed in one run | 5,000 | The app asks the person, with the count |
| Drawing over the canvas | 100,000 points | The oldest layer is dropped |
| Kept data | 1 MB for each person, 5 MB for each project | Saving is refused |
| A package | 20 MB, 60 MB unpacked | It can't be installed |

**What can't be limited: memory.** No browser lets a page cap a Worker's memory. A plugin that takes too much can end the tab. Nothing is lost then, since every edit is on the server as it is made. If a tab ended while a plugin was running, the next visit starts without plugins and says which one was running.

The numbers are first guesses, all in one table in the code. A first-party plugin has the same box and the same limits: the simulator is the test of whether they are right.

## Where the API comes from

- **The design:** KiCad's protobuf messages. The core already has the item types (the ops are made of them), so what is missing is the commands: get, create, update, delete, commit, selection, nets, and hit tests. KiCad's own handlers have versions that work without a window (`headless_pcb_context.cpp`, `headless_sch_context.cpp`), so the plan is to compile those, not to write our own.
- **The UI:** our own messages, versioned on their own (`sharedcopper.plugin.v1`), since KiCad has none for this: commands in menus and the command palette, panels (text, fields, tables, plots, and buttons), progress, notices, and layers over the canvas.
- **A small TypeScript package** wraps both. `kicad-python` runs on the same port, with a replacement for the one module that opens a socket.
- **The seam** is the port. A plugin on a server later speaks the same messages over a WebSocket, so nothing above the port changes.

## Panels and the calculator (step b): what was decided

- **Where a plugin's actions are:** in a group of their own in the document's **More actions** menu, on the board and the schematic. There is no command palette in the app, and a new one would need a yes, so the "command palette" above waits for that. The library pages have no such menu.
- **The plugin sends its whole panel as data each time**, and the app checks it, draws it with its own controls once a frame, and keeps the focus and what is being typed. An input has a number, and a panel says which input it has seen, so an answer that is late doesn't put an older value back in the field.
- **The heading always names the plugin**, so a plugin can't pass for the app. A panel that isn't right is refused, and the one before it stays.
- **Units belong to the app:** the plugin counts in one unit, and the person picks the one that is shown. It is remembered for each panel and field. A bare number that was typed right before stays as it is when the unit changes ("3", then cm, is 3 cm); any other is converted.
- **Keys typed in a panel never reach the editors.** The editors listen on the window before anything else, so each of those listeners leaves `.plugin-panel` alone. The test has something selected on the board and on the schematic, and presses Delete in the panel.
- **A plugin that is stuck:** whatever the app gives it to do comes with a `ping`. No answer for 2 s, and its panels say that it's busy, with **Stop**. One that answers again goes on.
- **`package.read`** gives a plugin the files of its own package. The calculator's formulas are such a file: KiCad's own sources as a small WebAssembly module (`core-harness/calc`, `scripts/wasm/calc.sh`; 304 KB, 103 KB compressed), which loads with the calculator and not before.
- **The calculator has no Calculate buttons.** Every page follows what is typed, and any linked field drives the others. The transmission lines solve for a size with **Find**, and check the size that was found (within 1 %).
- **Different from KiCad on purpose:** galvanic corrosion shows one metal against all others and not a 39 by 39 matrix; the color code works both ways; a regulator's highest and lowest output are relative to the typical one (KiCad divides by the highest); the regulator list is each person's own, and KiCad's file of them isn't read.

## The design API (step c): how it goes

**Finding (2026-12-29): KiCad's own handlers run in our core.** `api_handler_board.cpp`, `api_handler_pcb.cpp`, and `api_handler_sch.cpp` compile unchanged for WebAssembly. Linked against the core, they miss 9 functions that only a KiCad window or an API server's tasks would call (stubs, as for the other sources), and two small ones of `DRC_RULE_LOADER`. They reach the document through a context object, and they get their commit from a virtual function. So a subclass gives them our open board or schematic and the commit that records ops. Nothing is written again.

- **What a plugin sends is KiCad's envelope** (`ApiRequest` and `ApiResponse`, as bytes), so `kicad-python` needs no translation later.
- **A list says which commands pass**, as `read` or `write`; everything else is answered with KiCad's `AS_UNHANDLED`. Not on it: whatever saves, opens, closes, or reverts a document, runs an action or a job, or needs a window. The core checks the list itself, on the type it is about to run, and is told whether this plugin may write.
- **An open commit isn't held on the document.** KiCad changes the items at once and waits for `EndCommit`, but here others' edits arrive meanwhile, and one of them may delete what the commit has in its hands. So what is written between `BeginCommit` and `EndCommit` is kept as ops. Each write is made on the document, answered, and taken back within one call; a read within the commit is made the same way, on top of what is kept. `EndCommit` makes the kept ops again on the document as it is then, as one edit and one undo step.
- What no longer applies when the commit lands (an item that somebody deleted) is left out, and the answer says which.

### In the app (`app/src/plugins/design.ts`), 2026-12-30

- **The page doesn't read the messages.** `design.request` carries bytes both ways. The core says beside the answer what changed, what to select, and whether the request may be for the project's other document (the one on screen is asked first).
- **An edit goes through the person's session**, with the plugin's name (`via`) beside theirs in the history: "Teardrop Helper · Ana". Their undo takes it back.
- **While the person drags something**, or a dialog previews on the board, a plugin's writes wait, for 10 s at most, and then it's told `busy` (KiCad's `AS_BUSY`). Reads go on, except within an open commit.
- **Review:** where agents' edits wait for review, the core holds all that the plugin writes, in or out of a commit, and the plugin sees it done. After 1.5 s without a write, and when the plugin ends, that is one proposal, with the commits' messages as its note. The panel is called "Proposals" now, since it isn't only agents' any more. On a schematic, such a plugin may not write, as an agent may not: there are no proposals for schematics yet. The setting is read again with each action and every half minute, since a plugin with a layer may run for hours; what is held when it is turned off becomes a last proposal.
- **Very many changes:** after 5,000 items the person is asked in the plugin's window whether it may go on, and again after 5,000 more. It's asked before the next request, so one large edit isn't cut in half.
- **Areas that others reserved don't stop a plugin**, as they don't stop an agent: they're about what a person has selected.
- **The TypeScript package** has `@sharedcopper/plugin/design`: `board()` and `schematic()`, items by kind, `create`, `update`, `remove`, `select`, and `edit(message, change)`, which is dropped when `change` throws. `request()` sends any other of KiCad's messages. The messages are generated from KiCad's `.proto` files (`bun run messages`) and aren't in git; `scripts/plugins/messages.sh` refreshes the `.proto` files after a KiCad update.
- **How long it takes** (this machine, the unoptimized core): 5,000 tracks in one request 0.3 s; 200 requests of one track each within a commit 2.3 to 3.7 s, and the commit's end 0.05 s. A plugin should send many items in one request.
- **Size:** the handlers add 2 MB to the unoptimized core module (60 to 62 MB). To measure with the gate's optimized build.

## Layers and findings (step d): what was decided, 2026-12-30

- **A layer is data, as a panel is:** paths, circles, texts, and fields (a value for each cell of a grid, for heat maps), in KiCad's coordinates, in our tones, a color, or a value on the layer's scale. The app checks it (`marks.ts`) and draws it (`paint.ts`), so it stays sharp and in place at any zoom, and a pan costs the plugin nothing.
- **It lies under what the person selects and draws**, and over the board. One set of colors serves every scale; it gets lighter all the way up, so it also reads without telling red from green.
- **Each layer has a card in the canvas's corner** with its name, its plugin, and its scale, to hide or remove it. That way nobody has to wonder where a drawing came from. Hiding is the person's, so the plugin isn't told of it; it is told when its layer is removed.
- **In 3D the layers lie on the board**: one transparent picture for each side, up to 2,048 pixels long. A layer is on both sides unless it names one.
- **A schematic's layer belongs to one sheet**, the one on screen when it was made, unless it names another.
- **A plugin with a layer keeps running** after its window is gone, and ends when its last layer does.
- **`onChange` tells it that the design changed**, 250 ms after the last edit, without its own edits. A simulation can follow the board that way. It says only that something changed; the plugin reads what it needs.
- **What a plugin finds are KiCad's own generic markers** (`DRCE_GENERIC_*`, `ERCE_GENERIC_*`), so excluding, going to, saving in a report, and KiCad's `InjectDrcError` need nothing new. They are in the DRC and ERC panels with "Found by" and the plugin's name, and have none of the severity menu, which is about KiCad's own checks. Findings replace the last ones of the same plugin. They are only on this person's page, as a DRC run in the browser is; an exclusion is the project's and holds for everyone who runs the plugin.
- **`checks` in the manifest** names the actions that run along with DRC or ERC, by their scope, without a window. That is only for plugins that the person turned on.

## The list, installing, and a project's plugins (step e): what was decided, 2026-12-30

- **One view, in two places:** a dialog from the editors' menu ("Plugins…"), and a section of the account's settings. Three groups: what the open project offers, what the person installed, and what comes with the app. The switch of an unchecked plugin opens a question in its row, with what it may do, what follows from that ("So it can send your design to …"), and that nobody has checked it. Cancel has the focus.
- **Installing is per browser:** a zip or a folder, chosen or dropped, kept in IndexedDB for the person who is signed in. It isn't on the server, so there is nothing for others to find and nothing to moderate. A zip is unpacked by our own reader, which stops at the limits whatever the zip says of itself.
- **What was turned on is that content**, by a SHA-256 over all of its files, with those permissions. The person's own update stays on when it asks for nothing more. **A project's plugin that somebody changed is off until the person turns it on again**, even if it asks for nothing more: it is another person's change, and the plugin runs with this person's access.
- **A project's plugins are folders in its repository**, `plugins/<identifier>/`, so they have a history, they come along with a copy or a push, and the project's own access decides who can add them. The server lists them (`server/src/project-plugins.ts`) and gives out their files; the page checks the files against the listed hash before it runs any. One in the project goes before the same one of the person's own.
- **A plugin that ran when the page died is off afterwards**, and the page says so. The page notes what runs in the tab's own storage and takes the note away when it ends as it should, or goes out of sight (a phone may end it there for its own reasons).
- **Files and the clipboard only just after a press**: opening, saving, and copying are refused when the person hasn't pressed or typed anything in the last few seconds, which is the browser's own rule.
- **In the split view the menu has the commands for everything in sight**, not only for the half that was clicked last.

## Python (step f): how it goes, 2026-12-30

- **It runs in the same box, with nothing loosened.** Pyodide 314.0.8 (Python 3.14.2) is part of the script that a Python plugin's Worker starts with (`plugins/python`). Its WebAssembly, its standard library, and the wheels come from our server (`/core/python/`, pinned in `python.lock`, fetched by `scripts/fetch-python.sh`), through the port: the box has no network.
- **`kicad-python` is unchanged.** `start.py` stands in for the two of its modules that aren't Python: `pynng` (a request goes to the port, and WebAssembly's JSPI holds the program until the answer is there) and `zstandard` (Python has its own now). `time.sleep` works the same way.
- **JSPI is what it needs from a browser:** Chrome and Edge 137, Firefox 153, Safari 27. An older one gets a sentence that says so.
- **A program is one action,** as in KiCad: started afresh, in its folder, with its `args`. What it prints is in a window as it comes, then its error, and the files it wrote, each with a Save button.
- **KiCad's `plugin.json` has no word for permissions,** so a Python plugin asks for reading, writing, and files unless it says less under `sharedcopper`.
- **Packages:** `kicad-python`, protobuf, numpy, scipy, shapely, Pillow, and Matplotlib. Anything else in `requirements.txt` is refused when the plugin is installed, by name.
- **Added to the design API for it:** the visible and the active layers, and a project's text variables from the document's own project. KiCad patch 0201: a board named its project's path without the last separator, so KiCad refused its own answer.
- **A plugin that gets stuck later is noticed now.** The app asked "are you there?" only when it sent something. It asks again while a call is open, and a plugin without a window gets one with **Stop**.

Measured in the real app: 2.4 to 4 s to start, 6.2 MB for the first start (numpy adds 3 MB, scipy 14 MB). All 30 reads that `kicad-python` has for a board answer.

Tests: `app/test/plugin-python.mjs` (in the step `plugins`), with programs in `plugins/python/test`, and two unit test files.

### Windows (step i), 2026-12-31

25 of the 35 plugins that were read stop at `import wx`, so there is a stand-in for that module (`plugins/python/src/wx`), written here from wxPython's documentation and from what the plugins use.

- **A window is a panel of ours.** `_view.py` reads what the sizers put beside and under each other, and makes labels, units, groups, and rows of it. The plugin's sizes, fonts, and colors are left out, except where it paints something itself.
- **The program waits as it does on a desktop.** `MainLoop()` and `ShowModal()` hold it with JSPI until the person does something. Threads are programs that take turns (`_box.py`).
- **Painted controls are drawings** in their own size, with presses, drags, and pictures. They are read out with the texts that they paint.
- **A name that is missing is an error that says so**, and never something that quietly does nothing.
- **Other programs** (`_processes.py`): only Python itself, for the plugins that open their window in a second process.
- **What it prints** has no window while it has windows of its own; an error does.
- **KiCad's `InteractiveMoveItems`** passes now: the items follow the pointer, as with `M`, and it is the person's own edit.

### Its settings, 2026-12-31

- **What a program writes for its next start is kept** (`plugins/python/src/_kept.py`), under the key `settings` of what the app keeps for a plugin in the browser: hidden folders of the home folder, files named as settings (`*settings*.json`, `config.ini`, …) there or in the plugin's folder, and `wx.Config`. That is where the catalog's plugins write them.
- **They are put back before each program**, and read when it ends; a program that is stopped loses what it wrote since it began.
- They aren't offered as created files. `~/.cache` and Matplotlib's folder are left out: they can be made again.

### `kicad-cli`, 2026-12-31

- **A plugin starts it as on a computer** (`plugins/python/src/_kicad_cli.py`): `pcb export`, `pcb render`, `pcb drc`, `sch export`, and `sch erc`. The box reads the command line only as far as it must: which command, which options have values, and where the output goes. KiCad's own parser on the server reads the options, so what it says of them is its own.
- **The server runs it** (`app/src/plugins/kicad-cli.ts`): 2D exports and the schematic's as the page's own exports, which works for a board alone, too; 3D exports, renderings, and checks as a job of a jobset, which needs a project.
- **Only the open design**, as it is now. The file on the command line has to be the project's own or a copy that KiCad saved, unchanged, with the project's settings and rules if there are some beside it. An export of another file would come out as one of the open design, and nobody would notice, so it is refused.
- **Not planned:** a board file that the plugin changed itself (PCB to Fritzing recolors one, VelaTrace checks its candidates). The server would have to take any file for a job. Raise it if more plugins need that.
- It takes `design:read`, as the project's files do.

### The project's files (step f2), 2026-12-31

- **They are fetched when the program first looks** into the folder that KiCad's API names (`/work/<n>`), and asked for again after the program changed the design or the person used its window. What comes is the project's download, so it is in KiCad 10's format, and others' edits are in it.
- **Nothing goes back.** What a program writes there is offered for saving. `SaveDocument` is answered as done, because every edit is saved already. `board.save_as` writes a copy on the plugin's own disk. A plugin that writes the board's file itself doesn't change the project: that would overwrite others' edits.
- **`SaveDocumentToString` is in KiCad 10's format, too.** Some plugins read that text themselves, and don't know what the development version changed.

### The catalog's plugins

38 plugins use the IPC API; 35 were read (three are over 5 MB). Tried on two of KiCad's demos, `complex_hierarchy` and `stickhub`, up to the change that they make:

| What came of it | Plugins |
| --- | --- |
| Do their work, and are offered (`RUN_HERE`) | Tracklayer, Auto Silkscreen, Silk Reference Tools, Footprint Text Tools, HoleFinder, Via Stitching, Via Placement & Editing, Via Patterns, ViaFence, kicad-splitplane, Kobee Studio, kisi, Z0 Wavelab, GerberZipper2, PCB to Fritzing Part (its 3D picture takes minutes: it goes through the pixels in Python, and has the board's own colors) |
| Open, but their result is files for the project | Net Class Clearance Matrix, Localize Dependencies |
| Open, but something is missing | kicad2ant (other programs), Z2Labs EMS (a solver, and more user layers), Z0 Field Solver (its equations need more memory than a browser gives it), Board Revision Report (an older version to compare with; not tried) |
| Won't start its change | Layout Clone: it refuses while a schematic is open, because of an error in KiCad 10, and here one always is |
| Need packages that aren't here | impartGUI, KiCad-Parasitics, KiPNG, KiPEX, Board2Pdf, z0-suite, pcb-tools, Ingot |
| Open Qt or web windows | OrthoRoute, VelaTrace, KiPng (another one), Component Position Exporter, Fanout Tool |

## The manifest

It is KiCad's own `plugin.json` (`api/schemas/api.v1.schema.json` there), so KiCad's plugins need no second one. Ours have the runtime `web`, and what they need under a key of our own:

```json
{
  "identifier": "com.example.price",
  "name": "Price",
  "description": "Prices the board",
  "runtime": { "type": "web" },
  "actions": [{ "identifier": "price", "name": "Price Board", "description": "Price the open board", "entrypoint": "price", "scopes": ["pcb"] }],
  "sharedcopper": { "main": "main.js", "permissions": ["design:read", "net:parts.example.com"] }
}
```

`checks` beside them (optional) names the actions that also run with DRC or ERC, and `symbol` those for one selected symbol, which are among its actions and not in the menu.

A `net:` permission names one public host: no wildcard, port, or address. Requests are HTTPS, without cookies or a referrer, and don't follow a redirect, which could lead to another host.

## Getting a plugin

- **First:** ours, listed in the Plugins view, off until turned on (except the calculator, which is on).
- **Then:** a file or a folder that a person installs for themselves. This is for people who write plugins, and the page says that nobody has checked it.
- **Then:** a project can name the plugins it uses, so everyone in it is offered them. Each person still turns them on.
- **From KiCad's catalog:** only what was tried here and works. Its themes and libraries need no code.
- A version is fixed by its content's hash. What an update does is under step e above.

## On a server

Some plugins can't run in a browser: those with native code, those that start other programs, or those with Qt windows. They would need a container on a server, for each run: no network but the port, a read-only system, no other project's files, and limits on processor, memory, and time. **This isn't part of what is asked now.** It costs compute and changes the infrastructure, so it gets its own design and its own yes. Every step below works without it.

## Steps

- [x] a. The box, the port, the permission check, and the limits (`app/src/plugins/`, `app/public/plugin-box.html`), with plugins written to break out in three browsers (`app/test/plugins.mjs`, gate step `plugins`)
- [x] b. Commands, panels, plots, and kept data; the TypeScript package (`plugins/api`); the PCB Calculator on it (`plugins/calculator`). Tests: `app/test/plugin-panel.mjs`, `app/test/calculator-engine.mjs`, and three unit test files. Reviewed with Gemini, nearly all of it taken; the guide's page is `docs/guide/pcb-calculator.md`. Progress comes with the first plugin that needs it (the simulator)
- [x] c. The design API: KiCad's handlers in the core, commits as ops, and the review setting. Tests: `core-harness/test/plugin-smoke.mjs` (gate step `plugin-smoke`) and `app/test/plugin-design.mjs` (in the step `plugins`)
- [x] d. Layers over the canvas and the 3D view; checks that land in the violations panels. Tests: `plugin-smoke`, G10 to G13 of `app/test/plugin-design.mjs`, and `app/test/unit/plugin-marks.test.ts`
- [x] e. Installing from a file, the Plugins view, and a project's plugins. Tests: `app/test/plugin-list.mjs` (in the step `plugins`) and `app/test/unit/plugin-package.test.ts`
- [x] f. Python: Pyodide in the box, `kicad-python` unchanged, tried on real plugins from KiCad's catalog. Reviewed with Gemini, nearly all of it taken
- [x] f2. The open project's files where KiCad's API says they are, for the plugins that read them from the disk. Test: Y16 of `app/test/plugin-python.mjs`. Reviewed with Gemini together with step i, nearly all of it taken
- [x] g. The simulator (M15): [m15-simulator.md](m15-simulator.md)
- [x] h. KiCad's catalog, through this server (`server/src/catalog.ts`):
  - Themes: **Color Themes…** in Settings, a theme for each canvas, and KiCad's own theme files. All 20 of the catalog's load.
  - Libraries: **Add from KiCad's Catalog…** in the library dialogs. All 17 packages are accepted by KiCad's reader. Their 3D models stay in the package, and the 3D view, exports, and renders get them from there.
  - Plugins: the Plugins view offers the ones in `RUN_HERE`, which were tried and work: 13 today.
  - Tests: `server/test/catalog-test.ts` (gate step `catalog`), `themes`, T14 of `library-tables`, and I10 of `plugin-list`. Themes and libraries are reviewed with Gemini, nearly all of it taken; the plugins part's few texts go with the next review
- [x] i. Windows made with wxPython, as our own panels. Tests: Y11 to Y15 of `app/test/plugin-python.mjs`
- [x] The guide (`docs/guide/plugins.md`), a page for people who write plugins (`docs/guide/writing-plugins.md`, with `plugins/example` and `plugins/pack.mjs`), and Gemini reviews of both and of the Plugins view. Test: G14 of `app/test/plugin-design.mjs` packs the example, installs it, and uses it

The calculator needs only a and b, and the simulator a to c, so both come early. **The simulator goes before Python (2026-12-30):** most of the plugins in KiCad's catalog that use its IPC API open wxWidgets or Qt windows ([plugin-ecosystem.md](../docs/research/plugin-ecosystem.md), section 3), which no browser runs, so Python gives people less today than a simulator does.

## Questions for Cameron, and the answers (2026-12-29, 10:06 PM PST)

1. **Is this box right?** Recommendation: yes. Code in a Worker in a sandboxed frame, no network by default, panels as data. **Answer: "Probably"**, then "yes" to merging it once its tests pass on the build host (2026-12-30).
2. **Who may run plugins nobody has checked?** Recommendation: anyone, for themselves only, after a plain warning. A project can suggest a plugin, but never turns it on for somebody. **Answer: "Sure".**
3. **May a plugin send a design to a host the person agreed to?** Recommendation: yes, one named host at a time. Without it, no plugin can price a board or fetch a part. **Answer: "Yes".**
4. **Server runs:** leave them out until something needs them? Recommendation: yes. **Answer: "Ok".**
5. **Windows of KiCad's Python plugins (2026-12-30):** 25 of the 35 tried stop because they need wxPython. May its usual controls (labels, fields, lists, checkboxes, buttons, and messages) be shown as our own panels, by a stand-in for the `wx` module? Recommendation: yes, after the catalog. It's what makes most of KiCad's current plugins usable here. It's a large piece of work, and plugins that paint their own controls would still not run. **Answer: "sure"** (2026-12-30).

## Don't

- Don't run plugin code in the page or the frame, not even ours.
- Don't let a plugin give HTML. If a panel needs something that the controls can't show, add a control.
- Don't add a second way to edit: a plugin's edits are ops, like everyone's.
