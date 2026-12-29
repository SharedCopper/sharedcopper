// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's placement dialogs on KiCad's code in the core (core-harness/src/placement.h, KiCad patch
// 0035): Move Exactly (Shift+M; Ctrl+M too), Position Relative To (Shift+P), Set Offset Between Points and Create Array
// (Ctrl+T).
// Each takes the items KiCad's tool would (select.v1.ForAction with the tool's client filter) and
// applies as one commit: one op group, one undo step. Polar entries are converted with KiCad's own
// functions (edit.v1.Polar). As in pcbnew, each dialog remembers its last entries for the session.
// No native selects (segmented controls), no tooltips, no alert/confirm: questions are asked inline.

import type { CoreClient } from "../client";
import type { ArrayRequest, EditResult, OffsetEntry, RelativeReference, RotationAnchor } from "../protocol";
import type { CursorReadout } from "../coords";
import { Entry, fieldset, row, Segmented, Switch } from "./controls";
import type { Picked, PickLine } from "./point-picker";
import type { CollabSession } from "./session";
import type { SelectMoveTool } from "./tools";
import { DialogShell } from "./dialog-shell";

type Point = { x: number; y: number };

export interface PlacementDialogDeps {
  client: CoreClient;
  session: CollabSession;
  tool: SelectMoveTool;
  coords: CursorReadout;
  status(text: string): void;
  /** Let the user click an item or a point on the canvas (Esc cancels). */
  pick(kind: "item" | "point", prompt: string, line?: PickLine): Promise<Picked>;
}

/** Polar <-> Cartesian with KiCad's own functions (DIALOG_MOVE_EXACT::ToPolarDeg, FromPolar). */
async function toPolar(client: CoreClient, x: number, y: number) {
  const r = await client.request("sharedcopper.edit.v1.Polar", { toPolar: [x, y] });
  return { r: r.r ?? 0, angle: r.angle ?? 0 };
}

async function fromPolar(client: CoreClient, r: number, angle: number) {
  const v = await client.request("sharedcopper.edit.v1.Polar", { fromPolar: [r, angle] });
  return { x: v.x ?? 0, y: v.y ?? 0 };
}

/**
 * Two entries that read either X/Y lengths or a distance and an angle (the dialogs' "Use polar
 * coordinates"), switching with KiCad's conversion.
 */
class OffsetEntries {
  readonly a: Entry;
  readonly b: Entry;
  readonly polarSwitch: Switch;

  constructor(
    private readonly client: CoreClient,
    private readonly labels: { x: string; y: string },
    state: { polar: boolean; x: number; y: number },
    resets?: { a: () => void; b: () => void },
  ) {
    this.a = new Entry(labels.x, "length", state.x, resets ? { reset: { label: `Reset ${labels.x.toLowerCase()}`, run: resets.a } } : {});
    this.b = new Entry(labels.y, "length", state.y, resets ? { reset: { label: `Reset ${labels.y.toLowerCase()}`, run: resets.b } } : {});
    this.polarSwitch = new Switch("Use polar coordinates", false, (on) => void this.switchTo(on));
    if (state.polar) {
      this.polarSwitch.set(true);
      this.relabel(true);
    }
  }

  get polar() {
    return this.polarSwitch.get();
  }

  private relabel(polar: boolean) {
    this.a.setLabel(polar ? "Distance" : this.labels.x);
    this.b.setLabel(polar ? "Angle" : this.labels.y);
    this.b.setKind(polar ? "angle" : "length");
  }

  /** DIALOG_MOVE_EXACT::OnPolarChanged: convert what is entered to the other form. */
  private async switchTo(polar: boolean) {
    const a = this.a.value(), b = this.b.value();
    if (a === null || b === null) {
      this.relabel(polar);
      return;
    }
    // Convert first, then relabel and fill in together: nothing typed meanwhile is overwritten
    this.a.disabled = this.b.disabled = true;
    try {
      const v = polar ? await toPolar(this.client, a, b) : await fromPolar(this.client, a, b);
      this.relabel(polar);
      this.a.setValue("r" in v ? v.r : v.x);
      this.b.setValue("r" in v ? v.angle : v.y);
    } finally {
      this.a.disabled = this.b.disabled = false;
    }
  }

  /** Fill in a Cartesian offset (shown in the current form). */
  async show(x: number, y: number) {
    if (this.polar) {
      const p = await toPolar(this.client, x, y);
      this.a.setValue(p.r);
      this.b.setValue(p.angle);
    } else {
      this.a.setValue(x);
      this.b.setValue(y);
    }
  }

