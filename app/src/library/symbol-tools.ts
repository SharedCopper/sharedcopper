// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The symbol editor's canvas tools: eeschema's own in the core (core-harness/src/sym_tools.h), asked once per UI event,
// as the schematic's are (schematic/tools.ts). Selecting works in every library; moving, turning, and adding pins only
// where the library can be edited. A move or a new pin follows the pointer until a click (or the drag's end), and every
// edit is one group of the library's session. The keys are KiCad's.

import type { CoreClient } from "../client";
import { DialogShell } from "../collab/dialog-shell";
import { PopupMenu, type MenuItem } from "../collab/menu";
import { MoveQueue } from "../collab/route";
import type { CollabSession } from "../collab/session";
import { LongClick, modsOf } from "../collab/tools";
import type { EditResult, SchSelectionChoice, SymEditEvent, SymPin, SymToolEvent, SymToolReply } from "../protocol";
import type { BoardView, DragMode, ToolHandler } from "../view";

type Point = { x: number; y: number };

export interface SymbolToolsDeps {
  client: CoreClient;
  view: BoardView;
  /** The library's session (null: a library to look at). */
  session: CollabSession | null;
  /** Where menus open: the canvas's box. */
  host: HTMLElement;
  /** The symbol shown can be edited. */
  editable(): boolean;
  /** Its pins can (a derived symbol's are its parent's). */
  pinsEditable(): boolean;
  status(text: string): void;
  onSelection(r: SymToolReply): void;
  /** The pointer moved (world nm), for presence. */
  onPointer(world: Point): void;
  /** Items follow the pointer (instead of onPointer): from where they started to where it is now (null: over). */
  onMoving(from: Point, to: Point | null): void;
  /** Pin Properties for a pin (E, a double click), or for a new one; the values to set, or null. */
  pinDialog(reply: SymToolReply, isNew: boolean): Promise<Partial<SymPin> | null>;
  /** Another item's properties were asked for: they're in the panel. */
  onProperties(kiid: string): void;
  /** What a unit is called ("Unit B"). */
  unitName(unit: number): string;
  /** The tools' settings, as the core has them ("configure"). */
  onSettings(r: SymToolReply): void;
  /** The Draw Pins tool came or went. */
  onDrawPins(on: boolean): void;
}

/** What an edit still needs from the user. */
type Answer = { choice?: string; more?: boolean; anyway?: boolean };

export class SymbolTools implements ToolHandler {
  /** KiCad's selection: KIIDs, sorted, and their boxes (nm). */
  selection: string[] = [];
  boxes: [number, number, number, number][] = [];
  readonly menu: PopupMenu;
  /** Last pointer position (world nm): where keyboard actions act. */
  pointer: Point = { x: 0, y: 0 };
  /** The pointer is over the canvas. */
  over = false;
  /** Items that follow the pointer (M, or a drag of the selection). */
  moving: { kind: "key" | "drag"; moves: MoveQueue; began: Promise<boolean>; from: Point; ending: boolean } | null = null;
  /** A new pin on the pointer. */
  placing: { moves: MoveQueue; ending: boolean } | null = null;
  /** KiCad's Draw Pins tool is active: a click asks for a new pin. */
  drawPins = false;

  private pressAt: { world: Point; css: Point; consumed: boolean; second: boolean } | null = null;
  private readonly longPress = new LongClick();
  private heldMods = 0;
  private areaMoves: MoveQueue | null = null;
  private asking = false;

  constructor(private readonly d: SymbolToolsDeps) {
    this.menu = new PopupMenu(d.host);
    const track = (e: KeyboardEvent) => (this.heldMods = modsOf(e));
    window.addEventListener("keydown", track, true);
    window.addEventListener("keyup", track, true);
    d.host.addEventListener("pointerenter", () => (this.over = true));
    d.host.addEventListener("pointerleave", () => (this.over = false));
  }

  private event(e: SymToolEvent) {
    return this.d.client.request("sharedcopper.symtool.v1.Event", e);
  }

  // ---- Pointer input (view.ts ToolHandler)

  press(world: Point, css: Point, e: PointerEvent): Promise<boolean> {
    this.heldMods = modsOf(e);
    this.longPress.stop();
    this.pressAt = { world, css, consumed: false, second: e.detail >= 2 };
    if (!this.pressAt.second && !this.moving && !this.placing && !this.drawPins) {
      const at = this.pressAt;
      this.longPress.start(e, () => this.longClick(at));
    }
    return Promise.resolve(false);
  }

