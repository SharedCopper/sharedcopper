// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The schematic's drawing toolbar (eeschema's right-hand toolbar, as a row over the canvas): one
// button per tool (the shapes share one), the active one pressed, each named in a tooltip with its key. While a tool is
// active a hint line under it says what a click does and offers what the keys do (Finish, Undo
// Segment, Cancel), with the line mode as a segmented control and the arc's mode as a menu: that is the phone's way to
// them.

import { ARC_MODES } from "../collab/arc-modes";
import { Segmented } from "../collab/controls";
import { PopupMenu } from "../collab/menu";
import { polygonHints, SHAPE_HINTS, stepHint, type Hints } from "../collab/shape-hints";
import { LASSO_HINT } from "../collab/tools";
import { DELETE_HINT } from "../collab/delete-items";
import { ToolBar, type BarTool } from "../collab/tool-bar";
import { badgeClass } from "../collab/auto-check";
import { iconSvg, type IconName } from "../icons";
import { commandTip } from "../keys/controls";
import { commandIn } from "../keys/keys";
import type { PcbArcMode, SchDrawResult, SchDrawToolName, SchMoveKind } from "../protocol";
import { DRAW_TOOLS, isChain, isShape, type SchematicDrawing } from "./drawing";
import type { SchematicTools } from "./tools";
import { tapText } from "../fingers";

/** (The other tools' icons have the tool's name.) */
const toolIcon = (tool: SchDrawToolName): IconName => (tool === "" ? "select" : tool === "lines" ? "line" : tool);

/** The toolbar's: "lasso" is the selection tool too, and deleting items takes the clicks from it. */
type BarToolName = SchDrawToolName | "lasso" | "deleteItems";

const barTool = (tool: SchDrawToolName): BarTool<BarToolName> => ({ ...DRAW_TOOLS.find((t) => t.tool === tool)!, icon: toolIcon(tool) });
const SHAPES: SchDrawToolName[] = ["rectangle", "circle", "ellipse", "arc", "ellipseArc", "bezier", "polygon"];

const GROUPS = [
  [barTool(""), { tool: "lasso" as const, label: "Lasso Select", icon: "lasso" as const }],
  (["wire", "bus", "busEntry", "noConnect", "junction"] as const).map(barTool),
  (["label", "globalLabel", "hierLabel", "classLabel", "ruleArea"] as const).map(barTool),
  (["text", "textBox", "table"] as const).map(barTool),
  [barTool("lines"), { label: "Shapes", of: SHAPES.map(barTool) }, barTool("image")],
  (["symbol", "power", "sheet"] as const).map(barTool),
  [{ tool: "deleteItems" as const, label: "Delete Items", icon: "eraser" as const }],
];

/** The edit actions a group starts with: a line before each. */
const EDIT_GROUPS: ReadonlySet<string> = new Set(["annotate", "updatePcb", "assignFootprints", "find", "plot"]);

/** Drawn in steps, of which KiCad takes back the last one. */
const STEPS: ReadonlySet<SchDrawToolName> = new Set(["arc", "ellipseArc", "bezier"]);

const HINTS: Partial<Record<SchDrawToolName, Hints>> = {
  wire: ["Click to start a wire", "Click to add a corner; to finish, double-click[, press {sch.finish},] or click a pin, wire, or label"],
  bus: ["Click to start a bus", "Click to add a corner; to finish, double-click[, press {sch.finish},] or click a bus"],
  lines: ["Click to start a line", "Click to add a corner; double-click[ or press {sch.finish}] to finish"],
  busEntry: ["Click to place a bus entry[ ({sch.rotateCcw} rotates, {sch.mirrorH} and {sch.mirrorV} mirror)]", ""],
  noConnect: ["Click a pin to flag it as not connected (click again to remove)", ""],
  junction: ["Click where wires or pins meet to place a junction", ""],
  label: ["Click to add a label", "Click to place[ ({sch.rotateCcw} rotates)]"],
  globalLabel: ["Click to add a global label", "Click to place[ ({sch.rotateCcw} rotates)]"],
  hierLabel: ["Click to add a hierarchical label", "Click to place[ ({sch.rotateCcw} rotates)]"],
  classLabel: ["Click to add a net class directive", "Click to place[ ({sch.rotateCcw} rotates)]"],
  text: ["Click to add text", "Click to place[ ({sch.rotateCcw} rotates)]"],
  symbol: ["Click to choose a symbol", "Click to place[ ({sch.rotateCcw} rotates, {sch.mirrorH} and {sch.mirrorV} mirror)]"],
  power: ["Click to choose a power symbol", "Click to place[ ({sch.rotateCcw} rotates, {sch.mirrorH} and {sch.mirrorV} mirror)]"],
  sheet: ["Click to place the first corner", "Click to place the opposite corner"],
  ruleArea: ["Click to place the first corner", "Click to add a corner; double-click[, press {sch.finish},] or click the first corner to finish"],
  table: ["Click a corner", "Click the opposite corner, then fill in the table"],
  image: ["Click to choose an image file, or drop one on the sheet", "Click to place the image"],
  ...SHAPE_HINTS,
  polygon: polygonHints("sch.finish"),
};