  /** The entry for a request, or null (an entry is not a number). */
  read(): OffsetEntry | null {
    const a = this.a.value(), b = this.b.value();
    if (a === null || b === null) return null;
    return this.polar ? { polar: true, r: a, angle: b } : { dx: a, dy: b };
  }

  state() {
    return { polar: this.polar, x: this.a.value() ?? 0, y: this.b.value() ?? 0 };
  }
}

// ---- Move Exactly

/** The dialog's last entries (pcbnew's DIALOG_SHIM keeps them for the session). */
const moveState = { polar: false, x: 0, y: 0, rotation: 0, anchor: "first" as "first" | "localOrigin" | "auxOrigin" };

export class MoveExactDialog {
  private readonly shell: DialogShell;
  private readonly offset: OffsetEntries;
  private readonly rotation: Entry;
  private readonly anchor: Segmented<"first" | "localOrigin" | "auxOrigin">;
  private items: string[] = [];
  private hover = false;
  private first: RotationAnchor = "item";

  constructor(private readonly deps: PlacementDialogDeps) {
    this.shell = new DialogShell("move-exact-dialog", "Move Exactly", "Move", () => this.apply(), "placement");
    this.offset = new OffsetEntries(deps.client, { x: "Move X", y: "Move Y" }, moveState);
    this.rotation = new Entry("Rotate", "angle", moveState.rotation);
    this.anchor = new Segmented(
      "Rotation anchor",
      [
        ["first", "Item anchor"],
        ["localOrigin", "Local origin"],
        ["auxOrigin", "Drill/place origin"],
      ],
      moveState.anchor,
    );
    const anchorLabel = document.createElement("div");
    anchorLabel.className = "dlg-note";
    anchorLabel.textContent = "Rotate around";
    this.shell.body.append(
      fieldset("Move", row(this.offset.a.el, this.offset.b.el), this.offset.polarSwitch.el),
      fieldset("Rotation", this.rotation.el, anchorLabel, this.anchor.el),
    );
  }

  get dialog() {
    return this.shell.dialog;
  }

  /** Shift+M: what EDIT_TOOL::MoveExact takes from the selection. */
  async open() {
    const a = await this.deps.tool.forAction("moveExact");
    if (!a?.items?.length) return;
    this.items = a.items;
    this.hover = !!a.hover;
    // DIALOG_MOVE_EXACT's first anchor: the item's own for one item, the selection's center for more
    this.first = a.items.length > 1 ? "selection" : "item";
    this.anchor.label("first", a.items.length > 1 ? "Selection center" : "Item anchor");
    this.shell.open();
    if ((await this.shell.closed()) !== "ok") await this.deps.tool.endAction(this.hover);
  }

  private async apply() {
    const off = this.offset.read();
    const rotation = this.rotation.value();
    if (!off || rotation === null) {
      this.shell.error.textContent = "Enter numbers (lengths in mm, or with a unit: mil, in)";
      return false;
    }
    const choice = this.anchor.get();
    const anchor: RotationAnchor = choice === "first" ? this.first : choice;
    const { x, y } = this.deps.coords.localOrigin;
    const kiids = this.items;
    const r = await this.deps.session.edit(() =>
      this.deps.client.request("sharedcopper.edit.v1.MoveExact", { kiids, ...off, rotation, anchor, localOrigin: [x, y] }),
    );
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "Move refused";
      return false;
    }
    Object.assign(moveState, this.offset.state(), { rotation, anchor: choice });
    this.deps.status(`Moved ${kiids.length} item${kiids.length === 1 ? "" : "s"} exactly`);
    await this.deps.tool.endAction(this.hover);
    return true;
  }
}

// ---- Position Relative To

type RefKind = RelativeReference["kind"];

const relState = {
  polar: false,
  x: 0,
  y: 0,
  kind: "item" as RefKind,
  item: null as { kiid: string; text: string } | null,
  point: null as Point | null,
};

export class PositionRelativeDialog {
  private readonly shell: DialogShell;
  private readonly offset: OffsetEntries;
  private readonly kind: Segmented<RefKind>;
  private readonly refInfo: HTMLDivElement;
  private readonly pickBtn: HTMLButtonElement;
  private items: string[] = [];
  private hover = false;