  hover(world: Point, e: PointerEvent) {
    this.heldMods = modsOf(e);
    this.moved(world);
  }

  private moved(world: Point) {
    this.pointer = world;
    if (this.moving && !this.moving.ending) {
      this.moving.moves.push(world);
      this.d.onMoving(this.moving.from, world);
    } else this.d.onPointer(world);
    if (this.placing && !this.placing.ending) this.placing.moves.push(world);
  }

  click(world: Point, css: Point, e: PointerEvent) {
    // Released after the long click's time: it is the long click, not a click
    const long = this.longPress.due(e);
    if (long) {
      const done = long();
      this.pressAt = null;
      return done;
    }
    this.longPress.stop();
    const at = this.pressAt;
    this.pressAt = null;
    // (A tap has no hover before it)
    this.moved(world);
    if (this.moving) return this.moving.kind === "key" ? this.finishMove() : undefined;
    if (this.placing) return this.finishPlacing();
    if (!at || at.consumed || at.second) return;
    if (this.drawPins) return this.newPin();
    const mods = modsOf(e);
    return this.step({ kind: "click", x: world.x, y: world.y, mods }, css, () => this.event({ op: "click", x: world.x, y: world.y, mods }));
  }

  pressEnded() {
    this.longPress.stop();
    this.pressAt = null;
  }

  doubleClick(world: Point, e: MouseEvent) {
    this.longPress.stop();
    if (this.moving || this.placing || this.drawPins) return;
    const mods = modsOf(e);
    const css = this.d.view.worldToCss(world.x, world.y) ?? { x: 0, y: 0 };
    void this.step({ kind: "double", x: world.x, y: world.y, mods }, css, () => this.event({ op: "double", x: world.x, y: world.y, mods })).then((r) => {
      if (r?.action === "properties") void this.properties();
    });
  }

  /** The left drag passed the threshold: eeschema's selection tool decides what it does. */
  async dragStart(_world: Point, e: PointerEvent): Promise<DragMode> {
    // The drag began after the long click's time: the long click takes the press
    const long = this.longPress.due(e);
    if (long) {
      const done = long();
      this.pressAt = null;
      await done;
      return "none";
    }
    this.longPress.stop();
    const at = this.pressAt;
    this.pressAt = null;
    if (!at || at.consumed || this.moving || this.placing || this.drawPins) return "none";
    const start = at.world;
    const mods = modsOf(e);
    const r = await this.step({ kind: "click", x: start.x, y: start.y, mods }, at.css, () => this.event({ op: "dragStart", x: start.x, y: start.y, mods }));
    if (!r || r.pending) return "none";
    if (r.action === "area") {
      this.areaMoves = new MoveQueue(async (p) => this.publish(await this.event({ op: "areaMove", x: p.x, y: p.y })));
      return "box";
    }
    if ((r.action === "move" || r.action === "drag") && this.d.editable()) {
      void this.beginMove(start, "drag");
      return "item";
    }
    return "none";
  }

  dragMove(world: Point) {
    this.moved(world);
  }

  async dragEnd(world: Point) {
    if (this.moving?.kind !== "drag") return;
    this.moved(world);
    await this.finishMove();
  }

  boxMove(_from: Point, to: Point) {
    this.areaMoves?.push({ x: to.x, y: to.y });
  }

  async boxEnd(_from: Point, to: Point) {
    const moves = this.areaMoves;
    this.areaMoves = null;
    if (moves) {
      moves.clear();
      await moves.flush();
    }
    this.publish(await this.event({ op: "areaEnd", x: to.x, y: to.y }));
  }

  autoPan() {
    return !!(this.moving || this.placing || this.areaMoves);
  }

  // ---- Moves