/** What follows the pointer until a click, by a key or a menu command: its name and what the click does. */
const MOVES: Record<SchMoveKind | "place", [string, string]> = {
  move: ["Move", "Click to place; wires detach[ ({sch.rotateCcw} rotates, {sch.mirrorH} and {sch.mirrorV} mirror)]"],
  drag: ["Drag", "Click to place; wires stay connected[ ({sch.rotateCcw} rotates, {sch.mirrorH} and {sch.mirrorV} mirror)]"],
  place: ["Place", "Click to place[ ({sch.rotateCcw} rotates, {sch.mirrorH} and {sch.mirrorV} mirror)]"],
  break: ["Break", "Click to place the new corner"],
  slice: ["Slice", "Click to place the cut end"],
};


const EDIT_ICONS: Record<keyof EditActions, IconName> = {
  cut: "cut",
  copy: "copy",
  paste: "paste",
  duplicate: "duplicate",
  designBlock: "designBlock",
  importGraphics: "importGraphics",
  annotate: "annotate",
  syncPins: "syncPins",
  erc: "rulesCheck",
  updatePcb: "updatePcb",
  updateSch: "updateSch",
  assignFootprints: "footprint",
  fieldsTable: "table",
  decoupling: "decoupling",
  pinPlanner: "pins",
  changeSymbols: "changeSymbols",
  variants: "variants",
  setup: "sliders",
  pageSettings: "pageSettings",
  find: "search",
  netNav: "netNav",
  view: "eye",
  plot: "plot",
  netlist: "netlist",
};

export interface EditActions {
  cut(): void;
  copy(): void;
  paste(): void;
  duplicate(): void;
  designBlock(): void;
  importGraphics(): void;
  annotate(): void;
  syncPins(): void;
  erc(): void;
  updatePcb(): void;
  updateSch(): void;
  assignFootprints(): void;
  fieldsTable(): void;
  decoupling(): void;
  pinPlanner(): void;
  changeSymbols(): void;
  variants(): void;
  setup(): void;
  pageSettings(): void;
  find(): void;
  netNav(): void;
  /** The View menu, at @a button. */
  view(button: HTMLButtonElement): void;
  plot(): void;
  netlist(): void;
}

/**
 * eeschema's edit actions next to the drawing tools (its top toolbar's): Cut, Copy, Paste and
 * Duplicate (with their keys), Place Design Block, Annotate Schematic and Sync Sheet Pins. The phone's way to them.
 */
export class EditBar {
  readonly el: HTMLDivElement;