  constructor(private readonly deps: PlacementDialogDeps) {
    this.shell = new DialogShell("position-relative-dialog", "Position Relative To", "Move", () => this.apply(), "placement");
    this.offset = new OffsetEntries(deps.client, { x: "Offset X", y: "Offset Y" }, relState, {
      a: () => void this.reset("a"),
      b: () => void this.reset("b"),
    });
    this.kind = new Segmented<RefKind>(
      "Reference",
      [
        ["item", "Item"],
        ["point", "Point"],
        ["localOrigin", "Local origin"],
        ["gridOrigin", "Grid origin"],
      ],
      relState.kind,
      (k) => {
        relState.kind = k;
        this.syncRef();
      },
    );
    this.refInfo = document.createElement("div");
    this.refInfo.className = "dlg-note";
    this.refInfo.setAttribute("aria-live", "polite");
    this.pickBtn = document.createElement("button");
    this.pickBtn.type = "button";
    this.pickBtn.addEventListener("click", () => void this.pick());
    this.shell.body.append(
      fieldset("Reference", this.kind.el, row(this.refInfo, this.pickBtn)),
      fieldset("Offset from the reference", row(this.offset.a.el, this.offset.b.el), this.offset.polarSwitch.el),
    );
  }

  get dialog() {
    return this.shell.dialog;
  }

  /** Shift+P: what POSITION_RELATIVE_TOOL takes from the selection. */
  async open() {
    const a = await this.deps.tool.forAction("positionRelative");
    if (!a?.items?.length) return;
    this.items = a.items;
    this.hover = !!a.hover;
    this.syncRef();
    this.shell.open();
    await this.waitClosed();
  }

  private async waitClosed() {
    const v = await this.shell.closed();
    if (v === "pick") return;
    if (v !== "ok") await this.deps.tool.endAction(this.hover);
  }

  private reference(): RelativeReference | null {
    switch (relState.kind) {
      case "item":
        return relState.item ? { kind: "item", kiid: relState.item.kiid } : null;
      case "point":
        return relState.point ? { kind: "point", ...relState.point } : null;
      case "localOrigin":
        return { kind: "localOrigin", ...this.deps.coords.localOrigin };
      case "gridOrigin":
        return { kind: "gridOrigin" };
    }
  }

  /** DIALOG_POSITION_RELATIVE::updateAnchorInfo. */
  private syncRef() {
    const k = relState.kind;
    const mm = (nm: number) => `${(nm / 1e6).toFixed(4)} mm`;
    this.pickBtn.hidden = k !== "item" && k !== "point";
    this.pickBtn.textContent = k === "item" ? "Select Item…" : "Select Point…";
    this.refInfo.textContent =
      k === "item"
        ? `Reference item: ${relState.item?.text ?? "<none selected>"}`
        : k === "point"
          ? relState.point
            ? `Reference location: selected point (${mm(relState.point.x)}, ${mm(relState.point.y)})`
            : "Reference location: <none selected>"
          : k === "localOrigin"
            ? "Reference location: local coordinates origin"
            : "Reference location: grid origin";
    this.shell.ok.disabled = !this.reference();
  }

  private async pick() {
    const kind = relState.kind === "point" ? "point" : "item";
    this.shell.dialog.close("pick");
    const p = await this.deps.pick(kind, kind === "item" ? "Click the reference item." : "Click the reference point.");
    if (p?.kind === "item") relState.item = { kiid: p.kiid, text: p.text };
    else if (p?.kind === "point") relState.point = { x: p.x, y: p.y };
    this.syncRef();
    this.shell.open();
    await this.waitClosed();
  }

  /** The reset buttons: the offset the selection has from the reference now. */
  private async reset(which: "a" | "b") {
    const reference = this.reference();
    if (!reference) return;
    const info = await this.deps.client.request("sharedcopper.edit.v1.PositionRelativeInfo", { kiids: this.items, reference });
    if (!info.ok) {
      this.shell.error.textContent = info.error ?? "";
      return;
    }
    const target = which === "a" ? this.offset.a : this.offset.b;
    if (this.offset.polar) target.setValue(which === "a" ? info.polar.r : info.polar.angle);
    else target.setValue(info.offset[which === "a" ? 0 : 1]);
  }