  /** The selection, or the item at @a at, follows the pointer (KiCad's Move). */
  async beginMove(at: Point, kind: "key" | "drag", pick: { choice?: string; more?: boolean } = {}): Promise<boolean> {
    if (this.moving || this.placing || !this.d.editable()) return false;
    let resolveBegan!: (ok: boolean) => void;
    const began = new Promise<boolean>((r) => (resolveBegan = r));
    const moves = new MoveQueue(async (p) => {
      if (await began) this.d.client.notify("sharedcopper.symtool.v1.Follow", { op: "moveTo", x: p.x, y: p.y, snap: !(this.heldMods & 1) });
    });
    const move = { kind, moves, began, from: at, ending: false };
    this.moving = move;
    let reply: SymToolReply | null = null;
    await this.d.session!.beginDrag(async () => {
      reply = await this.event({ op: "moveBegin", x: at.x, y: at.y, ...pick });
      if (reply.ok) this.publish(reply);
      return reply;
    });
    const { ok, pending } = reply! as SymToolReply;
    if (!ok && this.moving === move) this.moving = null;
    resolveBegan(ok);
    // (M over empty space does nothing, as in KiCad)
    if (!ok && pending) this.clarify(pending, this.css(at), !!pick.more, (choice, more) => void this.beginMove(this.pointer, "key", { choice, more }));
    return ok;
  }

  /** Drop the moving items where they are; KiCad may ask first (a pin dropped on another unit's). */
  async finishMove() {
    const m = this.moving;
    if (!m || m.ending) return;
    m.ending = true;
    await m.moves.flush();
    if (!(await m.began)) return;
    let r = await this.endMove(false);
    if (r.question) {
      if (await this.askAnyway(r.question)) r = await this.endMove(true);
      else {
        // The move goes on, until a click
        m.kind = "key";
        m.ending = false;
        return;
      }
    }
    this.moving = null;
    this.d.onMoving(m.from, null);
    this.report(r);
    this.publish(r);
  }

  private async endMove(anyway: boolean): Promise<SymToolReply> {
    let r!: SymToolReply & EditResult;
    await this.d.session!.endDrag(async () => (r = await this.d.client.request("sharedcopper.symtool.v1.Edit", { op: "moveEnd", anyway })));
    return r;
  }

  async cancelMove() {
    const m = this.moving;
    if (!m) return;
    this.moving = null;
    this.d.onMoving(m.from, null);
    m.moves.clear();
    await m.moves.flush();
    if (!(await m.began)) return;
    await this.d.session!.endDrag(async () => {
      this.publish(await this.event({ op: "moveCancel" }));
      return {} as Record<string, never>;
    });
  }

  // ---- New pins (KiCad's Draw Pins: the pin's properties, then a click for its place)

  /** The tool on or off; @a now: ask for a pin right away. */
  async setDrawPins(on: boolean, now = false) {
    if (on && !this.d.pinsEditable()) return;
    if (!on) await this.cancelPlacing();
    if (this.drawPins !== on) {
      this.drawPins = on;
      this.d.onDrawPins(on);
      this.d.status(on ? "Click where a new pin goes. Esc ends the tool." : "Ready");
    }
    if (on && now) await this.newPin();
  }

  private async newPin() {
    if (this.placing || this.moving || this.asking) return;
    this.asking = true;
    const at = this.pointer;
    let values: Partial<SymPin> | null = null;
    try {
      const r = await this.event({ op: "newPin", x: at.x, y: at.y });
      if (!r.ok) return this.d.status(r.error ?? "Pins can't be added here.");
      values = await this.d.pinDialog(r, true);
    } finally {
      this.asking = false;
    }
    // (Someone may have made the library read-only meanwhile)
    if (!values || !this.drawPins) return;
    const r = await this.event({ op: "placeBegin", x: this.pointer.x, y: this.pointer.y, values });
    if (!r.ok) return this.d.status(r.error ?? "The pin couldn't be added.");
    this.publish(r);
    this.placing = {
      ending: false,
      moves: new MoveQueue(async (p) => {
        this.d.client.notify("sharedcopper.symtool.v1.Follow", { op: "placeTo", x: p.x, y: p.y, snap: !(this.heldMods & 1) });
      }),
    };
    this.d.status("Click to place the pin. R rotates it; Esc cancels.");
  }

  private async finishPlacing() {
    const p = this.placing;
    if (!p || p.ending) return;
    p.ending = true;
    await p.moves.flush();
    let r = await this.edit({ op: "placeEnd" });
    if (r?.question && (await this.askAnyway(r.question))) r = await this.edit({ op: "placeEnd", anyway: true });
    if (!r || r.question) {
      p.ending = false;
      return;
    }
    this.placing = null;
    if (r.ok) this.d.status("Click where the next pin goes. Esc ends the tool.");
  }

