// SPDX-License-Identifier: AGPL-3.0-or-later
//
// How the interactive router behaves (pcbnew's Interactive Router Settings): its switches in a dialog, by when they
// matter. They are the user's own, for every board in this browser, along with the router's mode and Spread Tracks' gap.

import type { RouterConfig, RouterInfo, RouterSwitch } from "../protocol";
import { fieldset, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import type { RouteTool } from "./route";

const KEY = "sharedcopper.router";

/** What this browser keeps of the router's settings. */
type Kept = Pick<RouterConfig, "mode" | "settings" | "spreadDistance">;

const GROUPS: [string, [RouterSwitch, string][]][] = [
  [
    "Routing",
    [
      ["removeLoops", "Remove redundant tracks"],
      ["smartPads", "Optimize pad connections"],
      ["autoPosture", "Follow the pointer's path for the track posture"],
      ["fixAllSegments", "Fix all segments on click"],
    ],
  ],
  [
    "Dragging tracks",
    [
      ["smoothDragged", "Smooth dragged segments"],
      ["optimizeDragged", "Optimize the whole track"],
      ["restrictAngles", "Avoid sharp angles"],
      ["keepPairs", "Keep differential pairs coupled"],
    ],
  ],
  [
    "Shove mode",
    [
      ["shoveVias", "Shove vias"],
      ["jumpOverObstacles", "Jump over obstacles"],
    ],
  ],
  [
    "Highlight collisions mode",
    [
      ["freeAngle", "Free angle"],
      ["allowViolations", "Allow DRC violations"],
    ],
  ],
];

export function keptRouterSettings(): Kept {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    return kept && typeof kept === "object" ? (kept as Kept) : {};
  } catch {
    return {};
  }
}

/** Remember what the router has now. */
export function keepRouterSettings(info: RouterInfo) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ mode: info.state?.mode, settings: info.settings, spreadDistance: info.spreadDistance } satisfies Kept));
  } catch {
    // private window: not remembered
  }
}

export class RouterSettingsDialog {
  private readonly shell: DialogShell;
  private readonly switches = new Map<RouterSwitch, Switch>();

  constructor(private readonly route: RouteTool) {
    this.shell = new DialogShell("router-settings", "Router Settings", "Save", () => this.save(), "routerSettings");
    for (const [title, rows] of GROUPS) {
      const switches = rows.map(([name, label]) => {
        const s = new Switch(label, false);
        s.el.dataset.setting = name;
        this.switches.set(name, s);
        return s.el;
      });
      this.shell.body.append(fieldset(title, ...switches));
    }
  }

  async open() {
    const info = await this.route.refreshInfo();
    if (!info.ok) return;
    for (const [name, s] of this.switches) s.set(info.settings[name]);
    this.shell.open();
  }

  private async save() {
    const settings = Object.fromEntries([...this.switches].map(([name, s]) => [name, s.get()]));
    const r = await this.route.configure({ settings });
    if (!r.ok) this.shell.error.textContent = r.error ?? "The settings could not be changed.";
    return r.ok;
  }
}