  constructor(bar: HTMLElement, tipHost: HTMLElement, actions: EditActions) {
    this.el = document.createElement("div");
    this.el.className = "edit-actions";
    this.el.setAttribute("role", "group");
    this.el.setAttribute("aria-label", "Edit");
    const items: [keyof EditActions, string][] = [
      ["cut", "Cut"],
      ["copy", "Copy"],
      ["paste", "Paste"],
      ["duplicate", "Duplicate"],
      ["designBlock", "Place Design Block"],
      ["importGraphics", "Import Graphics"],
      ["annotate", "Annotate Schematic"],
      ["syncPins", "Sync Sheet Pins"],
      ["erc", "Electrical Rules Checker"],
      ["updatePcb", "Update PCB from Schematic"],
      ["updateSch", "Update Schematic from PCB"],
      ["assignFootprints", "Assign Footprints"],
      ["fieldsTable", "Symbol Fields Table"],
      ["decoupling", "Placement Links"],
      ["pinPlanner", "Pin Planner"],
      ["changeSymbols", "Update Symbols from Library"],
      ["variants", "Design Variants"],
      ["setup", "Schematic Setup"],
      ["pageSettings", "Page Settings"],
      ["find", "Find and Replace"],
      ["netNav", "Net Navigator"],
      ["view", "View"],
      ["plot", "Plot"],
      ["netlist", "Export Netlist"],
    ];
    for (const [id, label] of items) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "icon-btn draw-btn";
      b.dataset.action = id;
      b.classList.toggle("group-start", EDIT_GROUPS.has(id));
      b.setAttribute("aria-label", label);
      b.innerHTML = iconSvg(EDIT_ICONS[id]);
      // A paste from here starts where the pointer last was on the canvas and follows it from there
      b.addEventListener("click", () => actions[id](b));
      if (id === "view") b.setAttribute("aria-haspopup", "menu");
      commandTip(b, label, commandIn("sch", id), tipHost);
      this.el.append(b);
    }
    bar.append(this.el);
  }

  /** Whether what the button @a id shows is on. */
  press(id: keyof EditActions, on: boolean) {
    this.el.querySelector(`[data-action="${id}"]`)!.setAttribute("aria-pressed", String(on));
  }

  /** ERC's count on its button, as the DRC button has (null: no result yet). */
  violations(count: number | null, stale: boolean, auto: boolean) {
    const b = this.el.querySelector('[data-action="erc"]')!;
    let badge = b.querySelector(".drc-badge");
    if (count === null) return badge?.remove();
    if (!badge) b.append((badge = document.createElement("span")));
    badge.className = badgeClass(count, stale, auto, "corner");
    badge.textContent = count > 99 ? "99+" : String(count);
    b.setAttribute("aria-description", `${count} violation${count === 1 ? "" : "s"}${stale ? ", outdated" : ""}`);
  }
}

export class DrawingBar {
  private readonly bar: ToolBar<BarToolName>;
  private readonly drawing: SchematicDrawing;
  private readonly menu = new PopupMenu(document.body);
  private readonly hintText: HTMLSpanElement;
  private readonly actions: HTMLDivElement;
  private readonly finish: HTMLButtonElement;
  private readonly undoSegment: HTMLButtonElement;
  private readonly cancel: HTMLButtonElement;
  private readonly lineMode: Segmented<"free" | "90" | "45">;
  private readonly arcMode: HTMLButtonElement;
  private readonly direction: HTMLButtonElement;

  constructor(
    private readonly tools: SchematicTools,
    bar: HTMLElement,
    private readonly hint: HTMLElement,
    tipHost: HTMLElement,
  ) {
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Draw");
    const drawing = (this.drawing = tools.drawing);
    this.bar = new ToolBar<BarToolName>(bar, "sch", GROUPS, tipHost, (tool) => {
      if (tool === "deleteItems") return void tools.toggleDeleting();
      if (tools.deleting) tools.picker?.cancel();
      if (!tool || tool === "lasso") tools.lasso = !!tool;
      void drawing.setTool(tool === "lasso" ? "" : tool);
    });

    this.hintText = document.createElement("span");
    this.hintText.className = "draw-hint-text";
    this.actions = document.createElement("div");
    this.actions.className = "draw-hint-actions";
    const action = (label: string, run: () => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.addEventListener("click", run);
      return b;
    };
    this.finish = action("Finish", () => void this.drawing.finish());
    this.undoSegment = action("Undo Segment", () => void this.drawing.undoSegment());
    this.cancel = action("Cancel", () => {
      if (tools.moving) return void tools.cancelMove();
      if (drawing.state.tool) return void drawing.cancel();
      if (tools.deleting) return tools.picker?.cancel();
      tools.lasso = false;
      this.sync();
    });
    this.arcMode = action("", () => this.openArcModes());
    this.arcMode.setAttribute("aria-haspopup", "menu");
    this.arcMode.className = "props-menu-btn";
    this.direction = action("Switch Direction", () => void this.drawing.switchPosture());
    this.lineMode = new Segmented<"free" | "90" | "45">(
      "Line mode",
      [
        ["free", "Free"],
        ["90", "90°"],
        ["45", "45°"],
      ],
      "90",
      (m) => void this.drawing.setLineMode(m),
    );
    this.lineMode.el.classList.add("compact");
    this.actions.append(this.lineMode.el, this.arcMode, this.direction, this.undoSegment, this.finish, this.cancel);
    this.hint.append(this.hintText, this.actions);
    this.hint.hidden = true;
    this.sync(drawing.state);
  }

