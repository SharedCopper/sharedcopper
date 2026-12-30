// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's other ways to move (EDIT_TOOL, BOARD_EDITOR_CONTROL): with a reference point, one item after another, packed
// side by side, a footprint by its name, and the ones nearest to what is unconnected; and Copy with Reference and Mirror
// about a line, which ask for points too. What is moved follows the pointer until a click drops it (tools.ts follow()),
// on the grid and at other items' points as KiCad has it (core-harness/src/move_aim.h). Each drop is one commit.

import type { CoreClient } from "../client";
import { keys } from "../keys/keys";
import { h } from "../pages/ui";
import type { ItemInfo, ListedItem } from "../protocol";
import { Combo } from "./combo";
import { DialogShell } from "./dialog-shell";
import type { MenuEntry } from "./menu";
import type { PointPicker, StepHint } from "./point-picker";
import type { ToolSession } from "./session";
import type { SelectMoveTool } from "./tools";

export interface MoveCommandDeps {
  /** Whose commands they are: the board editor's or the footprint editor's. */
  editor: "board" | "fp";
  client: CoreClient;
  session: ToolSession;
  tool: SelectMoveTool;
  picker: PointPicker;
  hint: StepHint;
  status(text: string): void;
}

export type MoveCommand = "move" | "moveWithReference" | "moveIndividually" | "packAndMove" | "grabUnconnected" | "getFootprint" | "copyWithReference" | "mirrorLine";

const MOVES: Record<MoveCommand, true> = {
  move: true,
  moveWithReference: true,
  moveIndividually: true,
  packAndMove: true,
  grabUnconnected: true,
  getFootprint: true,
  copyWithReference: true,
  mirrorLine: true,
};

export const isMoveCommand = (name: string): name is MoveCommand => name in MOVES;

export class MoveCommands {
  private readonly getDialog = new GetFootprintDialog();

  constructor(private readonly d: MoveCommandDeps) {}

  /** The Move menu's entries for the items selected. @a unconnected: some of them have connections left to route. */
  menu(selected: ItemInfo[], unconnected: boolean): (MenuEntry & { id: MoveCommand })[] {
    const free = selected.filter((i) => !i.locked);
    if (!free.length) return [];
    const footprints = free.filter((i) => i.class === "FOOTPRINT").length;
    return [
      { id: "move", label: "Move", cmd: `${this.d.editor}.move` },
      { id: "moveWithReference", label: "Move with Reference…" },
      ...(free.length > 1 ? [{ id: "moveIndividually", label: "Move Individually" } as const] : []),
      ...(footprints > 1 ? [{ id: "packAndMove", label: "Pack and Move Footprints", cmd: "board.packAndMove" } as const] : []),
      ...(unconnected ? [{ id: "grabUnconnected", label: "Grab Nearest Unconnected Footprints", cmd: "board.grabUnconnected" } as const] : []),
    ];
  }

  async run(name: MoveCommand) {
    const { tool, picker } = this.d;
    if (tool.holding || tool.keyboardDragging || picker.picking) return;
    await this[name]();
  }

  private async move() {
    await this.d.tool.moveFromKeyboard();
  }

  /** EDIT_TOOL::MoveWithReference: the items are held by a point picked first. */
  private async moveWithReference() {
    const { tool, picker } = this.d;
    const a = await tool.forAction("move");
    if (!a?.items?.length) return;
    const p = await picker.pick("point", "Click the reference point to hold the selection by.");
    if (p) await tool.follow(a.items, !!a.hover, { origin: [p.x, p.y] });
    else await tool.endAction(!!a.hover);
  }

  /** EDIT_TOOL::MoveIndividually: each item in turn, in the order they were selected. */
  private async moveIndividually() {
    const { tool, hint, client } = this.d;
    const a = await tool.forAction("move");
    if (!a?.items?.length) return;
    const order = [...tool.selection];
    const items = [...a.items].sort((x, y) => order.indexOf(x) - order.indexOf(y));
    for (const [i, kiid] of items.entries()) {
      await tool.select([kiid]);
      const { info } = await client.request("sharedcopper.edit.v1.ItemInfo", { kiid });
      if (!info) continue;
      hint.show(`Click to place ${info.reference || "the item"} (${i + 1} of ${items.length}).`, {
        Skip: { key: keys.shown(this.d.editor === "board" ? "board.expand" : "fp.skip"), run: () => tool.skip() },
        Stop: { key: "Esc", run: () => tool.cancel() },
      });
      if ((await tool.follow([kiid], false, { origin: "item" })) === "cancelled") break;
    }
    hint.hide();
    await tool.select(items);
  }

