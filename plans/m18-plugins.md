# M18: plugins

Status (2026-12-29): **being built, on the branch only.** Cameron answered the questions at the end: "Probably" on the sandbox, yes on the rest. So step a is built and tested first, and **nothing of M18 goes to `master` until Cameron has seen the sandbox's tests and said yes to it.** The browser's side of the sandbox was tried in Chromium, Firefox, and WebKit (findings below).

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
- There is no `SharedArrayBuffer` in the box. A WebAssembly plugin has one thread, and Python's blocking calls need the browsers' stack switching (JSPI: Chrome 137, Firefox 153, and Safari 27).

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
| Working without an answer | None while its panel or progress is visible, else 60 s | A visible one has a Stop button after 2 s |
| Requests to the app | 4 at once, 200 waiting | More are refused, and the plugin can try again |
| One message | 32 MB | Refused |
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

## Getting a plugin

- **First:** ours, listed on a Plugins page in the settings, off until turned on (except the calculator, which is in the Tools menu).
- **Then:** a file or a folder that a person installs for themselves. This is for people who write plugins, and the page says that nobody has checked it.
- **Then:** a project can name the plugins it uses, so everyone in it is offered them. Each person still turns them on.
- **Later:** KiCad's plugin catalog, showing only what can run here. Its themes and libraries need no code, so they come first.
- A version is fixed by its content's hash. An update that asks for no new permission installs by itself; one that does waits for a yes.

## On a server

Some plugins can't run in a browser: those with native code, those that start other programs, or those with wxWidgets windows. They would need a container on a server, for each run: no network but the port, a read-only system, no other project's files, and limits on processor, memory, and time. **This isn't part of what is asked now.** It costs compute and changes the infrastructure, so it gets its own design and its own yes. Every step below works without it.

## Steps

- [ ] a. The box, the port, the permission check, and the limits, each with a test in three browsers that a plugin written to break out can't
- [ ] b. Commands, panels, plots, progress, and kept data; the TypeScript package; the PCB Calculator on it
- [ ] c. The design API: KiCad's handlers in the core, commits as ops, and the review setting
- [ ] d. Layers over the canvas and the 3D view; checks that land in the violations panels
- [ ] e. Installing from a file, the Plugins page, and a project's plugins
- [ ] f. Python: Pyodide in the box, `kicad-python` unchanged, tried on real plugins from KiCad's catalog
- [ ] g. The simulator (M15)
- [ ] h. KiCad's catalog: themes and libraries first, then plugins that can run here
- [ ] The guide, a page for people who write plugins, and a Gemini review

The calculator needs only a and b, and the simulator a to c, so both come early.

## Questions for Cameron, and the answers (2026-12-29, 10:06 PM PST)

1. **Is this box right?** Recommendation: yes. Code in a Worker in a sandboxed frame, no network by default, panels as data. **Answer: "Probably".** Asked again with the tested sandbox, before anything of it merges.
2. **Who may run plugins nobody has checked?** Recommendation: anyone, for themselves only, after a plain warning. A project can suggest a plugin, but never turns it on for somebody. **Answer: "Sure".**
3. **May a plugin send a design to a host the person agreed to?** Recommendation: yes, one named host at a time. Without it, no plugin can price a board or fetch a part. **Answer: "Yes".**
4. **Server runs:** leave them out until something needs them? Recommendation: yes. **Answer: "Ok".**

## Don't

- Don't run plugin code in the page or the frame, not even ours.
- Don't let a plugin give HTML. If a panel needs something that the controls can't show, add a control.
- Don't add a second way to edit: a plugin's edits are ops, like everyone's.