  private async apply() {
    const off = this.offset.read();
    const reference = this.reference();
    if (!off || !reference) {
      this.shell.error.textContent = !reference ? "Select a reference first" : "Enter numbers (lengths in mm, or with a unit: mil, in)";
      return false;
    }
    const kiids = this.items;
    const r = await this.deps.session.edit(() =>
      this.deps.client.request("sharedcopper.edit.v1.PositionRelative", { kiids, reference, ...off }),
    );
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "Move refused";
      return false;
    }
    Object.assign(relState, this.offset.state());
    this.deps.status(`Positioned ${kiids.length} item${kiids.length === 1 ? "" : "s"} relative to the reference`);
    await this.deps.tool.endAction(this.hover);
    return true;
  }
}

// ---- Set Offset Between Points

/** Both offsets are shown as distances from the second point (POSITION_RELATIVE_TOOL::InteractiveOffset). */
const offsetState = { polar: false };

export class SetOffsetDialog {
  private readonly shell: DialogShell;
  private readonly offset: OffsetEntries;
  private items: string[] = [];
  private hover = false;
  /** The offset the points have now. */
  private now: Point = { x: 0, y: 0 };

  constructor(private readonly deps: PlacementDialogDeps) {
    this.shell = new DialogShell("set-offset-dialog", "Set Offset Between Points", "Move", () => this.apply(), "placement");
    this.offset = new OffsetEntries(deps.client, { x: "Offset X", y: "Offset Y" }, { ...offsetState, x: 0, y: 0 });
    this.shell.body.append(
      note("Offset of the point on the selection from the reference point. The selection moves to match."),
      fieldset("Offset", row(this.offset.a.el, this.offset.b.el), this.offset.polarSwitch.el),
    );
  }

  /** The two points first: one that moves with the selection, and the one to measure from. */
  async open() {
    const a = await this.deps.tool.forAction("moveExact");
    if (!a?.items?.length) return;
    this.items = a.items;
    this.hover = !!a.hover;
    const p = await this.deps.pick("point", "Click the point on the selection to position.");
    const from = p && (await this.deps.pick("point", "Click the reference point to measure from.", { from: p }));
    if (p && from) {
      this.now = { x: p.x - from.x, y: p.y - from.y };
      await this.offset.show(this.now.x, this.now.y);
      this.shell.open();
      if ((await this.shell.closed()) === "ok") return;
    }
    await this.deps.tool.endAction(this.hover);
  }

  private async apply() {
    const entered = this.offset.read();
    if (!entered) {
      this.shell.error.textContent = "Enter numbers (lengths in mm, or with a unit: mil, in).";
      return false;
    }
    const { client, session, status, tool } = this.deps;
    const to = "dx" in entered ? { x: entered.dx, y: entered.dy } : await fromPolar(client, entered.r, entered.angle);
    const kiids = this.items;
    const r = await session.edit(() =>
      client.request("sharedcopper.edit.v1.MoveExact", { kiids, dx: to.x - this.now.x, dy: to.y - this.now.y, rotation: 0, anchor: "item", localOrigin: [0, 0] }),
    );
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "Could not move the selection.";
      return false;
    }
    offsetState.polar = this.offset.polar;
    status(`Moved ${kiids.length} item${kiids.length === 1 ? "" : "s"} to the new offset.`);
    await tool.endAction(this.hover);
    return true;
  }
}

// ---- Create Array

/** CREATE_ARRAY_DIALOG_ENTRIES: pcbnew's initial values, then the last entries for the session. */
const arrayState = {
  type: "grid" as "grid" | "circular",
  nx: 5,
  ny: 5,
  dx: 2_540_000,
  dy: 2_540_000,
  offsetX: 0,
  offsetY: 0,
  stagger: 1,
  staggerRows: true,
  centred: true,
  centerX: 0,
  centerY: 0,
  angle: 90,
  fullCircle: false,
  offsetAngle: 0,
  clockwise: true,
  count: 4,
  rotateItems: false,
  arrange: false,
  reannotate: true,
};

export class CreateArrayDialog {
  private readonly shell: DialogShell;
  private readonly type: Segmented<"grid" | "circular">;
  private readonly gridBox: HTMLElement;
  private readonly circBox: HTMLElement;
  private readonly e: Record<string, Entry> = {};
  private readonly staggerAxis: Segmented<"rows" | "columns">;
  private readonly position: Segmented<"inPlace" | "centred">;
  private readonly fullCircle: Switch;
  private readonly direction: Segmented<"cw" | "ccw">;
  private readonly rotateItems: Switch;
  private readonly source: Segmented<"duplicate" | "arrange">;
  private readonly annotation: Segmented<"keep" | "unique">;
  private readonly annotationBox: HTMLElement;
  private readonly confirm: HTMLDivElement;
  private items: string[] = [];
  private hover = false;
  private confirmed = false;