  private async cancelPlacing() {
    const p = this.placing;
    if (!p) return;
    this.placing = null;
    p.moves.clear();
    await p.moves.flush();
    this.publish(await this.event({ op: "placeCancel" }));
  }

  // ---- Edits

  /** One edit through the session, and the selection after it. */
  async edit(e: SymEditEvent): Promise<(SymToolReply & EditResult) | null> {
    if (!this.d.session || !this.d.editable()) return null;
    const r = await this.d.session.edit(() => this.d.client.request("sharedcopper.symtool.v1.Edit", e));
    this.publish(r);
    this.report(r);
    return r;
  }

  /** An edit of the selection, or (over the canvas) of the item under the pointer; KiCad may ask which, or whether. */
  async act(e: SymEditEvent, answer: Answer = {}): Promise<void> {
    const at = this.pointer;
    // With the pointer elsewhere there is no item under it
    if (!this.selection.length && !this.over && e.op !== "repeat" && !answer.choice) return;
    const r = await this.edit({ ...e, ...(e.op === "repeat" ? {} : { x: at.x, y: at.y }), ...answer } as SymEditEvent);
    if (r?.pending) this.clarify(r.pending, this.css(at), !!answer.more, (choice, more) => void this.act(e, { choice, more }));
    else if (r?.question && (await this.askAnyway(r.question))) await this.act(e, { anyway: true });
  }

  /** What KiCad said about an edit. */
  private report(r: SymToolReply) {
    if (r.message) this.d.status(r.message);
    else if (!r.ok && r.error && !r.question && !r.pending) this.d.status(r.error);
  }

  /** The selected item's properties (E, a double click). */
  async properties() {
    if (this.selection.length !== 1) return;
    const kiid = this.selection[0];
    const r = await this.event({ op: "pin", kiid });
    if (!r.ok) return this.d.onProperties(kiid);
    const values = await this.d.pinDialog(r, false);
    if (values && Object.keys(values).length) await this.edit({ op: "setPin", kiid, values });
  }

  /** KiCad's question about a pin where another unit has one. */
  private async askAnyway(question: string): Promise<boolean> {
    const shell = new DialogShell("pin-occupied", "Position Occupied", "Place Pin Anyway", async () => true);
    // (KiCad's words have the unit's number)
    const words = question.replace(/\bin unit (\d+)/, (_, unit: string) => `in ${this.d.unitName(Number(unit))}`);
    for (const text of words.split("\n").filter(Boolean)) shell.body.append(Object.assign(document.createElement("p"), { className: "lib-confirm", textContent: text }));
    shell.body.append(Object.assign(document.createElement("p"), { className: "lib-limits", textContent: "Turn off Sync Pins to edit one unit's pins alone." }));
    shell.dialog.addEventListener("close", () => shell.dialog.remove());
    const closed = shell.closed();
    shell.open();
    return (await closed) === "ok";
  }

  // ---- Keyboard (KiCad's keys)

  /** A key while no dialog or entry has the keyboard; true if taken. */
  key(e: KeyboardEvent): boolean {
    const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey;
    const k = e.key.toLowerCase();
    if (e.key === "Escape") {
      if (this.moving) void this.cancelMove();
      else if (this.placing) void this.cancelPlacing().then(() => this.d.status("Click where a new pin goes. Esc ends the tool."));
      else if (this.drawPins) void this.setDrawPins(false);
      else if (this.selection.length) void this.cancel();
      else return false;
      return true;
    }
    const at = { x: this.pointer.x, y: this.pointer.y };
    const turn: SymEditEvent | null =
      ctrl || e.altKey ? null : k === "r" ? { op: "rotate", clockwise: e.shiftKey } : k === "x" || k === "y" ? { op: "mirror", vertical: k === "y" } : null;
    if (this.moving || this.placing) {
      // What follows the pointer turns, and goes on from there
      const began = this.moving?.began ?? Promise.resolve(true);
      if (turn) void began.then(async (ok) => ok && this.publish(await this.event({ ...turn, ...at })));
      // (No undo of what's under way: Esc)
      return !!turn || (ctrl && (k === "z" || k === "y"));
    }
    if (ctrl || !this.d.editable()) return false;
    // By the key's code: Option+S types "ß" on a Mac
    if (e.altKey) {
      if (e.shiftKey || e.code !== "KeyS") return false;
      void this.act({ op: "swap" });
      return true;
    }
    if (turn) void this.act(turn);
    else if (e.shiftKey) return false;
    else if (k === "m") void ((this.selection.length || this.over) && this.beginMove(this.pointer, "key"));
    else if (k === "e") void this.propertiesHere();
    else if (k === "p") void this.setDrawPins(true, this.over);
    else if (k === "insert") void this.act({ op: "repeat" });
    else if (k === "delete") void this.act({ op: "delete" });
    else return false;
    return true;
  }