  /** EDIT_TOOL::PackAndMoveFootprints: side by side, and then as Move. */
  private async packAndMove() {
    const { tool, status } = this.d;
    const a = await tool.forAction("pack");
    if (!a) return;
    if (a.items?.length) return void (await tool.follow(a.items, !!a.hover, { pack: true }));
    if (!a.lockedFiltered) status("Select two or more footprints to pack.");
    await tool.endAction(!!a.hover);
  }

  /** PCB_SELECTION_TOOL::grabUnconnected: the nearest footprints to route to, one after another. */
  private async grabUnconnected() {
    const { tool, status } = this.d;
    const before = tool.selection.join();
    const r = await tool.command("grabUnconnected");
    if (!r || r.pending) return;
    if (r.selection.length && r.selection.join() !== before) await this.moveIndividually();
    else status("Nothing selected has an unrouted connection.");
  }

  /** BOARD_EDITOR_CONTROL's Get and Move Footprint: one found by its reference. */
  private async getFootprint() {
    const { client, tool, status } = this.d;
    const { items } = await client.request("sharedcopper.board.v1.List", { class: "FOOTPRINT" });
    if (!items.length) return status("There are no footprints on this board.");
    const kiid = await this.getDialog.ask(items);
    if (!kiid) return;
    await tool.select([kiid]);
    await tool.follow([kiid], false, { origin: "item" });
  }

  /** EDIT_TOOL::copyToClipboardWithAnchor: a paste puts the picked point at the pointer. */
  private async copyWithReference() {
    const { tool, picker, status } = this.d;
    const a = await tool.forAction("copy");
    if (!a?.items?.length) return;
    const p = await picker.pick("point", "Click the reference point. When you paste, this point lands at the pointer.");
    if (p) {
      const r = await tool.copyItems(a.items, p);
      if (r.ok) tool.sayCopied(r.count);
      else status(`Can't copy: ${r.error}`);
    }
    await tool.endAction(!!a.hover);
  }

  /** EDIT_TOOL::MirrorInteractive: about a line between two picked points. */
  private async mirrorLine() {
    const { tool, picker, session, client, status } = this.d;
    const a = await tool.forAction("mirror");
    if (!a?.items?.length) return;
    const kiids = a.items;
    const p = await picker.pick("point", "Click the first point of the mirror line.");
    const q = p && (await picker.pick("point", "Click the second point of the mirror line. Hold Ctrl for 45° steps.", { from: p, angle45: true }));
    if (p && q) {
      const r = await session.edit(() => client.request("sharedcopper.edit.v1.MirrorLine", { kiids, from: [p.x, p.y], to: [q.x, q.y] }));
      if (!r.ok) status(`Can't mirror: ${r.error}`);
      else if (r.message) status(r.message);
    }
    await tool.endAction(!!a.hover);
  }
}

/** pcbnew's Get Footprint dialog: type part of a reference, and Enter picks it up. */
class GetFootprintDialog {
  private readonly shell = new DialogShell("get-footprint-dialog", "Get and Move Footprint", "Move", async () => this.take(), "moving");
  private readonly byName = new Map<string, ListedItem>();
  private pick: Combo | null = null;
  private taken: string | null = null;

  async ask(footprints: ListedItem[]) {
    this.byName.clear();
    this.taken = null;
    for (const f of footprints) {
      // (nothing keeps two footprints from having the same reference)
      const ref = f.ref || "(no reference)";
      let name = ref;
      for (let n = 2; this.byName.has(name); n++) name = `${ref} (${n})`;
      this.byName.set(name, f);
    }
    const names = [...this.byName.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    this.pick = new Combo("Footprint", names, "", () => this.shell.form.requestSubmit(), "Type a reference, such as R1");
    this.shell.body.replaceChildren(this.pick.el, h("p", { className: "dlg-note", text: "The footprint follows the pointer until you click to place it." }));
    this.shell.open();
    return (await this.shell.closed()) === "ok" ? this.taken : null;
  }

  private take() {
    const name = this.pick?.get();
    const f = name ? this.byName.get(name) : undefined;
    this.shell.error.textContent = !f ? "Choose a footprint from the list." : f.locked ? `${name} is locked. Unlock it to move it.` : "";
    this.taken = f && !f.locked ? f.kiid : null;
    return !!this.taken;
  }
}
