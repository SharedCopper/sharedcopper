# KiCad plugin ecosystem: what "compatible with existing KiCad plugins" would take

Research for a browser-based KiCad (core compiled to WebAssembly, new web UI, real-time multi-user editing).
Compiled 2026-11-21. Live data (PCM index, GitHub stars, source trees, Pyodide lockfile) was pulled around 11:30 AM PST on 2026-11-21 (19:30Z).
Every non-obvious claim carries a source link. Where I inspected source code or package archives directly, the link points at the file or archive.

## TL;DR for the decision

1. **"Existing plugins" means two very different things.** About 77% of the plugins in the official Plugin and Content Manager (PCM) still target the legacy SWIG `pcbnew` module, and KiCad itself drops that module in KiCad 11 (expected around February 2027). The other 23% target the IPC API, which is the only interface with a future. **Supporting SWIG plugins in a browser product is not worth it. Target the IPC API.**
2. **The IPC API is a good fit for a web product.** It's protobuf messages (`google.protobuf.Any` in an `ApiRequest`/`ApiResponse` envelope) over nng REQ/REP. The plugins run out of process. kicad-python passes `KICAD_API_SOCKET` straight to `pynng`, and nng compiles its WebSocket transport in by default. So an **unmodified IPC plugin in a server-side container could reach a remote session through `KICAD_API_SOCKET=ws://…`**. I read the source for this but didn't test it end to end.
3. **Running plugins inside the browser is mostly not viable.** About 94% of the popular plugins use wxPython, and wxPython doesn't exist for WebAssembly. Pyodide has no `pynng`, its sockets and threads don't work, and there's no `subprocess`. A SWIG `_pcbnew` module would have to be the whole KiCad core rebuilt as a Pyodide extension, and it would run on a separate copy of the board. **Run plugins server-side in sandboxed containers**, with an IPC bridge to the live session.
4. **The real work is implementing the API server, not the transport.** You'd need the `kiapi.*` handlers (CRUD, `BeginCommit`/`EndCommit`, selection, `RunAction`, board queries, jobs) on top of the web core's document model, mapped onto the multi-user transaction model. Plugins also open wx dialogs, and a headless container would need a way to show that UI remotely (for example Xpra or noVNC).
5. **Many valued "plugin" features are now built in or reachable through `kicad-cli`:** teardrops, multichannel/replicate layout, design blocks, jobsets, the graphical DRC rule editor, and the BOM tool. Supporting file formats (`.kicad_dru`, `.kicad_jobset`, design-block libraries, SPICE/IBIS models, 3D models) and `kicad-cli` jobs gives more value per unit of effort than plugin compatibility.

---

## 1. Legacy SWIG Python bindings (`import pcbnew`, ActionPlugin, FootprintWizard)

### Status by version

