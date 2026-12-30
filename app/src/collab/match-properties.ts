// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Match Properties (MATCH_PROPERTIES_TOOL): what one item has goes to the ones clicked, or dragged over, until
// Esc. The core says what can be copied and what is a target (core-harness/src/properties_tools.h, by KiCad's own catalog);
// the item copied from and what the next click takes are bright meanwhile. What is copied is this browser's choice, as it
// is a preference in pcbnew. Each click is one commit.

import type { CoreClient } from "../client";
import { h } from "../pages/ui";
import type { MatchProperty } from "../protocol";
import type { ToolHandler } from "../view";
import { Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import type { PointPicker, StepHint } from "./point-picker";
import { MoveQueue } from "./route";
import type { ToolSession } from "./session";
import type { SelectMoveTool } from "./tools";

type Point = { x: number; y: number };

export interface MatchDeps {
  client: CoreClient;
  session: ToolSession;
  tool: SelectMoveTool;
  picker: PointPicker;
  hint: StepHint;
  status(text: string): void;
}

const KEY = "sharedcopper.matchProperties";

/** What the user turned on or off, by property; the others are as KiCad has them. */
function choices(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, boolean>;
  } catch {
    return {};
  }
}

export class MatchProperties {
  private chosen = choices();
  private dialog: MatchDialog | null = null;

  constructor(private readonly d: MatchDeps) {}

  /** Copy from the one selected item. */
  async start() {
    const { client, tool, picker, hint, status } = this.d;
    const [item] = tool.selectedItems;
    if (!item || tool.selectedItems.length > 1) return status("Select one item to copy properties from.");
    const source = item.kiid;
    const info = await client.request("sharedcopper.edit.v1.MatchInfo", { kiid: source });
    if (!info.ok) return status(info.error ?? "Nothing can be copied from this item.");
    const name = item.reference || `this ${item.type.toLowerCase()}`;
    const keys = () => info.properties.filter((p) => this.chosen[p.key] ?? p.default).map((p) => p.key);

    let from: Point | null = null;
    const targets = async (at: Point) =>
      (await client.request("sharedcopper.edit.v1.MatchTargets", from ? { source, from: [from.x, from.y], to: [at.x, at.y] } : { source, x: at.x, y: at.y })).items ?? [];
    const brighten = (kiids: string[]) => client.request("sharedcopper.select.v1.Brighten", { kiids });
    const moves = new MoveQueue(async (p) => {
      await brighten([source, ...(await targets(p))]);
    });
    const say = () => {
      const n = keys().length;
      hint.show(n ? `Copying ${n} ${n === 1 ? "property" : "properties"} from ${name}. Click an item to apply, or drag over several.` : `Choose what to copy from ${name}.`, {
        "Choose Properties…": async () => {
          this.dialog ??= new MatchDialog();
          const picked = await this.dialog.ask(info.kind, info.properties, new Set(keys()));
          if (!picked) return;
          this.chosen = { ...this.chosen, ...picked };
          try {
            localStorage.setItem(KEY, JSON.stringify(this.chosen));
          } catch {
            // (they stay for this page only)
          }
          if (hint.shown) say();
        },
        Done: { key: "Esc", run: () => picker.cancel() },
      });
    };
    const apply = (at: Point) =>
      moves.step(async () => {
        const to = await targets(at);
        from = null;
        tool.showBox(null);
        if (!to.length) return status(`Nothing here can take ${name}'s properties.`);
        if (!keys().length) return status("Choose at least one property to copy.");
        // (An edit may replace the items: they are bright no longer, and then again)
        await brighten([]);
        const r = await this.d.session.edit(() => client.request("sharedcopper.edit.v1.MatchApply", { source, targets: to, keys: keys() }));
        await brighten([source]);
        if (!r.ok) return status(r.error ?? "The properties could not be copied.");
        const n = r.changed ?? 0;
        status(r.message ?? (n ? `Copied to ${n} item${n === 1 ? "" : "s"}` : to.length === 1 ? "This item already matches." : "These items already match."));
      });

    const handler: ToolHandler = {
      press: async () => false,
      dragStart: async (world, e, held) => {
        if (e.pointerType === "touch" && !held) return "pan";
        from = world;
        return "box";
      },
      dragMove() {},
      dragEnd() {},
      boxMove: (start, to) => {
        from = start;
        tool.showBox({ from: start, to, mode: to.x >= start.x ? "inside" : "touching", additive: false, subtractive: false });
        moves.push(to);
      },
      boxEnd: (start, to) => {
        from = start;
        return apply(to);
      },
      hover: (world) => moves.push(world),
      click: (world) => {
        from = null;
        return apply(world);
      },
      contextMenu: () => picker.cancel(),
    };
    await tool.select([]);
    picker.hold(handler, () => {
      hint.hide();
      tool.showBox(null);
      moves.clear();
      void moves.flush().then(async () => {
        await brighten([]);
        // (what was copied from is selected again, unless something else is meanwhile)
        if (!tool.selection.length) await tool.select([source]);
      });
    });
    void brighten([source]);
    say();
  }
}

/** pcbnew's Match Properties Settings: what is copied from this kind of item. */
class MatchDialog {
  private readonly shell = new DialogShell("match-properties-dialog", "Properties to Copy", "OK", async () => true, "matchProperties");

  /** What is on and off now, by property; null: cancelled. */
  async ask(kind: string, properties: MatchProperty[], on: Set<string>) {
    const switches = properties.map((p) => ({ key: p.key, el: new Switch(p.label, on.has(p.key)) }));
    const all = (value: boolean) => () => switches.forEach((s) => s.el.set(value));
    this.shell.body.replaceChildren(
      h("p", { className: "dlg-note", text: `Copied from ${kind.toLowerCase()} to the items you click or drag over, if they have the same property.` }),
      h("div", { className: "match-properties" }, ...switches.map((s) => s.el.el)),
      h("div", { className: "chips" }, h("button", { type: "button", onclick: all(true), text: "Select All" }), h("button", { type: "button", onclick: all(false), text: "Clear All" })),
    );
    this.shell.open();
    return (await this.shell.closed()) === "ok" ? Object.fromEntries(switches.map((s) => [s.key, s.el.get()])) : null;
  }
}