  /** E: the selected item's properties, or those of the item under the pointer. */
  private async propertiesHere() {
    if (!this.selection.length && this.over) {
      const { x, y } = this.pointer;
      const r = await this.step({ kind: "click", x, y, mods: 0 }, this.css(this.pointer), () => this.event({ op: "click", x, y, mods: 0 }));
      if (!r || r.pending) return;
    }
    await this.properties();
  }

  /** Esc with nothing under way: clear the selection. */
  async cancel() {
    this.menu.cancel();
    this.publish(await this.event({ op: "cancel" }));
  }

  async select(kiids: string[]) {
    this.publish(await this.event({ op: "set", kiids }));
  }

  /** The symbol changed, or another is shown: the selection as it is now. */
  async refresh() {
    if (!this.d.editable() || (this.drawPins && !this.d.pinsEditable())) {
      if (this.moving) await this.cancelMove();
      await this.setDrawPins(false);
    }
    const r = await this.event({ op: "configure" });
    this.d.onSettings(r);
    this.publish(r);
  }

  /** KiCad's Synchronized Pins Mode. */
  async syncPins(on: boolean) {
    this.d.onSettings(await this.event({ op: "configure", syncPins: on }));
  }

  // ---- Internals

  private css(at: Point) {
    return this.d.view.worldToCss(at.x, at.y) ?? { x: 0, y: 0 };
  }

  private publish(r: SymToolReply) {
    if (!r.selection) return;
    this.selection = r.selection;
    this.boxes = r.boxes ?? [];
    this.d.onSelection(r);
  }

  /** One selection step; the clarification menu replays it with the user's choice. */
  private async step(replay: Omit<SchSelectionChoice, "choice" | "more">, css: Point, request: () => Promise<SymToolReply>): Promise<SymToolReply | null> {
    const r = await request();
    if (!r.ok) {
      this.d.status(r.error ?? "That didn't work.");
      return null;
    }
    if (r.pending) this.showMenu(r.pending, replay, css, false);
    else this.publish(r);
    return r;
  }

  private showMenu(pending: NonNullable<SymToolReply["pending"]>, replay: Omit<SchSelectionChoice, "choice" | "more">, at: Point, more: boolean) {
    this.clarify(pending, at, more, async (choice, showMore) => {
      const r = await this.event({ op: "choose", ...replay, choice, more: showMore });
      if (r.pending) return this.showMenu(r.pending, replay, at, true);
      this.publish(r);
      if (r.action === "properties") await this.properties();
    });
  }

  /** eeschema's clarification menu; @a choose gets a candidate's KIID, "all", or "" with more for the full list. */
  private clarify(pending: NonNullable<SymToolReply["pending"]>, at: Point, more: boolean, choose: (choice: string, more: boolean) => void) {
    const items: MenuItem[] = pending.candidates.map((c, i) => ({ id: c.kiid, label: c.text, key: i < 9 ? String(i + 1) : undefined }));
    items.push("separator", { id: "all", label: "Select All", key: "A" });
    if (pending.more && !more) items.push({ id: "more", label: "Show More Choices…", key: "M" });
    this.menu.open({ at, label: "Clarify selection", items, onChoose: (id) => choose(id === "more" ? "" : id, more || id === "more") });
  }

  private async longClick(at: { world: Point; css: Point; consumed: boolean }) {
    if (this.pressAt !== at) return;
    // Once the timer has fired, the release is not a click
    at.consumed = true;
    const mods = this.heldMods;
    const { x, y } = at.world;
    await this.step({ kind: "disambiguate", x, y, mods }, at.css, () => this.event({ op: "disambiguate", x, y, mods }));
  }
}
