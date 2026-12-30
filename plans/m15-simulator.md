# M15: the simulator

Status (2026-12-30): being built, on the branch only, as step g of [M18](m18-plugins.md): it is a first-party plugin, so it can't go to `master` before the plugin sandbox does.

## Goal

Someone simulates the circuit they have open, in the browser, and sees the curves beside the schematic: choose what to run, press Run, click a wire or a pin to plot it, and turn a value until the result is right. A project made with KiCad's simulator works here, and what is saved here works there.

## Decided (don't re-ask)

- The simulator is a plugin on our own API ([parity.md](parity.md)). What it needs that the API doesn't have is added to the API, for every plugin.
- The engine is ngspice, at a pinned release (`ngspice.lock`; KiCad 10 uses the same one), compiled to WebAssembly without threads. It is loaded with the simulator and not before: 4.8 MB, 1.6 MB compressed.
- The circuit is KiCad's: its own netlist exporter in the core writes it, with its names for nets and currents, so nothing about models is written again.
- No part of a simulation runs on the server. It costs nobody anything, and a design doesn't leave the page.

## Steps

| Step | What | State |
| --- | --- | --- |
| g1 | The engine | Done |
| g2 | The circuit from the core; projects keep their model files | Done |
| g3 | The window: what to run, Run and Stop, signals, and plots | Done |
| g4 | Click a wire, a pin, or a part to plot it; the operating point on the sheets | Done |
| g5 | Tuning: a slider for a part's value, with the curves following | Next |
| g6 | A part's simulation model: KiCad's Simulation Model Editor | |
| g7 | KiCad's workbooks (`.wbk`), read and written; measurements and signals of one's own | |
| g8 | The guide's page, and the review of all its text | |

## The engine (g1)

- `scripts/fetch-ngspice.sh` gets the release and applies `patches/ngspice/`; `scripts/wasm/spice.sh` builds it, with XSPICE's code models linked in, since a browser has no libraries to load. `core-harness/spice` has what differs: its configuration, the code models' table, and a small C interface.
- **A run is cut into slices** (`Engine.run(ms)`), as there is no second thread to stop it from. ngspice's own way to pause ends a slice. The results are the same to the last bit as those of an uncut run.
- **A new engine for every circuit.** ngspice keeps state from circuit to circuit and ends its program on some errors; a new one takes a few milliseconds.
- Two patches, both useful to others ([docs/upstream](../docs/upstream/README.md)): a paused run goes on with the analysis it was in (it ran them all again), and a model's unknown parameter is a warning whatever the C library.
- **How it compares:** KiCad's simulation demos and the schematics of KiCad's own SPICE tests, 37 in all, give the native ngspice's voltages within 1% (nearly all within 0.03%), in about the same time (`core-harness/test/simulation-smoke.mjs`, against `simulation-expected.json`). Left out are three test schematics that KiCad leaves out too (their models are in a form it no longer reads), the demo Q17ng (KiCad 10 can't read its library either), and hv_converter, which takes ngspice more than 5 minutes anywhere.
- ngspice can't record currents into parts (`.probe alli`) beside digital parts. The demos with digital parts say so in their workbooks by leaving it out.
- Random and noise sources differ from run to run, here as there.

## The circuit (g2)

- `schSimulationCircuit()` (`core-harness/src/sch_simulation.cpp`) gives the netlist, what is in each file it includes, what each part and net is called in the results, the commands on the sheets, and KiCad's messages about the models.
- **It asks for the files it lacks**, and the page gets them: the project's, or KiCad's own `Simulation_SPICE.sp`, which now comes with the symbol libraries. A name that differs only in its capitals is found, as on Windows, where most projects are made.
- **Projects keep their simulation models.** Uploads left them out until now. They are a kind of file of their own ("Simulation model" in Project Files): SPICE's and IBIS's by their endings, and any other file that a sheet or a model names. KiCad 5's symbol libraries also end in `.lib` and are still left out.
- The server loads them with the schematic, so its ERC and its SPICE netlist are right. The page doesn't: it gets them for the ERC, for that run, and for a simulation. A vendor's library can be large, and most visits never simulate.

## The window (g3): how it goes

- **The plugin sends whole curves once, and the page keeps them.** A curve of a million points can't go through a panel's data each time someone zooms. So there is a call for numbers (`app.numbers(name, values)`), and a view, the chart, that names them. The page draws from its own copy, so zooming, panning, and reading values cost the plugin nothing.
- **Charts are stacked, one for each kind of quantity, over one x axis.** Never two y axes in one chart. KiCad puts voltage and current over each other.
- **Curves appear while the run is going**, on an axis that is as long as the run will be.
- **A signal keeps its color** for as long as it is shown, whatever else comes and goes.
- What to run comes from the project: the workbook's tabs, or else the commands on the sheets, or else a first guess.
- **A quick run is done again by itself** when the schematic changes, and the zoom and the signals stay. A run of more than 2 seconds isn't: the window says that the schematic has changed.
- The API got what this needed, for every plugin: `chart`, `list`, `split`, `bar`, and `progress` views, `app.numbers`, and a window's first size.

## On the sheets (g4)

- **Probe:** the pointer names what a click would plot ("V(out)", "Remove V(out)"). A wire gives its voltage, a pin the current into it, and a part its power. Panning, zooming, and editing go on meanwhile; Esc, Done, or a drawing tool ends it. On a phone the window makes room for the sheet until then.
- **The operating point is a layer on each sheet:** each net's voltage at its longest wire, and each part's current at a pin. Where two texts would overlap, one waits until the sheet is zoomed in. It goes when the schematic changes.
- **The simulator starts under the schematic**, not over it, since it is used together with it. It can be made a window, and what was chosen last stays.
- The API got what this needed, for every plugin: `Schematic.pick()`, `places` in a circuit, and `below` for a panel.

## Don't

- Don't run ngspice's scripts (`.control`) from a design, or let a circuit name files outside of the project.
- Don't keep results on the server.