  constructor(private readonly deps: PlacementDialogDeps) {
    this.shell = new DialogShell("create-array-dialog", "Create Array", "Create", () => this.apply(), "placement");
    const s = arrayState;
    const entry = (key: string, label: string, kind: "length" | "angle" | "count", v: number) =>
      (this.e[key] = new Entry(label, kind, v));
    this.type = new Segmented(
      "Array type",
      [
        ["grid", "Grid Array"],
        ["circular", "Circular Array"],
      ],
      s.type,
      () => this.syncType(),
    );
    this.staggerAxis = new Segmented(
      "Stagger",
      [
        ["rows", "Rows"],
        ["columns", "Columns"],
      ],
      s.staggerRows ? "rows" : "columns",
    );
    this.position = new Segmented(
      "Grid position",
      [
        ["inPlace", "Source items remain in place"],
        ["centred", "Centre on source items"],
      ],
      s.centred ? "centred" : "inPlace",
    );
    this.gridBox = document.createElement("div");
    this.gridBox.className = "dlg-stack";
    this.gridBox.append(
      fieldset("Grid Array Size", row(entry("nx", "Horizontal count", "count", s.nx).el, entry("ny", "Vertical count", "count", s.ny).el)),
      fieldset(
        "Items Spacing",
        row(entry("dx", "Horizontal spacing", "length", s.dx).el, entry("dy", "Vertical spacing", "length", s.dy).el),
        row(entry("offsetX", "Horizontal offset", "length", s.offsetX).el, entry("offsetY", "Vertical offset", "length", s.offsetY).el),
      ),
      fieldset("Stagger Settings", row(entry("stagger", "Stagger", "count", s.stagger).el, this.staggerAxis.el), note("Values -1, 0 or 1 turn staggering off.")),
      fieldset("Grid Position", this.position.el),
    );

    this.fullCircle = new Switch("Full circle", s.fullCircle, () => this.syncCircle());
    this.direction = new Segmented(
      "Direction",
      [
        ["cw", "Clockwise"],
        ["ccw", "Anti-clockwise"],
      ],
      s.clockwise ? "cw" : "ccw",
    );
    this.rotateItems = new Switch("Rotate items", s.rotateItems);
    const pickItem = button("Select Item…", () => void this.pickCentre("item"));
    const pickPoint = button("Select Point…", () => void this.pickCentre("point"));
    this.circBox = document.createElement("div");
    this.circBox.className = "dlg-stack";
    this.circBox.append(
      fieldset("Center position", row(entry("centerX", "Center pos X", "length", s.centerX).el, entry("centerY", "Center pos Y", "length", s.centerY).el), row(pickItem, pickPoint)),
      fieldset(
        "Items",
        row(entry("count", "Item count", "count", s.count).el, entry("angle", "Angle between items", "angle", s.angle).el),
        this.fullCircle.el,
        row(entry("offsetAngle", "First item angle", "angle", s.offsetAngle).el, this.direction.el),
        this.rotateItems.el,
      ),
    );
    this.e.count.input.addEventListener("input", () => this.syncCircle());

    this.source = new Segmented(
      "Item source",
      [
        ["duplicate", "Duplicate selection"],
        ["arrange", "Arrange selection"],
      ],
      s.arrange ? "arrange" : "duplicate",
      () => this.syncSource(),
    );
    this.annotation = new Segmented(
      "Footprint annotation",
      [
        ["keep", "Keep existing reference designators"],
        ["unique", "Assign unique reference designators"],
      ],
      s.reannotate ? "unique" : "keep",
    );
    this.annotationBox = fieldset("Footprint Annotation", this.annotation.el);
    this.confirm = document.createElement("div");
    this.confirm.className = "dlg-confirm";
    this.confirm.hidden = true;
    this.confirm.setAttribute("role", "alert");

    this.shell.body.append(this.type.el, this.gridBox, this.circBox, fieldset("Item Source", this.source.el), this.annotationBox, this.confirm);
    this.syncType();
    this.syncCircle();
    this.syncSource();
    // Any change after a "would stack" question asks again
    this.shell.form.addEventListener("input", () => this.clearConfirm());
    this.shell.form.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest('[role="radio"], [role="switch"]')) this.clearConfirm();
    });
  }

  get dialog() {
    return this.shell.dialog;
  }

  /** Ctrl+T: what ARRAY_TOOL takes from the selection. */
  async open() {
    const a = await this.deps.tool.forAction("createArray");
    if (!a?.items?.length) return;
    this.items = a.items;
    this.hover = !!a.hover;
    this.clearConfirm();
    this.shell.open();
    await this.waitClosed();
  }

  private async waitClosed() {
    const v = await this.shell.closed();
    if (v === "pick") return;
    if (v !== "ok") await this.deps.tool.endAction(this.hover);
  }

  private syncType() {
    const grid = this.type.get() === "grid";
    this.gridBox.hidden = !grid;
    this.circBox.hidden = grid;
    this.clearConfirm();
  }

  /** calculateCircularArrayProperties(): a full circle shows the angle it divides into. */
  private syncCircle() {
    const full = this.fullCircle.get();
    this.e.angle.disabled = full;
    const n = this.e.count.value();
    if (full && n && n > 0) this.e.angle.setValue(360 / n);
  }

  /** In the board editor, the annotation choice is hidden when arranging (setControlEnablement). */
  private syncSource() {
    this.annotationBox.hidden = this.source.get() === "arrange";
  }

  private clearConfirm() {
    this.confirmed = false;
    this.confirm.hidden = true;
    this.shell.ok.textContent = "Create";
  }

  private async pickCentre(kind: "item" | "point") {
    this.shell.dialog.close("pick");
    const p = await this.deps.pick(kind, kind === "item" ? "Click an item to use as the array center." : "Click the center point.");
    if (p) {
      this.e.centerX.setValue(p.x);
      this.e.centerY.setValue(p.y);
    }
    this.shell.open();
    await this.waitClosed();
  }

  private request(): ArrayRequest | null {
    const v = (k: string) => this.e[k].value();
    const type = this.type.get();
    const base = { kiids: this.items, type, arrange: this.source.get() === "arrange", reannotate: this.annotation.get() === "unique" };
    if (type === "grid") {
      const vals = ["nx", "ny", "dx", "dy", "offsetX", "offsetY", "stagger"].map(v);
      if (vals.some((x) => x === null)) return null;
      const [nx, ny, dx, dy, offsetX, offsetY, stagger] = vals as number[];
      return { ...base, grid: { nx, ny, dx, dy, offsetX, offsetY, stagger, staggerRows: this.staggerAxis.get() === "rows", centred: this.position.get() === "centred" } };
    }
    const vals = ["centerX", "centerY", "angle", "offsetAngle", "count"].map(v);
    if (vals.some((x) => x === null)) return null;
    const [centerX, centerY, angle, offsetAngle, count] = vals as number[];
    return {
      ...base,
      circular: { centerX, centerY, angle, fullCircle: this.fullCircle.get(), offsetAngle, clockwise: this.direction.get() === "cw", count, rotateItems: this.rotateItems.get() },
    };
  }

  private async apply() {
    const req = this.request();
    if (!req) {
      this.shell.error.textContent = "Enter numbers (counts as whole numbers, lengths in mm or with a unit)";
      return false;
    }
    if (this.confirmed) req.confirmStacked = true;
    const r = (await this.deps.session.edit(() => this.deps.client.request("sharedcopper.edit.v1.CreateArray", req))) as EditResult & {
      select?: string[];
      stacked?: number;
    };
    if (!r.ok && r.stacked) {
      // DIALOG_CREATE_ARRAY's question, inline: create it anyway?
      this.confirm.textContent = `${r.error} Create it anyway?`;
      this.confirm.hidden = false;
      this.confirmed = true;
      this.shell.ok.textContent = "Create anyway";
      return false;
    }
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "Array refused";
      return false;
    }
    const s = arrayState;
    Object.assign(s, { type: req.type, arrange: req.arrange, reannotate: req.reannotate }, req.grid ?? {}, req.circular ?? {});
    if (req.grid) s.staggerRows = req.grid.staggerRows;
    if (req.circular) s.clockwise = req.circular.clockwise;
    // pcbnew selects the new items and the originals (not after an arrange)
    if (r.select?.length) await this.deps.tool.select(r.select);
    else await this.deps.tool.endAction(this.hover);
    this.deps.status(req.arrange ? "Arranged the selection" : `Created an array: ${r.ops.length} item${r.ops.length === 1 ? "" : "s"} added or changed`);
    return true;
  }
}

function note(text: string) {
  const d = document.createElement("div");
  d.className = "dlg-note";
  d.textContent = text;
  return d;
}

function button(label: string, run: () => void) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.addEventListener("click", run);
  return b;
}
