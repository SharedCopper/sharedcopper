# Writing plugins

A [plugin](plugins.md) is a folder or a zip file with a `plugin.json` and its code. It runs in a sandbox of its own in the browser, with no server.

Write it in TypeScript if it needs panels, drawings over the design, or requests to other sites. [Write it in Python](#python) to run the same plugin here and in KiCad on a computer.

## Try the example

The [SharedCopper repository](https://github.com/sharedcopper/sharedcopper) has an example that finds thin tracks and widens them. You need [Bun](https://bun.sh) and Node.

1. Clone the repository, and in its `plugins` folder run:

   ```sh
   bun install
   bun run messages
   node pack.mjs example
   ```

2. In SharedCopper, open a board, and choose **Plugins…** in the `⋯` (**More actions**) menu.
3. Click **Choose folder…** and pick `plugins/example/dist`.
4. Click **Turn on**, then choose **Thin Tracks** in the `⋯` menu.

To make your own, copy the `example` folder and change its `identifier`. `pack.mjs` builds `src/main.ts` into a package in `dist`. After each change, pack it and choose the folder again. The plugin stays on, unless it asks for more permissions than before.

## plugin.json

The file has the format of KiCad's `plugin.json`, with a `sharedcopper` section:

```json
{
  "identifier": "com.example.thin-tracks",
  "name": "Thin Tracks",
  "description": "Find the tracks that are thinner than you want, and widen them.",
  "runtime": { "type": "web" },
  "sharedcopper": {
    "main": "main.js",
    "permissions": ["design:read", "design:write"]
  },
  "actions": [
    {
      "identifier": "thin",
      "name": "Thin Tracks",
      "description": "Find thin tracks on the open board.",
      "scopes": ["pcb"]
    }
  ]
}
```

- Each action is a command in the `⋯` menu. `scopes` says where: `pcb`, `schematic`, or both. Without it, the command is in every editor.
- `sharedcopper.checks` lists the actions that also run with DRC or ERC.
- `sharedcopper.symbol` lists the actions for one selected symbol. They're in the symbol's properties, not in the `⋯` menu.

A plugin can do only what its permissions allow, and people see them before they turn it on. Ask for as little as you can.

| Permission | What it allows |
| --- | --- |
| `design:read` | Read the open board and schematic |
| `design:write` | Change them. Ask for `design:read` too |
| `files` | Open a file that the person chooses, and download files |
| `clipboard` | Copy text |
| `net:parts.example.com` | Send requests to that one host, over HTTPS |

## Panels

A panel is a function that returns what the panel shows now. SharedCopper calls it again after everything the person does in the panel, so you never update a control yourself.

```ts
import { LENGTH, number, plugin, results } from "@sharedcopper/plugin";

plugin({
  // The identifier of the action
  area(app) {
    let side = 0.002;
    app.panel("area", "Area", () => [
      number({ label: "Side", value: side, units: LENGTH, onChange: v => (side = v ?? 0) }),
      results([{ label: "Area", value: side * side * 1e6, unit: "mm²" }]),
    ]);
  },
});
```

When something else changes, such as an answer that arrives, call the panel's `update()`.

- **Fields**: `number`, `entry` (text), `slider`, `choice`, `toggle`, and `button`.
- **Results**: `text`, `code`, `results`, `table`, `progress`, `plot`, `chart` (large sets of numbers), and `drawing`.
- **Layout**: `group`, `columns`, `bar`, `split`, `pages`, and `list`.

## The design

`@sharedcopper/plugin/design` has the open board and schematic. Items are KiCad's own API messages, so [KiCad's API documentation](https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/) describes their fields. Lengths and positions are whole nanometers, as `bigint`. `distance()` and `point()` make them, and `make()` makes a new item for `create()`.

```ts
import { board, distance, Track } from "@sharedcopper/plugin/design";

const b = await board();
if (!b) return; // No board is open
const tracks = await b.items(Track);
await b.edit("Widen tracks", () => b.update(tracks.map(t => ({ ...t, width: distance(250_000) }))));
```

| Call | What it does |
| --- | --- |
| `items(Track, Via)` | Read all items of those kinds |
| `find(items)` | Read items again, as they are now |
| `selection()`, `select(items)` | Read or set what is selected |
| `create(items)`, `update(items)`, `remove(items)` | Change the design |
| `edit(message, run)` | Make several changes one step in the history |
| `layer(id, name, content)` | Draw over the design, in 2D and 3D |
| `report(findings)` | List problems in the DRC or ERC panel |
| `onChange(heard)` | Hear when the person or somebody else changes the design |

A board also has `nets()`, `netItems(net)`, and `fillZones()`.

`schematic()` gives the schematic. It has the calls in the table, and `sheets()`, `nets()`, `pick()` (the person clicks a net or a part), and `circuit()`, which returns a SPICE netlist. It changes the sheet on the screen. For what has no call of its own, `request()` sends any of KiCad's API messages that SharedCopper supports.

Other people may be editing at the same time, so read items just before you change them.

## Everything else

- `app.fetch(url, options)` sends a request to a host in your permissions. The host must allow requests from other sites (CORS). Redirects aren't followed.
- `app.keep(key, value)` and `app.recall(key)` store settings in the person's browser, up to 1 MB in all.
- `app.open([".csv"])`, `app.save(name, data)`, and `app.copy(text)` work only right after the person clicks something in your panel.
- `app.numbers(name, values)` hands over the numbers that a `chart` shows, and `app.forget(names)` lets go of them.
- `app.file(path)` reads a file of your package. `pack.mjs` adds what is in your plugin's `files` folder.

## Python

A Python plugin for KiCad's IPC API runs here unchanged, if it has no windows and stays within the limits below. It talks to the design with [`kicad-python`](https://docs.kicad.org/kicad-python/), and its `plugin.json` is KiCad's own:

```json
{
  "identifier": "com.example.track-report",
  "name": "Track Report",
  "description": "Save the length of every track.",
  "runtime": { "type": "python" },
  "actions": [
    {
      "identifier": "report",
      "name": "Track Report",
      "description": "Save the length of every track.",
      "scopes": ["pcb"],
      "entrypoint": "report.py"
    }
  ]
}
```

```python
from kipy import KiCad

board = KiCad().get_board()
with open("tracks.csv", "w") as f:
    for track in board.get_tracks():
        f.write(f"{track.net.name},{track.length() / 1e6:.3f}\n")
print("Done")
```

Each action runs its `entrypoint` as a new program.

- **Output**: stdout and stderr appear in a window, with the error and its traceback if the program fails. `sys.exit("Select a track first")` shows only that sentence.
- **Files**: it can read the plugin's own files. Each file that it writes to its own folder, the home folder, or `/tmp` gets a **Save** button in the window.
- **Edits**: put them between `begin_commit()` and `push_commit()` to make them one step in the history. Without that, each call is a step.
- **Packages**: list them in `requirements.txt`. `kicad-python`, `numpy`, `scipy`, and `shapely` are built in, each in one version, whatever version you ask for. For any other pure-Python package, put its folder beside your program and leave it out of `requirements.txt`.
- **Permissions**: a Python plugin asks for `design:read`, `design:write`, and `files`. To ask for less, add a `sharedcopper` section with `permissions`.

GUI windows, threads, subprocesses, and network access aren't available. SharedCopper runs Python 3.14.

Python runs with [Pyodide](https://pyodide.org) (MPL-2.0). `kicad-python` is under the MIT license, and `numpy`, `scipy`, and `shapely` are under BSD licenses.

## Limits

- A package can have 60 MB and 2,000 files, and its zip file 20 MB.
- If a plugin doesn't respond for 2 seconds, the person is asked whether to stop it. Split long work into parts, with `await new Promise(r => setTimeout(r))` between them.
- After 5,000 changed items, the person is asked whether to continue.
- There is no page, no storage, and no network access other than the calls above.