| Version | SWIG `pcbnew` | Bundled Python | Notes |
|---|---|---|---|
| **KiCad 9** (released 2025-02-20) | Present, **deprecated** | Yes (Win/macOS) | The 9.0 release post says the IPC API "will eventually replace the current Python wrapper interface" ([KiCad 9.0 release](https://www.kicad.org/blog/2025/02/Version-9.0.0-Released/)). |
| **KiCad 10** (released 2026-03-20; current point release 10.0.7, 2026-10-07) | Present, deprecated | Yes | "Yes, it won't be removed in 10." (Jon Evans, devlist, 2026-01-06, [thread](https://groups.google.com/a/kicad.org/g/devlist/c/3e8OU0FiEHc)). Release dates come from page metadata of [10.0.0](https://www.kicad.org/blog/2026/03/Version-10.0.0-Released/) and [10.0.7](https://www.kicad.org/blog/2026/10/KiCad-10.0.7-Release/). |
| **master / 10.99 nightlies → KiCad 11** (expected ~Feb 2027) | **Removed** | **Removed** | See the quotes below. KiCad 11 timing: "KiCad 11 is expected to be released around February, 2027" (stambaughw, 2026-01-27, [Post-V10 dev news thread](https://forum.kicad.info/t/post-v10-new-features-and-development-news)). |

### Exact official wording

- Dev docs, *PCB Python Bindings* ([dev-docs.kicad.org/en/apis-and-binding/pcbnew](https://dev-docs.kicad.org/en/apis-and-binding/pcbnew/)):
  > "The SWIG-based Python bindings in KiCad are deprecated as of KiCad 9.0 and will be removed in a future version."
  > "The current plan is to remove the SWIG bindings in KiCad 11.0."

  The page also notes that the bindings exist for the PCB editor only. ActionPlugin and footprint wizards have no separate deprecation note. Both live in the `pcbnew` SWIG module, so they go with it.
- Jon Evans (lead API developer), devlist, **2026-03-29**, "Python plugin developers: some requests, and an offer to help" ([Google Groups](https://groups.google.com/a/kicad.org/g/devlist/c/26mkQwTpJac), [mail-archive](https://mid.mail-archive.com/devlist@kicad.org/msg00846.html)):
  > "Support for SWIG was removed last week, and users running nightlies will now see an alert that SWIG plugins are no longer compatible with KiCad."
  > "...it will stop working in KiCad 11 because you have not yet migrated to the IPC API."
- KiCad forum, 10.99 nightly on Windows, **2026-09-14** ([thread](https://forum.kicad.info/t/kicad-10-99-win-missing-python-exe/71638)):
  > eelik: "The internal python has been removed in 10.99 and and so has been the SWIG API."
  > marekr (core dev): "KiCad is no longer bundling python for v11. All plugins must switch to the IPC API."
  > marekr: "The PCM was updated to handle creating VENVs for all IPC plugins using python btw."
  The Windows installer now offers to install an external Python 3.12. The same thread reports that the pcbnew *Scripting Console* is gone in 10.99.
- PyPI page for kicad-python ([pypi.org/project/kicad-python](https://pypi.org/project/kicad-python/)): the SWIG bindings "remain in KiCad 9 and 10 but are removed in KiCad 11."

### Footprint wizards

The KiCad 10 manual still documents the SWIG "Footprint Wizard API" and the "Create a new footprint using the Footprint Wizard" action ([KiCad 10 PCB Editor manual](https://docs.kicad.org/10.0/en/pcbnew/pcbnew.html)). Their replacement is planned on the IPC API. Jon Evans (2026-01-06) said library modification "is planned", with "the first priority" being footprint generation to replace the Footprint Wizard ([thread](https://groups.google.com/a/kicad.org/g/devlist/c/3e8OU0FiEHc)). On master this has started:
- [`api/proto/common/types/wizards.proto`](https://gitlab.com/kicad/code/kicad/-/blob/master/api/proto/common/types/wizards.proto) defines `WizardInfo`, `WizardParameterList`, typed parameters (distance, angle, enum, …) and `WizardGeneratedContent`. This file does not exist on the `10.0` branch (I compared the trees through the GitLab API).
- The plugin manifest schema ([go.kicad.org/api/schemas/v1](https://go.kicad.org/api/schemas/v1)) now lists `"footprint_wizard"` as an action scope, next to `pcb`, `schematic`, `footprint`, `symbol` and `project_manager`.

---

## 2. The IPC API (KiCad 9+)

Primary docs: [IPC API overview](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/), [For add-on developers](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-addon-developers/), [For KiCad developers](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-kicad-developers/), [kicad-python docs](https://docs.kicad.org/kicad-python/), [FOSDEM 2025 talk](https://archive.fosdem.org/2025/schedule/event/fosdem-2025-6802-bringing-a-new-api-to-kicad/).

### Architecture

- **Messages:** Protocol Buffers. Proto sources live in [`api/proto/`](https://gitlab.com/kicad/code/kicad/-/tree/master/api/proto) in the KiCad repo (`common/`, `board/`, `schematic/`). The envelope is [`common/envelope.proto`](https://gitlab.com/kicad/code/kicad/-/blob/master/api/proto/common/envelope.proto):
  - `ApiRequest { ApiRequestHeader header; google.protobuf.Any message; }`. The header carries `kicad_token` (identifies the instance, so a request can be refused if KiCad restarted) and `client_name`.
  - `ApiResponse { header; ApiResponseStatus status; google.protobuf.Any message; }`, with status codes such as `AS_OK`, `AS_BAD_REQUEST`, `AS_NOT_READY`, `AS_TOKEN_MISMATCH`, `AS_BUSY` and `AS_UNIMPLEMENTED`.
  - Dispatch is by the inner message type, to `API_HANDLER_COMMON`, `API_HANDLER_EDITOR`, `API_HANDLER_PCB`, `API_HANDLER_SCH`, and so on ([For KiCad developers](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-kicad-developers/)).
- **Transport:** nng (nanomsg-next-gen) **REQ/REP**. KiCad is the REP server (`nng_rep0_open` in [`libs/kinng/src/kinng.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/libs/kinng/src/kinng.cpp)), listening on an `ipc://` URL ([`common/api/api_server.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/common/api/api_server.cpp)). Because the pattern is request-reply, **KiCad cannot push events to plugins**: "this socket operates in request-reply mode, with KiCad as the server", so there are no asynchronous notifications ([For KiCad developers](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-kicad-developers/)).
- **Per-OS transport** (nng's `ipc://` maps to the native mechanism, per the [nng_ipc(7)](https://github.com/nanomsg/nng/blob/v1.10.0/docs/man/nng_ipc.7.adoc) man page):
  - **Linux/macOS:** UNIX domain socket at `/tmp/kicad/api.sock`. A second instance uses `api-<PID>.sock`. Flatpak uses `~/.var/app/org.kicad.KiCad/cache/tmp/kicad/api.sock` (from kipy's [`kicad.py`](https://gitlab.com/kicad/code/kicad-python/-/blob/main/kipy/kicad.py)).
  - **Windows:** Named Pipe (nng prefixes `\\.\pipe\`). The path is `%TEMP%\kicad\api.sock` (`StandardSocketPath()` in `api_server.cpp`; kipy's default is `ipc://{gettempdir()}\kicad\api.sock`).
  - When KiCad launches a plugin it sets **`KICAD_API_SOCKET`** (the full URL) and **`KICAD_API_TOKEN`** ([add-on docs](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-addon-developers/); also visible in [`api_plugin_manager.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/common/api/api_plugin_manager.cpp)).
- **Transactions:** `BeginCommit`/`EndCommit` group edits into a single undo step. There's also `CreateItems`/`GetItems`/`UpdateItems`/`DeleteItems`, selection calls, `HitTest`, `RunAction` (runs a named KiCad tool action), `InteractiveMoveItems`, `SaveDocumentToString`/`ParseAndCreateItemsFromString`, and more ([`editor_commands.proto` @10.0](https://gitlab.com/kicad/code/kicad/-/blob/10.0/api/proto/common/commands/editor_commands.proto)).

### How plugins are launched

- **Manifest:** `plugin.json` in a subdirectory of `${KICAD_DOCUMENTS_HOME}/<version>/plugins`, validated against [go.kicad.org/api/schemas/v1](https://go.kicad.org/api/schemas/v1). It requires `identifier`, `name`, `description`, `runtime` and `actions`.
  - `runtime.type` is `"python"` or `"exec"`. There's an optional `min_version`, described as "not yet used by KiCad".
  - Each action has `identifier`, `name`, `description` and `entrypoint`, plus optional `args`, `scopes[]`, `show-button`, `icons-light[]` and `icons-dark[]` (PNG).
- **Python plugins** run in an **external interpreter**, not an embedded one. KiCad creates a **per-plugin venv** at `${KICAD_CACHE_HOME}/python-environments/<plugin_identifier>`, runs `python -m venv`, upgrades pip, then runs `pip install -r requirements.txt` from the plugin directory ([`api_plugin_manager.cpp`](https://gitlab.com/kicad/code/kicad/-/blob/master/common/api/api_plugin_manager.cpp), see the `INSTALL_REQUIREMENTS` job). Actions show up in the toolbar only after the environment is ready.
  - **Interpreter choice:** macOS and Windows used KiCad's bundled Python in 9 and 10. Linux uses the first `python` on PATH. The user can override it. KiCad 11 bundles no Python ([forum](https://forum.kicad.info/t/kicad-10-99-win-missing-python-exe/71638)).
  - KiCad 10.0.7 "Automatically recreate[s] Python virtual environments when needed" ([10.0.7 notes](https://www.kicad.org/blog/2026/10/KiCad-10.0.7-Release/)).
  - As of 10.0.1, plugin stdout/stderr is shown in the status bar ([add-on docs](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-addon-developers/)).
- **Exec plugins** run an arbitrary command line, so any language works.
- **PCM metadata:** packages declare `"runtime": "swig" | "ipc"` per version, and the field is "Assumed to be swig if absent" ([PCM schema](https://go.kicad.org/pcm/schemas/v1)).
- **The API server is opt-in:** Preferences > Plugins must enable it ([kicad-python on PyPI](https://pypi.org/project/kicad-python/)).

### Coverage: PCB vs schematic

| | KiCad 9.x | KiCad 10.x (latest 10.0.7) | master (→ 11.0) |
|---|---|---|---|
| Editor scope for plugins | PCB only | PCB only | PCB, schematic, footprint, symbol, project manager, footprint wizard (manifest scopes) |
| Board object CRUD, nets, stackup, layers, zones refill, pad polygons, DRC marker injection | Yes | Yes. 10.0.7 added tables, reference points, teardrop settings, embedded files, variants and more ([10.0.7](https://www.kicad.org/blog/2026/10/KiCad-10.0.7-Release/)) | Yes, plus `Get/SetBoardDesignRules`, `Get/SetCustomDesignRules`, `ImportNetlist`, `ImportSpecctraSession`, plot settings, `PlaceFootprintFromLibrary` ([`board_commands.proto`](https://gitlab.com/kicad/code/kicad/-/blob/master/api/proto/board/board_commands.proto), [`board_rules.proto`](https://gitlab.com/kicad/code/kicad/-/blob/master/api/proto/board/board_rules.proto)) |
| Schematic commands | None | **None.** [`schematic_commands.proto` @10.0](https://gitlab.com/kicad/code/kicad/-/blob/10.0/api/proto/schematic/schematic_commands.proto) contains only a package line. Jon Evans: "we ended up not having enough time to work on this for 10" ([thread](https://groups.google.com/a/kicad.org/g/devlist/c/3e8OU0FiEHc)) | `GetSchematicHierarchy`, `GetSchematicNetlist`, `PlaceSymbolFromLibrary` (Since 11.0), plus the generic editor CRUD. Experimental: "Schematics are now supported by the IPC API … The new APIs will be marked stable with the final release of KiCad 11 next year" (craftyjon, 2026-09-19, [dev news](https://forum.kicad.info/t/post-v10-new-features-and-development-news)) |
| Plot/export (jobs) | No | No ([add-on docs](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-addon-developers/): use `kicad-cli` instead) | Yes: [`board_jobs.proto`](https://gitlab.com/kicad/code/kicad/-/blob/master/api/proto/board/board_jobs.proto) (Gerber, drill, position, IPC-2581, ODB++, STEP and more), [`schematic_jobs.proto`](https://gitlab.com/kicad/code/kicad/-/blob/master/api/proto/schematic/schematic_jobs.proto) (PDF/SVG/netlist/BOM), async tasks ([`tasks.proto`](https://gitlab.com/kicad/code/kicad/-/blob/master/api/proto/common/tasks.proto)) |
| Library tables and library search | No | No | [`library_commands.proto`](https://gitlab.com/kicad/code/kicad/-/blob/master/api/proto/common/commands/library_commands.proto) |
| Headless (no GUI) | No. Needs a running GUI ([CI write-up using Xvfb](https://adamws.github.io/using-the-new-kicad-ipc-api-in-a-ci-environment), 2025-03-22) | No | `kicad-cli api-server` "long-running headless session" (craftyjon, 2026-03-21, [dev news](https://forum.kicad.info/t/post-v10-new-features-and-development-news)). See the `headless_*_context.cpp` files in [`pcbnew/api`](https://gitlab.com/kicad/code/kicad/-/tree/master/pcbnew/api) and [`eeschema/api`](https://gitlab.com/kicad/code/kicad/-/tree/master/eeschema/api) |

The stated priority is "matching the earlier SWIG API, then expanding to the schematic editor". A standalone file-editing library is explicitly **not planned** ([add-on docs](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-addon-developers/)).

### Versioning and stability promises

- [IPC API overview](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/): the API follows protobuf best practices. New versions may add messages and fields but won't change the meaning of existing ones, and deprecated items remain supported for at least one major version after the deprecation is announced.
- [For KiCad developers](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-kicad-developers/): "Never remove fields in a bugfix release". Fields can't be renamed, reordered or reinterpreted, and new fields are annotated `// Since: 9.0.1`.
- Master's schematic/headless additions are explicitly unstable until 11.0 ships. PyPI releases of kicad-python "will continue to be stable-only" (craftyjon, 2026-03-21).

### kicad-python (kipy)

- Repo: [gitlab.com/kicad/code/kicad-python](https://gitlab.com/kicad/code/kicad-python). PyPI: [kicad-python](https://pypi.org/project/kicad-python/). Latest **0.8.0, released 2026-08-30**. Earlier: 0.7.1 (2026-04-17), 0.6.0 (2026-03-15), 0.5.0 (2025-10-13), 0.1.0 (2024-12-21). `main` is `0.9.0.dev0`. MIT license. Works with KiCad ≥ 9.0, and `KiCad.check_version` checks the match.
- **Dependencies, 0.8.0:** `protobuf>=5.29,<6`, `pynng>=0.9.0,<0.10.0`, `jsonschema>=4.23,<5`, and `typing_extensions` for Python < 3.13 (PyPI JSON `requires_dist`). **On `main`** it adds `zstandard>=0.25,<0.26` ([pyproject.toml](https://gitlab.com/kicad/code/kicad-python/-/blob/main/pyproject.toml)). It requires Python ≥ 3.9.
- The transport is a thin wrapper: `pynng.Req0(dial=self._socket_path, …)` ([`kipy/client.py`](https://gitlab.com/kicad/code/kicad-python/-/blob/main/kipy/client.py)). The socket path comes from the `socket_path` argument, then `KICAD_API_SOCKET`, then the OS default. **Any nng URL is accepted unchanged**, which matters for §4.
- `main` has `kipy/server.py`, which can auto-start `kicad-cli` as a headless API server, plus `schematic.py`, `schematic_jobs.py`, `board_jobs.py`, `board_rules.py` and `wizards.py` ([tree](https://gitlab.com/kicad/code/kicad-python/-/tree/main/kipy)).
- **pynng** ([GitHub](https://github.com/codypiersall/pynng), [PyPI](https://pypi.org/project/pynng/)) is a CFFI binding that bundles nng. Wheels exist for Windows, macOS and Linux (x86_64/aarch64, glibc and musl), but **none for wasm/emscripten**. pynng 1.0.0 is in beta (b4, 2026-11-13), while kipy pins `<0.10`.

### Other-language clients

- **Rust:** [kicad-ipc-rs](https://github.com/Milind220/kicad-ipc-rs) (36★, active as of 2026-11-02) and the older [kicad-api-rs](https://docs.rs/crate/kicad-api-rs/0.1.0) (2024). Some third-party write-ups say the IPC server "ships with KiCad v10", but it shipped in 9.0.
- No official or notable TypeScript/JS, C# or Go clients turned up in searches. The protos are plain proto3 with `google.protobuf.Any`, so generating clients with `protoc`/`buf` (including `protobuf-es` for the browser) is routine.
- AI/MCP servers built on the API: [mixelpixx/KiCAD-MCP-Server](https://cdn.jsdelivr.net/gh/mixelpixx/KiCAD-MCP-Server@main/README.md) (and its Rust successor "Konnect"), [Finerestaurant/kicad-mcp-python](https://github.com/Finerestaurant/kicad-mcp-python), [mcp-kicad](https://pypi.org/project/mcp-kicad/), [kicad-mcp (Huaqiu)](https://pypi.org/project/kicad-mcp/), [kicad-buddy](https://pypi.org/project/kicad-buddy/). kicad-buddy edits `.kicad_sch` files directly because KiCad 10 has no schematic commands.

---

## 3. The plugin ecosystem in practice

### PCM repository census

Sources:
- [repository.kicad.org/repository.json](https://repository.kicad.org/repository.json). The packages index was last updated 2026-11-16 3:02 AM PST (11:02Z).
- [packages-v1.json](https://gitlab.com/kicad/addons/repository/-/raw/main/packages-v1.json). Metadata sources are in [gitlab.com/kicad/addons/metadata](https://gitlab.com/kicad/addons/metadata).

| | Count |
|---|---|
| Total packages | 150 |
| Plugins | **115** (5 have no published versions or are delisted, which leaves 110 live) |
| Libraries | 17 |
| Colour themes | 18 |

For the latest version of each of the 110 live plugins, by declared runtime (absent counts as swig, per the PCM schema):

| Runtime | Plugins | Share |
|---|---|---|
| SWIG (`pcbnew`) | 85 | **77%** |
| IPC | 25 | **23%** |

Broken down by minimum KiCad version:

| Min KiCad | SWIG | IPC |
|---|---|---|
| ≤ 8 | 60 | 1 |
| 9 | 13 | 10 |
| 10 | 12 | 14 |

New SWIG plugins are still being published in 2026: 12 of them require KiCad 10. 20 plugins declare a `kicad_version_max` (for example 9.1, 10.0, 10.1, 10.99). 7 have moved from SWIG to IPC within their version history.

The PCM publishes **no download counts**, so I used **GitHub stars** (fetched 2026-11-21) as a popularity proxy. Some important plugins live outside the official PCM: [Bouni/kicad-jlcpcb-tools](https://github.com/Bouni/kicad-jlcpcb-tools) (2,148★) ships through its own PCM repository ([repository.json](https://raw.githubusercontent.com/Bouni/bouni-kicad-repository/main/repository.json)), and [KiBot](https://github.com/INTI-CMNB/KiBot) is a CI tool rather than a plugin.

### Top ~35 plugins: static analysis

Method: I downloaded each plugin's latest PCM archive (the `download_url` in `packages-v1.json`) and the jlcpcb-tools `main` zip, then grepped all `.py` files. Patterns covered `import pcbnew`, `kipy`, `wx`, Qt/Tk, `subprocess`/`Popen`/`os.system`, Java, `kicad-cli`, network libraries, and compiled modules (`.pyd`/`.so`/`.dll`). I also read the `plugin.json` and `requirements.txt` files.

False positives were checked by hand: for example "Java" turned up in vendored fontTools Unicode tables, and some `subprocess` hits only opened a file viewer. The "Files" column is judged from each plugin's purpose: **W** means it writes output files next to the project. Nothing was executed.

Legend: ● yes, ○ no, ◐ partial/optional. "Native" means it ships compiled binaries or declares or imports packages with C/Fortran/Rust extensions.

| # | Plugin | ★ | Runtime (latest) | GUI | Ext. exec | Network | Files | Native | Notes |
|---|---|---|---|---|---|---|---|---|---|
| 1 | [InteractiveHtmlBom](https://github.com/openscopeproject/InteractiveHtmlBom) | 4656 | SWIG | wx | ○ (opens viewer) | ○ | W | ○ | IPC backend in [PR #555](https://github.com/openscopeproject/InteractiveHtmlBom/pull/555), open since 2026-06-12 |
| 2 | [Freerouting](https://github.com/freerouting/freerouting/tree/master/integrations/KiCad) | 2253 | **IPC** (+SWIG fallback) | wx (+tk) | ● **Java**: bundled `freerouting-2.5.0.jar`, runs as a local REST server | ● downloads a JRE from Adoptium; localhost HTTP | W (tmp) | JVM | The IPC path serializes the board to JSON, POSTs it to the Freerouting API and applies results in one commit (`router_ipc.py`) |
| 3 | [KiKit](https://github.com/yaqwsx/KiKit) | 2072 | SWIG | wx | ● (KiKit backend is pip-installed separately) | ○ | W | ● shapely | The PCM package is a stub. IPC migration [issue #814](https://github.com/yaqwsx/KiKit/issues/814) open since 2025-03-31. Heavily used as a CLI in CI |
| 4 | [kicad-jlcpcb-tools](https://github.com/Bouni/kicad-jlcpcb-tools) (own PCM repo) | 2148 | SWIG | wx | ◐ | ● JLC parts DB and LCSC API | W + SQLite | ◐ numpy/PIL | KiCad 11 plan: [issue #884](https://github.com/Bouni/kicad-jlcpcb-tools/issues/884) (2026-10-12) |
| 5 | [Round Tracks](https://github.com/mitxela/kicad-round-tracks) | 893 | SWIG | wx | ○ | ○ | ○ | ○ | Last push 2024-12 |
| 6 | [RF-Tools](https://github.com/easyw/RF-tools-KiCAD) | 844 | SWIG | wx | ○ | ○ | ○ | ● ships prebuilt `pyclipper` `.so`/`.pyd` | Last push 2024-11 |
| 7 | [KiCad Routing Tools](https://github.com/drandyhaas/KiCadRoutingTools) | 804 | SWIG | wx | ● `kicad-cli`, optional Freerouting | ● (3D model fetch) | W | ● ships a Rust `grid_router` `.pyd`/`.so` per platform; numpy/scipy/shapely | |
| 8 | [pcb2blender](https://github.com/30350n/pcb2blender) | 802 | SWIG | wx | ○ | ○ | W | ○ | Max KiCad 9.0 |
| 9 | [Fabrication Toolkit](https://github.com/bennymeg/Fabrication-Toolkit) | 707 | SWIG | wx | ○ | ○ (opens browser) | W | ○ | Gerbers, BOM, CPL |
| 10 | [kbplacer](https://github.com/adamws/kicad-kbplacer) | 547 | SWIG | wx | ○ | ○ | ○ | ○ | |
| 11 | [KiBuzzard](https://github.com/gregdavill/KiBuzzard) | 477 | SWIG | wx | ○ | ○ | ○ | ○ (vendored fontTools) | |
| 12 | [OrthoRoute](https://github.com/bbenchoff/OrthoRoute) | 433 | **IPC** | **PyQt6** | ● | ● requests | ○ | ● numpy, **CuPy (CUDA)** / MLX | GPU autorouter |
| 13 | [kicad-action-scripts](https://github.com/jsreynaud/kicad-action-scripts) (teardrops, via stitching) | 295 | SWIG | wx | ○ | ○ | ○ | ○ | Max 9.0 |
| 14 | [impartGUI](https://github.com/Steffen-W/Import-LIB-KiCad-Plugin) | 276 | **IPC** (+SWIG) | wx | ● `kicad-cli` | ● EasyEDA/vendor downloads | W (libraries) | ● psutil, cairosvg | |
| 15 | [Stretch](https://github.com/JarrettR/Stretch) | 152 | SWIG | ○ | ○ | ○ | W (SVG) | ○ | Inkscape round-trip |
| 16 | [Replicate Layout](https://github.com/MitjaNemec/ReplicateLayout) | 138 | SWIG | wx | ○ | ○ | ○ | ○ | KiCad 10.0–10.1. Overlaps built-in multichannel layout |
| 17 | [Breadboard Builder](https://github.com/kerstensrobin/kicad-breadboard) | 133 | SWIG | wx | ● `kicad-cli` | ● (GitHub API update check) | W | ○ | |
| 18 | [KiPI](https://github.com/drewsum/KiPI) | 114 | **IPC** | wx (+tk) | ● (installs more deps at first run, `kicad-cli`) | ● | W | ● numpy, shapely | Power-integrity tool |
| 19 | [viastitcher](https://github.com/weirdgyn/viastitcher) | 113 | SWIG | wx | ○ | ○ | ○ | ● numpy | |
| 20 | [pcb-action-tools](https://github.com/easyw/kicad-action-tools) | 108 | SWIG | wx | ● | ○ | W | ○ | |
| 21 | [kimotor](https://github.com/cooked/kimotor) | 97 | SWIG | wx | ○ | ○ | ○ | ● numpy | |
| 22 | [PCBWay Plug-in](https://github.com/pcbway/PCBWay-Plug-in-for-Kicad) | 86 | SWIG | wx | ○ | ● uploads to the fab | W | ○ | |
| 23 | [Kobee Studio](https://github.com/mrcpuddington/kobeestudio) | 75 | **IPC** | wx + PyQt5 | ○ | ○ | ? | ● numpy/scipy/matplotlib/PIL | |
| 24 | [KiCad-Parasitics](https://github.com/Steffen-W/KiCad-Parasitics) | 71 | **IPC** (+SWIG) | wx | ○ | ○ | ○ | ● numpy/scipy/matplotlib/trimesh/bfieldtools | requirements.txt also pins wxPython |
| 25 | [KiVar](https://github.com/markh-de/KiVar) | 65 | SWIG | wx | ○ | ○ | ○ | ○ | |
| 26 | [HierarchicalPCB](https://github.com/gauravmm/HierarchicalPcb) | 62 | SWIG | wx | ○ | ○ | ○ | ○ | Repo archived |
| 27 | [gerber-to-order](https://github.com/asukiaaa/gerber_to_order) | 62 | SWIG | wx | ○ | ○ | W | ○ | |
| 28 | [AISLER Push](https://github.com/AislerHQ/PushForKiCad) | 60 | SWIG | wx | ○ | ● uploads to the fab | W | ○ | |
| 29 | [Place Footprints](https://github.com/MitjaNemec/PlaceFootprints) | 52 | SWIG | wx | ○ | ○ | ○ | ○ | |
| 30 | [Pinout Generator](https://github.com/CGrassin/kicad-pinout-generator) | 47 | SWIG | wx | ○ | ○ | ○ | ○ | |
| 31 | [kicad-git](https://github.com/adamws/kicad-git) | 44 | SWIG | wx | ● `git` | ◐ via git | ○ | ○ | |
| 32 | [KiNotes](https://github.com/way2pramil/KiNotes) | 43 | SWIG | wx | ◐ (opens files) | ○ | W | ○ | |
| 33 | [SparkFun Panelizer](https://github.com/sparkfun/SparkFun_KiCad_Panelizer) | 36 | SWIG | wx | ○ | ○ | W | ○ | |
| 34 | [PCB Coil Creator](https://github.com/DIaLOGIKa-GmbH/kicad-coil-creator) | 35 | SWIG | wx | ○ | ○ | ○ | ○ | |
| 35 | [Schematic Blocks](https://github.com/Sajitha-Aldeniya/KiCAD-Schematic-Blocks-Plugin) | 31 | SWIG | wx | ● | ○ | W | ○ | Overlaps built-in design blocks |
| 36 | [Board2Pdf](https://gitlab.com/dennevi/Board2Pdf) | 26 (GitLab) | SWIG | wx | ○ | ○ | W | ◐ (vendored pure-Python pypdf; optional imaging) | |

Teardrops, formerly the top-ranked [NilujePerchut/kicad_scripts](https://github.com/NilujePerchut/kicad_scripts) plugin, are now built into KiCad (the [KiCad 10 PCB manual](https://docs.kicad.org/10.0/en/pcbnew/pcbnew.html) has a "Teardrops" section; I believe they landed in 7.0, but I couldn't confirm that from the 7.0 release post). The same goes for replicate layout, which KiCad 10 covers with built-in "Multichannel layout" ("for replicating the layout of repetitive blocks of circuitry", same manual), and for design blocks.

### Summary percentages (36 sampled plugins)

| Property | Count | Share |
|---|---|---|
| SWIG runtime (dies in KiCad 11 unless ported) | 30 | **83%** |
| IPC runtime | 6 | 17% |
| wxPython GUI | 34 | **94%** |
| Any desktop GUI toolkit (wx/Qt/Tk) | 35 | 97% |
| IPC plugins that still use wx or Qt | 6 of 6 | 100% |
| Launches external executables (excluding "open file/URL") | 11 | 31% |
| Java (Freerouting only, plus 1 optional) | 1 | 3% |
| Network access (beyond opening a browser) | 9 | 25% |
| Writes output files to the project tree | ~18 | ~50% |
| Compiled/native dependencies of any kind | 11 | 31% |
| …of which ship their own prebuilt binaries | 2 | 6% |
| …of which need numpy/scipy/shapely/matplotlib only | ~7 | ~19% |

---

## 4. Running plugins in a browser

### Pyodide in-browser

Current release: **Pyodide 314.0.8** (released 2026-11-13; the project now uses CPython-based version numbers), built on **CPython 3.14.2** and Emscripten 5.0.3, with ABI `2026_0`. Its [lockfile](https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide-lock.json) lists 357 packages. Release list: [GitHub releases](https://github.com/pyodide/pyodide/releases).

| Need | In Pyodide? | Source / notes |
|---|---|---|
| `protobuf` | Yes, **7.34.1**. kipy needs `<6`, but `protobuf-5.29.6-py3-none-any.whl` is pure Python and micropip can install it | lockfile; [PyPI protobuf 5.29.6](https://pypi.org/project/protobuf/5.29.6/#files) |
| `pynng` / nng | **No** | Not in the lockfile, no emscripten wheel on [PyPI](https://pypi.org/project/pynng/#files), and sockets don't work anyway (next row) |
| sockets, threading, multiprocessing | "Included but not working"; packages using threads "will not work without a patch" | [Pyodide WASM constraints](https://pyodide.org/en/stable/usage/wasm-constraints.html) |
| `subprocess` (Java, `kicad-cli`, `git`) | No process model in the browser | Same page (stdlib `subprocess` is non-functional) |
| HTTP | Works through browser fetch, subject to CORS. `requests` is included | [WASM constraints](https://pyodide.org/en/stable/usage/wasm-constraints.html) |
| `tkinter` | Removed | Same page |
| wxPython | **No.** It isn't in the lockfile, and wxWidgets has **no merged WebAssembly port**. An HTML/JS-rendering Emscripten port was proposed on wx-dev on 2026-08-30. The maintainer asked for docs, tests and CI before merging; the code is on the `feat/wasmPort` branch of [phantomhugo/wxWidgets](https://github.com/phantomhugo/wxWidgets) ([wx-dev thread](https://groups.google.com/g/wx-dev/c/jNjArimTROo); older [issue #18600 discussion](https://groups.google.com/g/wx-dev/c/lM-bzyGfA70)). Even if it lands, wxPython (SIP-generated) would need its own Pyodide build | |
| PyQt5/6, psutil, CuPy, cairosvg | No | lockfile |
| numpy, scipy, shapely, matplotlib, Pillow, pyclipper, zstandard, jsonschema, lxml, fonttools | **Yes** | lockfile |
| Synchronous calls into async JS (kipy's API is blocking) | Possible via `pyodide.ffi.run_sync` on **JSPI** runtimes. JSPI is Baseline "Newly Available" since 2026-09-14 (Chrome/Edge 137, Firefox 153, Safari 27) | [web-features: wasm-jspi](https://web-platform-dx.github.io/web-features-explorer/features/wasm-jspi), [V8 JSPI](https://v8.dev/blog/jspi). The alternative is a worker plus `SharedArrayBuffer`/`Atomics.wait` |

**Can Pyodide import a SWIG-built `_pcbnew`?** Only if it's rebuilt. Pyodide loads C/C++ extensions cross-compiled with [pyodide-build](https://pyodide-build.readthedocs.io/en/latest/), which produces `pyemscripten_2026_0_wasm32` wheels per PEP 783. In principle `pcbnew.i` could be rebuilt that way. In practice:

1. `_pcbnew` *is* KiCad's PCB core plus wxBase (`wxString`, `wxPoint` and similar in the wrapped API). The extension would be the whole web core compiled a second time as a Pyodide side module.
2. Emscripten allows "**exactly one** main module" per program ([Emscripten dynamic linking](https://emscripten.org/docs/compiling/Dynamic-Linking.html)). Pyodide's interpreter is its own main module, so `_pcbnew` inside Pyodide would be a **separate instance with its own copy of the board**, not the live multi-user document. You'd have to sync it back through a diff, which turns it into an API bridge anyway.
3. Most SWIG plugins are ActionPlugins whose `Run()` opens wx dialogs and calls `pcbnew.GetBoard()` and `pcbnew.Refresh()`, which assume a `PCB_EDIT_FRAME`. Even a perfect `_pcbnew` doesn't solve the 94% that use wx.

**Verdict:** an in-browser Python plugin host is realistic only for **new, purpose-written, GUI-less (or HTML-UI) IPC plugins**. You'd ship a pure-Python kipy with a shim `pynng.Req0` that posts protobuf bytes to the core through `postMessage`, plus `run_sync`/JSPI. That's useful for a small "scripts" tier, but it isn't "existing plugin compatibility".

### Server-side sandboxed plugin runners with an IPC bridge (recommended)

- **Transport compatibility looks easy.** kipy dials whatever URL is in `KICAD_API_SOCKET` ([`client.py`](https://gitlab.com/kicad/code/kicad-python/-/blob/main/kipy/client.py), [`kicad.py`](https://gitlab.com/kicad/code/kicad-python/-/blob/main/kipy/kicad.py)). nng's **WebSocket transport is compiled in by default** (`option (NNG_TRANSPORT_WS "Enable WebSocket transport." ON)` in [NNGOptions.cmake](https://github.com/nanomsg/nng/blob/v1.10.0/cmake/NNGOptions.cmake); [nng_ws(7)](https://github.com/nanomsg/nng/blob/v1.10.0/docs/man/nng_ws.7.adoc) documents `ws://`/`wss://`). pynng builds that bundled nng with default options. So in a container, `KICAD_API_SOCKET=ws://bridge:port/session/<id>` should let an **unmodified** IPC plugin talk to a remote endpoint. Exec-type plugins in other languages need the same URL support from their nng binding. *I verified this from source and docs but haven't run it.*
- **Wire protocol at the bridge:** this is the [SP-over-WebSocket mapping](https://github.com/nanomsg/nanomsg/blob/master/rfc/sp-websocket-mapping-01.txt). The client sends `Sec-WebSocket-Protocol: rep.sp.nanomsg.org`, frames are binary, and each message is one SP message. REQ messages carry a 32-bit request-ID header that the REP side must echo ([SP request/reply RFC](https://github.com/nanomsg/nanomsg/blob/master/rfc/sp-request-reply-01.txt)). The body after the header is a serialized `kiapi.common.ApiRequest`. A small relay (or a REP socket on the server) can turn that into a message to the authoritative document. That could be the browser session over the app's existing realtime channel, or a server-side replica of the WASM core.
- **The API server is the real cost.** KiCad's handlers live in `common/api/`, `pcbnew/api/` and `eeschema/api/` ([source tree](https://gitlab.com/kicad/code/kicad/-/tree/master/common/api)). Since the product compiles KiCad core to WASM, those handlers could compile with it, with nng swapped out for a message port.
  - `BeginCommit`/`EndCommit` must map onto the collaborative transaction model, including what happens when another user edits the same items mid-commit.
  - `RunAction` exposes KiCad's tool-action names, so the action registry becomes API surface.
  - `kicad_token` must stay stable per session.
  - There are no server-push events, so plugins poll, and long-running plugins will poll a shared session.
- **GUI:** wx-based IPC plugins (5 of 6 sampled) need a display. Options: run the container under Xvfb and stream it to the user with [Xpra](https://xpra.org/) HTML5 or noVNC as a per-plugin popup window. Or require or encourage HTML UIs for "web-native" plugins. KiPI and Freerouting also fall back to headless or Tk.
- **Sandbox requirements, from §3:**
  - A per-plugin venv built from `requirements.txt`, mirroring KiCad's own `python -m venv` and `pip install -r` flow. Cache the venvs, because numpy, scipy and CuPy are heavy.
  - A JRE for Freerouting. It can also be pointed at a shared Freerouting API service.
  - `kicad-cli` inside the container (4+ sampled plugins shell out to it), working on a synced copy of the project files.
  - A writable project directory, with output files synced back to the session.
  - Egress allowlisting for fab-upload, parts-DB and update-check plugins (25%).
  - Optionally a GPU (OrthoRoute).
- **SWIG plugins could run server-side too, at a price.** Run real KiCad ≤ 10 per session, headless under Xvfb, sync files in and out, and run the ActionPlugin there. That's a different product (remote desktop KiCad), it can't edit the live collaborative document, and it has a fixed horizon because SWIG is gone in KiCad 11.

### Existing projects that proxy the IPC API over a network

I found **none** (GitHub searches for "kicad ipc websocket", "kicad remote api proxy" and "kipy websocket" all came back empty; web search found nothing either). The closest are the MCP servers listed in §2, which wrap kipy behind an MCP/stdio or HTTP interface for AI agents. That's a different abstraction from a byte-level IPC proxy. The [CI write-up by adamws](https://adamws.github.io/using-the-new-kicad-ipc-api-in-a-ci-environment) shows the IPC API running in Docker under Xvfb on KiCad 9.

---

## 5. Other extension points worth supporting

| Extension point | What it is | Web relevance / recommendation | Sources |
|---|---|---|---|
| **Scripting console** | PyShell (wx) in pcbnew, with the SWIG `pcbnew` module preloaded | **Removed in KiCad 11 nightlies** along with bundled Python. If offered at all, it would be a Pyodide or remote kipy REPL, which is a new feature rather than a compatibility one | [forum 10.99](https://forum.kicad.info/t/kicad-10-99-win-missing-python-exe/71638); KiCad 10 still lists "Scripting Console" ([pcbnew manual](https://docs.kicad.org/10.0/en/pcbnew/pcbnew.html)) |
| **Legacy BOM generators** | Tools → *Generate Legacy Bill of Materials…* runs any command line on the **intermediate XML netlist**, e.g. `python3 bom_csv_grouped_by_value.py "%I" "%O.csv"` or `xsltproc -o %O.net …xsl %I` | Still in KiCad 10, but the built-in **Symbol Fields Table BOM export** has presets that "replicate legacy BOM scripts". In a web product, run XSLT client-side (browser `XSLTProcessor`) and Python generators in the server sandbox. Emitting the intermediate XML netlist is cheap and unlocks this whole category plus custom netlisters | [Eeschema manual 10.0](https://docs.kicad.org/10.0/en/eeschema/eeschema.html) (BOM and netlist exporter sections) |
| **Jobsets** (KiCad 9+) | `.kicad_jobset` files: lists of output jobs (Gerbers, drill, PDF, BOM, ERC/DRC, STEP…) with destinations such as folders or archives. Run from the GUI or with `kicad-cli jobset run [--stop-on-error] [-f file.kicad_jobset] project.kicad_pro` | **High value.** Project files reference them, and they map naturally onto server-side or worker output generation. On master the IPC API exposes the same jobs ([`board_jobs.proto`](https://gitlab.com/kicad/code/kicad/-/blob/master/api/proto/board/board_jobs.proto)) | [KiCad 9.0 release](https://www.kicad.org/blog/2025/02/Version-9.0.0-Released/); [kicad-cli manual 10.0](https://docs.kicad.org/10.0/en/cli/cli.html); [Project manager manual 10.0](https://docs.kicad.org/10.0/en/kicad/kicad.html) (Jobsets) |
| **kicad-cli in CI** | Headless exports, ERC/DRC, upgrades, and (master) `pcb/sch downgrade` and `api-server`. KiBot and KiKit wrap it and SWIG | Users will keep running real `kicad-cli` in CI on the same files, so **lossless file-format fidelity** is the compatibility contract. A hosted "run jobset" button is a natural feature. KiBot and KiKit still depend on SWIG `pcbnew` (KiKit [#814](https://github.com/yaqwsx/KiKit/issues/814)) | [kicad-cli manual](https://docs.kicad.org/10.0/en/cli/cli.html); [dev news](https://forum.kicad.info/t/post-v10-new-features-and-development-news) (api-server 2026-03-21, downgrade 2026-10-11) |
| **Custom DRC rules (`.kicad_dru`)** | S-expression rule language (`rule`/`constraint`/`condition` expressions). KiCad 10 added a **graphical rule editor** that reads and writes the same file. Master adds clickable links in rule names and API access (`Get/SetCustomDesignRules`) | Comes for free if the DRC engine is in the WASM core. The rule editor UI must be rebuilt in the web UI | [pcbnew manual 10.0](https://docs.kicad.org/10.0/en/pcbnew/pcbnew.html) (Custom design rules, Graphical design rule editor); [dev news #12, 2026-05-23](https://forum.kicad.info/t/post-v10-new-features-and-development-news) |
| **Simulation models** | ngspice (in-process library) with SPICE `.lib`/`.sub`/`.cir`/`.model` and **IBIS** (`.ibs`) models referenced per symbol. An external-simulator command supports `%I` | ngspice must be compiled to WASM (shared library + code models), or simulation moves to the server. Model files are project or library assets that need path resolution in a virtual filesystem | [Eeschema manual 10.0](https://docs.kicad.org/10.0/en/eeschema/eeschema.html) (Simulator, IBIS models); [Xyce plugin in PCM](https://github.com/spice-projects/kicad-xyce-plugin) |
| **3D model libraries** | STEP/WRL by path variable (`${KICADn_3DMODEL_DIR}`), plus **embedded files** in boards and footprints (KiCad 9+) | Needs a CDN-hosted official library plus embedded-file support. Archive 3D Models plugin users are better served by embedding | [pcbnew manual 10.0](https://docs.kicad.org/10.0/en/pcbnew/pcbnew.html) (3D models, Embedding files); [10.0.7 IPC: embedded files](https://www.kicad.org/blog/2026/10/KiCad-10.0.7-Release/) |
| **Design blocks** | Schematic (KiCad 9) and PCB (KiCad 10) reusable fragments in `.kicad_blocks` libraries, listed in `design-block-lib-table` | Pure data, so support it. It supersedes the "Schematic Blocks" and part of the "Replicate Layout"/"Save-Restore Layout" plugin category | [KiCad 10.0 release](https://www.kicad.org/blog/2026/03/Version-10.0.0-Released/); [Eeschema manual](https://docs.kicad.org/10.0/en/eeschema/eeschema.html) (Design blocks); [Project manager manual](https://docs.kicad.org/10.0/en/kicad/kicad.html) (file types) |
| **Footprint wizards** | SWIG Python `FootprintWizardBase` in KiCad ≤ 10. On master: an IPC wizard protocol plus the `footprint_wizard` scope | Skip SWIG wizards. Adopt the IPC wizard protocol once it stabilizes in 11.0: a parameter schema in, generated footprint out, which suits a web form UI | §1 above; [`wizards.proto`](https://gitlab.com/kicad/code/kicad/-/blob/master/api/proto/common/types/wizards.proto) |
| **PCM content packages** | Libraries (17) and colour themes (18) in the same PCM index | Easy wins. Themes are JSON, libraries are files. A web PCM can install those without any code execution | [packages-v1.json](https://gitlab.com/kicad/addons/repository/-/raw/main/packages-v1.json) |

---

## Implications for the browser KiCad

1. **Commit to "IPC-API compatible", pinned to the KiCad 11 protocol**, and say plainly that SWIG plugins are unsupported. Upstream KiCad will be saying the same thing by around February 2027, and about 77% of PCM plugins have to port anyway. The ones that matter most are already porting: iBOM has a PR, Freerouting has shipped, jlcpcb-tools and KiKit have issues open.
2. **Build the `kiapi` server into the WASM core.** Reuse KiCad's own handler code where possible, behind a transport-agnostic message port. Use it for three clients:
   - (a) server-side plugin containers over `ws://`, using the nng SP mapping;
   - (b) an optional in-browser Pyodide tier with a pynng shim;
   - (c) your own UI and automation (MCP, AI tools).
3. **Plugin runner service:** per-plugin cached venvs, optional JRE and `kicad-cli`, egress policy, project-file sync, and Xpra/noVNC for wx dialogs. Budget for wx forwarding, because almost every existing IPC plugin uses it.
4. **Commit semantics are the hard design problem.** Plugin `BeginCommit`…`EndCommit` spans would arrive while other users edit concurrently. Decide on lock vs. rebase vs. reject (`AS_BUSY`) behaviour early.
5. **Prioritize data-level extension points over plugins:** jobsets, `.kicad_dru`, design blocks, embedded files and 3D models, intermediate XML netlist / BOM presets, PCM libraries and themes. File fidelity with desktop `kicad-cli` is what CI users depend on.

## Open questions / not verified

- I haven't run an end-to-end test of kipy plus pynng dialing `ws://` against a custom REP endpoint. It's a small spike worth doing first.
- It's unconfirmed whether KiCad's API handler code can be compiled into the WASM build without pulling in GUI-frame dependencies. The master `headless_*_context` classes suggest the core is being decoupled from frames.
- Popularity ranking uses GitHub stars, because the PCM has no download counts.
- Static grep analysis may miss dynamic imports and lazily installed dependencies. KiPI, for example, installs `requirements-standalone.txt` on first run.