  /** Esc with nothing selected or begun ends the lasso, as it ends the other tools; whether it did. */
  leaveLasso() {
    const { tools } = this;
    const s = this.drawing.state;
    if (!tools.lasso || tools.selection.length || tools.group || tools.moving || s.tool || s.pin || s.unfolding) return false;
    tools.lasso = false;
    this.sync();
    return true;
  }

  /** The drawing tools' state changed, or what follows the pointer. */
  sync(s: SchDrawResult = this.drawing.state) {
    this.bar.sync(s.tool || (this.tools.deleting ? "deleteItems" : this.tools.lasso ? "lasso" : ""));
    const { moving, holding } = this.tools;
    const only = (text: string, cancel: string) => {
      this.hint.hidden = false;
      this.hintText.textContent = tapText(text);
      for (const el of this.actions.children as HTMLCollectionOf<HTMLElement>) el.hidden = el !== this.cancel;
      this.cancel.textContent = cancel;
    };
    if (holding && moving?.kind === "key") return only(MOVES[moving.what].join(": "), "Cancel");
    if (s.unfolding) return only("Unfold Bus: Click to place the label[ ({sch.rotateCcw} rotates)], then draw its wire", "Cancel");
    if (s.pin) return only(`Sheet Pin: Click along the sheet's edge to place ${s.pin}`, "Done");
    if (this.tools.deleting) return only(DELETE_HINT, "Done");
    if (!s.tool && this.tools.lasso) return only(LASSO_HINT, "Done");
    if (s.tool !== "arc" && this.menu.isOpen) this.menu.cancel();
    this.lineMode.set(s.lineMode);
    const lines = isChain(s.tool);
    this.hint.hidden = !s.tool;
    const arc = s.tool === "arc";
    const shape = isShape(s.tool);
    const [idle, busy] = HINTS[s.tool] ?? ["", ""];
    const click = stepHint(s.tool, { busy: s.drawing, step: s.step, arcMode: s.arcMode }) ?? ((s.drawing || s.placing) && busy ? busy : idle);
    const name = DRAW_TOOLS.find((t) => t.tool === s.tool)?.label ?? "";
    const { list } = this.drawing;
    const which = list && s.placing ? ` (${list.at + 1} of ${list.all.length})` : "";
    this.hintText.textContent = s.tool ? tapText(`${name}${which}: ${click}`) : "";
    this.lineMode.el.hidden = !lines;
    this.arcMode.hidden = !arc;
    this.arcMode.textContent = `Mode: ${ARC_MODES.find((m) => m.mode === s.arcMode)?.label ?? ""}`;
    this.direction.hidden = !(arc && s.drawing);
    this.finish.hidden = !(s.drawing && (!shape || s.tool === "polygon"));
    this.undoSegment.hidden = !(s.drawing && (!shape || STEPS.has(s.tool)));
    this.undoSegment.textContent = shape ? "Delete Last Point" : "Undo Segment";
    this.cancel.hidden = false;
    this.cancel.textContent = s.drawing || s.placing ? "Cancel" : "Done";
  }

  private openArcModes() {
    const r = this.arcMode.getBoundingClientRect();
    const now = this.drawing.state.arcMode;
    this.menu.open({
      at: { x: r.left, y: r.top },
      above: true,
      label: "Arc mode",
      returnFocus: this.arcMode,
      items: ARC_MODES.map((m) => ({ id: m.mode, label: m.label, checked: m.mode === now })),
      onChoose: (id) => void this.drawing.setArcMode(id as PcbArcMode),
    });
  }
}
