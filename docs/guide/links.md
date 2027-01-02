# Links to a tool

A link can open a tool, a panel, a dialog, or a setting in the project you used last:

```
https://app.sharedcopper.com/go/net-inspector
```

Put one in your team's notes, a tutorial, or a bug report instead of listing menu steps. The matching control lights up
briefly, so you can find it next time.

- **Which project:** the one you used last in this browser. If it doesn't have what the tool needs (such as a
  board, or edit access), the link opens your newest project that does.
- **No project yet:** the link opens a view-only sample project, if one is available. Use **Make a Copy** to try the
  editing tools.
- **Nothing changes by itself:** a link only chooses a tool, or opens a panel, a dialog, or a setting. For a switch, or an
  action such as **Fill all**, it lights up the control without pressing it.

## What a link can open

| Link | Opens |
| --- | --- |
| `/go/board`, `/go/schematic`, `/go/3d`, `/go/split` | An editor, or the board with another beside it |
| `/go/board.route`, `/go/board.routePair` | Routing tracks, and differential pairs |
| `/go/board.tuneSingle`, `/go/board.tuneDiffPair`, `/go/board.tuneSkew` | Length tuning |
| `/go/board.zone`, `/go/zone-manager` | Drawing a filled zone, and the Zone Manager |
| `/go/board.addFootprint`, `/go/sch.symbol` | Adding a footprint, and a symbol |
| `/go/board-setup`, `/go/board-setup/stackup`, `/go/board-setup/net-classes`, `/go/board-setup/rules` | Board Setup, and its pages |
| `/go/sch-setup`, `/go/sch-setup/severities` | Schematic Setup, and its pages |
| `/go/drc`, `/go/sch/erc` | The Design Rules Checker (board), and the Electrical Rules Checker (schematic) |
| `/go/net-inspector`, `/go/sch/nets` | The nets of the board, and of the schematic |
| `/go/sch.wire`, `/go/sch/annotate`, `/go/sch/fields` | Drawing wires, annotating, and the Symbol Fields Table |
| `/go/fab-outputs`, `/go/export-3d`, `/go/order`, `/go/jobsets` | Files to make the board from |
| `/go/simulator`, `/go/calculator`, `/go/sch/pin-planner` | The simulator, the calculator, and the pin planner |
| `/go/layers`, `/go/display`, `/go/history`, `/go/assistant` | The panels beside the canvas |
| `/go/board.ratsnest`, `/go/3d.silk` | One setting, where it is |
| `/go/gerbers` | The Gerber viewer |

The rest are in [the source's list](https://github.com/SharedCopper/SharedCopper/blob/master/app/src/places/places.ts).
