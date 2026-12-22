// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Pad Properties dialog (DIALOG_PAD_PROPERTIES) on KiCad's code in the core (core-harness/src/
// pad_properties.h): the core reports the dialog's controls and checks and applies them as one commit (one op group,
// one undo step); this page does what the dialog's event handlers do (a new pad type's default layers, a new shape's
// default ratios, the edit layers of a padstack mode). And PAD_TOOL's pad actions: Copy Pad Properties to Default
// (the page keeps the copy), Paste Default Pad Properties to Selected, Push Pad Properties to Other Pads.

import type { CoreClient } from "../client";
import type { PadBuffer, PadControls, PadDialogInfo, PadLayerControls } from "../protocol";
import { Entry, fieldset, row, Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { PopupMenu } from "./menu";
import type { ToolSession } from "./session";

export interface PadDialogDeps {
  client: CoreClient;
  session: Pick<ToolSession, "edit">;
  status(text: string): void;
  /** One footprint of a library: there are no identical ones to push properties to. */
  footprintEditor?: boolean;
}

// The dialog's choices, in its order (dialog_pad_properties_base.cpp)
const PAD_TYPES = ["Through-hole", "SMD", "Edge Connector", "NPTH, Mechanical", "SMD Aperture", "Copper Only"];
const SHAPES = [
  "Circular",
  "Oval",
  "Rectangular",
  "Trapezoidal",
  "Rounded rectangle",
  "Chamfered rectangle",
  "Chamfered with other corners rounded",
  "Custom (circular base)",
  "Custom (rectangular base)",
];
const FAB_PROPERTIES = [
  "None",
  "BGA pad",
  "Fiducial, local to footprint",
  "Fiducial, global to board",
  "Test point pad",
  "Heatsink pad",
  "Mechanical",
  "Castellated pad (TH only)",
  "Press-fit (round TH only)",
];
const TECH_LABELS: Record<number, string> = {
  9: "Front adhesive",
  11: "Back adhesive",
  13: "Front solder paste",
  15: "Back solder paste",
  5: "Front silk screen",
  7: "Back silk screen",
  1: "Front solder mask",
  3: "Back solder mask",
  17: "Drafting notes",
  21: "E.C.O.1",
  23: "E.C.O.2",
};
const PTH = 0;
const NPTH = 3;
const APERTURE = 4;
const CIRCLE = 0;
const TRAPEZOID = 3;
const ROUNDRECT = 4;
const CHAMFERED = 5;
const CHAMFERED_ROUNDED = 6;
const CUSTOM_CIRCLE = 7;
const CUSTOM_RECT = 8;
const F_CU = 0;

type Tab = "general" | "connections" | "clearances" | "teardrops";

const hasHole = (type: number) => type === PTH || type === NPTH;
const hasConnection = (type: number) => type !== NPTH && type !== APERTURE;

export class PadDialog {
  private readonly shell: DialogShell;
  private readonly menu: PopupMenu;
  private kiid = "";
  private info: PadDialogInfo | null = null;
  private c: PadControls | null = null;
  /** What the pad had when the dialog opened (the dialog puts back its hole, number and net). */
  private orig: PadControls | null = null;
  private editLayer = F_CU;
  /** The edit layers the person has looked at: transferDataToPad() ran for each. */
  private visited = new Set<number>([F_CU]);
  private tab: Tab = "general";
  private errors: string[] = [];
  private warnings: string[] = [];
  private checkTimer = 0;
  private checkSeq = 0;
  /** The last result (tests read it). */
  last: { ok: boolean; error?: string; errors?: string[]; warnings?: string[] } | null = null;

  constructor(private readonly deps: PadDialogDeps) {
    this.shell = new DialogShell("pad-properties", "Pad Properties", "OK", () => this.apply(), "pad-properties");
    this.shell.dialog.classList.add("pad-dialog");
    const menuHost = document.createElement("div");
    menuHost.className = "tg-menu-host";
    this.shell.dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);
  }

  get shown() {
    return this.shell.dialog.open;
  }

  /** The controls as they stand (tests read them). */
  get controls() {
    return this.c;
  }

  get messages() {
    return { errors: this.errors, warnings: this.warnings };
  }

  async open(kiid: string) {
    const r = await this.deps.client.request("sharedcopper.edit.v1.PadProperties", { kiid });
    if (!r.ok) {
      this.deps.status(r.error ? `Could not open Pad Properties: ${r.error}` : "Could not open Pad Properties.");
      return;
    }
    this.kiid = kiid;
    this.info = r.info;
    this.c = structuredClone(r.controls);
    this.orig = structuredClone(r.controls);
    this.errors = r.errors;
    this.warnings = r.warnings;
    this.editLayer = F_CU;
    this.visited = new Set([F_CU]);
    this.tab = "general";
    this.last = null;
    this.render();
    this.shell.open();
  }

  close() {
    this.shell.dialog.close("cancel");
  }

  private layer(id = this.editLayer): PadLayerControls {
    const c = this.c!;
    let l = c.layers.find((x) => x.layer === id);
    if (!l) {
      // A new layer of a new padstack mode starts as the front layer (transferDataToPad()'s newLayerMap)
      const front = c.layers.find((x) => x.layer === F_CU) ?? c.layers[0];
      l = { ...structuredClone(front), layer: id };
      c.layers.push(l);
    }
    return l;
  }

  /** A button that opens a menu of choices (too many for a segmented control). */
  private chooser(label: string, text: string, items: { id: string; label: string }[], onChoose: (id: string) => void, disabled = false) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn", textContent: text, disabled });
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-label", `${label}: ${text}`);
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      this.menu.open({ at: { x: r.left, y: r.bottom }, label, items, returnFocus: b, onChoose });
    });
    return b;
  }

  private labelled(label: string, control: HTMLElement) {
    const l = Object.assign(document.createElement("span"), { className: "tg-label", textContent: label });
    const id = `pad-${label.replace(/\W+/g, "-").toLowerCase()}`;
    l.id = id;
    control.setAttribute("aria-labelledby", id);
    const r = row(l, control);
    r.classList.add("tg-row");
    return r;
  }

  /** A length entry (nm) bound to a getter and setter; optional ones are blank when unset. */
  private length(label: string, value: number | null, set: (v: number | null) => void, opts: { optional?: boolean; disabled?: boolean; key?: string } = {}) {
    const e = new Entry(label, "length", value ?? 0);
    if (value === null) e.input.value = "";
    if (opts.optional) e.input.placeholder = "Inherited";
    if (opts.key) e.input.dataset.control = opts.key;
    e.disabled = !!opts.disabled;
    e.input.addEventListener("change", () => {
      if (opts.optional && !e.input.value.trim()) set(null);
      else {
        const v = e.value();
        if (v === null) return;
        set(v);
      }
      this.changed();
    });
    return e.el;
  }

  private number(label: string, value: number | null, unit: string, set: (v: number | null) => void, opts: { optional?: boolean; kind?: "angle" | "number"; key?: string; disabled?: boolean } = {}) {
    const e = new Entry(label, opts.kind ?? "number", value ?? 0, { unit });
    if (value === null) e.input.value = "";
    if (opts.optional) e.input.placeholder = "Inherited";
    if (opts.key) e.input.dataset.control = opts.key;
    e.disabled = !!opts.disabled;
    e.input.addEventListener("change", () => {
      if (opts.optional && !e.input.value.trim()) set(null);
      else {
        const v = e.value();
        if (v === null) return;
        set(v);
      }
      this.changed();
    });
    return e.el;
  }

  private sw(label: string, on: boolean, set: (on: boolean) => void, opts: { rerender?: boolean; disabled?: boolean; key?: string } = {}) {
    const s = new Switch(label, on, (v) => {
      set(v);
      if (opts.rerender) this.render();
      this.changed();
    });
    s.el.disabled = !!opts.disabled;
    if (opts.key) s.el.dataset.control = opts.key;
    return s.el;
  }

  private seg<T extends string>(label: string, options: [T, string][], value: T, set: (v: T) => void, key?: string) {
    const s = new Segmented<T>(label, options, value, (v) => {
      set(v);
      this.render();
      this.changed();
    });
    s.el.classList.add("wrap");
    if (key) s.el.dataset.control = key;
    return s.el;
  }

  private render() {
    const c = this.c!;
    const info = this.info!;
    const body: HTMLElement[] = [];
    if (info.parent) {
      const p = Object.assign(document.createElement("p"), { className: "pad-parent", textContent: info.parent });
      body.push(p);
      if (info.flipped) {
        body.push(Object.assign(document.createElement("p"), { className: "pad-note", textContent: "Parent footprint on board is flipped. Layers will be reversed." }));
      }
    }
    body.push(
      this.seg<Tab>(
        "Pad Properties page",
        [
          ["general", "General"],
          ["connections", "Connections"],
          ["clearances", "Clearance Overrides"],
          ["teardrops", "Teardrops"],
        ],
        this.tab,
        (t) => (this.tab = t),
        "tab",
      ),
    );
    if (this.tab === "general") body.push(...this.general(c, info));
    else if (this.tab === "connections") body.push(...this.connections(c));
    else if (this.tab === "clearances") body.push(...this.clearances(c));
    else body.push(...this.teardrops(c, info));
    body.push(this.messageList());
    this.shell.body.replaceChildren(...body);
  }

  private messageList() {
    const list = document.createElement("ul");
    list.className = "pad-messages";
    list.setAttribute("aria-live", "polite");
    for (const m of [...this.errors, ...this.warnings]) {
      const li = document.createElement("li");
      li.textContent = m;
      li.className = m.startsWith("Error") ? "pad-error" : "pad-warning";
      list.append(li);
    }
    list.hidden = !list.childElementCount;
    return list;
  }

  private general(c: PadControls, info: PadDialogInfo): HTMLElement[] {
    const out: HTMLElement[] = [];
    const connection = hasConnection(c.type);
    // Pad type, number, net, position
    const number = Object.assign(document.createElement("input"), { type: "text", value: c.number, spellcheck: false, autocomplete: "off", disabled: !connection });
    number.dataset.control = "number";
    number.setAttribute("aria-label", "Pad number");
    number.addEventListener("change", () => {
      c.number = number.value;
      this.changed();
    });
    const numberBox = document.createElement("div");
    numberBox.className = "entry-box";
    numberBox.append(number);
    out.push(
      fieldset(
        "Pad",
        this.labelled(
          "Pad type",
          this.chooser("Pad type", PAD_TYPES[c.type], PAD_TYPES.map((t, i) => ({ id: String(i), label: t })), (id) => this.setType(Number(id))),
        ),
        this.labelled("Pad number", numberBox),
        // (A library's pads have no nets)
        ...(info.inFootprintEditor
          ? []
          : [
              this.labelled(
                "Net name",
                this.chooser(
                  "Net name",
                  c.net || "<no net>",
                  [{ id: "", label: "<no net>" }, ...info.nets.map((n) => ({ id: n, label: n }))],
                  (id) => {
                    c.net = id;
                    this.render();
                    this.changed();
                  },
                  !connection,
                ),
              ),
            ]),
        row(
          this.length("Position X", c.posX, (v) => (c.posX = v ?? 0), { key: "posX" }),
          this.length("Y", c.posY, (v) => (c.posY = v ?? 0), { key: "posY" }),
        ),
        row(this.number("Angle", c.orientation, "°", (v) => (c.orientation = v ?? 0), { kind: "angle", key: "orientation" })),
      ),
    );

    // Padstack: for now through-hole pads only, as the dialog's
    const shape: HTMLElement[] = [];
    if (c.type === PTH) {
      shape.push(
        this.labelled(
          "Padstack mode",
          this.seg<PadControls["padstackMode"]>(
            "Padstack mode",
            [
              ["normal", "Normal"],
              ["frontInnerBack", "Front/Inner/Back"],
              ["custom", "Custom"],
            ],
            c.padstackMode,
            (m) => this.setMode(m),
            "padstackMode",
          ),
        ),
      );
      const layers = info.editLayers[c.padstackMode];
      if (layers.length > 1) {
        const items = layers.map((l) => ({ id: String(l.layer), label: l.name }));
        const name = layers.find((l) => l.layer === this.editLayer)?.name ?? "";
        shape.push(
          this.labelled(
            "Edit layer",
            layers.length <= 5
              ? this.seg<string>("Edit layer", items.map((i) => [i.id, i.label]), String(this.editLayer), (id) => this.setEditLayer(Number(id)), "editLayer")
              : this.chooser("Edit layer", name, items, (id) => {
                  this.setEditLayer(Number(id));
                  this.render();
                }),
          ),
        );
      }
    }
    const l = this.layer();
    shape.push(
      this.labelled(
        "Pad shape",
        this.chooser("Pad shape", SHAPES[l.shape], SHAPES.map((s, i) => ({ id: String(i), label: s })), (id) => this.setShape(Number(id))),
      ),
    );
    const circular = l.shape === CIRCLE || l.shape === CUSTOM_CIRCLE;
    shape.push(
      row(
        this.length("Pad size X", l.sizeX, (v) => {
          l.sizeX = v ?? 0;
          if (circular) l.sizeY = l.sizeX;
        }, { key: "sizeX" }),
        this.length("Y", circular ? l.sizeX : l.sizeY, (v) => (l.sizeY = v ?? 0), { key: "sizeY", disabled: circular }),
      ),
    );
    if (l.shape === TRAPEZOID) {
      shape.push(
        row(
          this.length("Trapezoid delta", l.trapDelta, (v) => (l.trapDelta = v ?? 0), { key: "trapDelta" }),
          this.seg<string>("Trapezoid axis", [["0", "Horizontal"], ["1", "Vertical"]], String(l.trapAxis), (v) => (l.trapAxis = Number(v)), "trapAxis"),
        ),
      );
    }
    if (l.shape === ROUNDRECT || l.shape === CHAMFERED_ROUNDED) {
      shape.push(
        row(
          this.number("Corner size", l.cornerRatio, "%", (v) => (l.cornerRatio = v ?? 0), { key: "cornerRatio" }),
          this.length("Corner radius", l.cornerRadius, (v) => {
            // onCornerRadiusChange(): the radius as a ratio of the smaller side
            const side = Math.min(l.sizeX, l.sizeY);
            if (v !== null && side > 0) l.cornerRatio = (Math.max(0, v) / side) * 100;
            this.render();
          }, { key: "cornerRadius" }),
        ),
      );
    }
    if (l.shape === CHAMFERED || l.shape === CHAMFERED_ROUNDED) {
      shape.push(row(this.number("Chamfer size", l.chamferRatio, "%", (v) => (l.chamferRatio = v ?? 0), { key: "chamferRatio" })));
      const corners = document.createElement("div");
      corners.className = "tg-scope";
      for (const [k, label] of [
        ["topLeft", "Top left"],
        ["topRight", "Top right"],
        ["bottomLeft", "Bottom left"],
        ["bottomRight", "Bottom right"],
      ] as const) {
        corners.append(this.sw(label, l.chamfers[k], (on) => (l.chamfers[k] = on), { key: `chamfer-${k}` }));
      }
      shape.push(this.labelled("Chamfer corners", corners));
    }
    if (l.shape === CUSTOM_CIRCLE || l.shape === CUSTOM_RECT) {
      shape.push(
        Object.assign(document.createElement("p"), {
          className: "pad-note",
          textContent: `${l.primitives} custom shape primitive${l.primitives === 1 ? "" : "s"}. Kept unchanged here; edit them in KiCad's footprint editor.`,
        }),
      );
    }
    shape.push(
      this.sw("Offset shape from hole", l.offset, (on) => (l.offset = on), { rerender: true, disabled: l.shape === CIRCLE, key: "offset" }),
    );
    if (l.offset && l.shape !== CIRCLE) {
      shape.push(
        row(
          this.length("Offset X", l.offsetX, (v) => (l.offsetX = v ?? 0), { key: "offsetX" }),
          this.length("Y", l.offsetY, (v) => (l.offsetY = v ?? 0), { key: "offsetY" }),
        ),
      );
    }
    out.push(fieldset("Pad Shape", ...shape));

    // Hole, post machining, backdrilling
    if (hasHole(c.type)) {
      const hole: HTMLElement[] = [
        this.labelled("Hole shape", this.seg<string>("Hole shape", [["0", "Round"], ["1", "Oblong"]], String(c.holeShape), (v) => (c.holeShape = Number(v)), "holeShape")),
        row(
          this.length("Hole size X", c.holeX, (v) => (c.holeX = v ?? 0), { key: "holeX" }),
          this.length("Y", c.holeShape === 0 ? c.holeX : c.holeY, (v) => (c.holeY = v ?? 0), { key: "holeY", disabled: c.holeShape === 0 }),
        ),
      ];
      if (c.holeShape === 0) {
        for (const [side, label] of [
          ["postMachiningTop", "Front"],
          ["postMachiningBottom", "Back"],
        ] as const) {
          const pm = c[side];
          hole.push(
            this.labelled(
              `${label} post machining`,
              this.seg<string>(`${label} post machining`, [["0", "None"], ["1", "Countersink"], ["2", "Counterbore"]], String(pm.mode), (v) => {
                pm.mode = Number(v);
                if (pm.mode === 1) pm.angle ??= 90;
                else pm.depth ??= 0;
              }, side),
            ),
          );
          if (pm.mode) {
            hole.push(
              row(
                this.length("Size", pm.size, (v) => (pm.size = v ?? 0)),
                pm.mode === 1
                  ? this.number("Angle", pm.angle ?? 0, "°", (v) => (pm.angle = v ?? 0), { kind: "angle" })
                  : this.length("Depth", pm.depth ?? 0, (v) => (pm.depth = v ?? 0)),
              ),
            );
          }
        }
        hole.push(
          this.labelled(
            "Backdrilling",
            this.seg<string>("Backdrilling", [["0", "None"], ["1", "Top"], ["2", "Bottom"], ["3", "Top & bottom"]], String(c.backdrill), (v) => (c.backdrill = Number(v)), "backdrill"),
          ),
        );
        const layerItems = info.copperLayers.map((x) => ({ id: String(x.layer), label: x.name }));
        const layerName = (id: number) => info.copperLayers.find((x) => x.layer === id)?.name ?? "Choose a layer";
        for (const [side, label, on] of [
          ["backdrillTop", "Top", c.backdrill === 1 || c.backdrill === 3],
          ["backdrillBottom", "Bottom", c.backdrill === 2 || c.backdrill === 3],
        ] as const) {
          if (!on) continue;
          const bd = c[side];
          hole.push(
            row(
              this.length(`${label} backdrill size`, bd.size, (v) => (bd.size = v ?? 0)),
              this.chooser(`${label} must-cut layer`, layerName(bd.layer), layerItems, (id) => {
                bd.layer = Number(id);
                this.render();
                this.changed();
              }),
            ),
          );
        }
      }
      out.push(fieldset("Hole", ...hole));
    }

    // Layers
    const choices = info.copperChoices[c.type] ?? [];
    const copper =
      choices.length <= 5
        ? this.seg<string>("Copper layers", choices.map((t, i) => [String(i), t]), String(c.copperLayers), (v) => (c.copperLayers = Number(v)), "copperLayers")
        : this.chooser("Copper layers", choices[c.copperLayers] ?? "", choices.map((t, i) => ({ id: String(i), label: t })), (id) => {
            c.copperLayers = Number(id);
            this.render();
            this.changed();
          });
    const tech = document.createElement("div");
    tech.className = "tg-scope";
    for (const t of info.techLayers) {
      tech.append(
        this.sw(TECH_LABELS[t.layer] ?? t.name, c.techLayers.includes(t.layer), (on) => {
          c.techLayers = on ? [...c.techLayers, t.layer] : c.techLayers.filter((x) => x !== t.layer);
        }, { key: `tech-${t.layer}` }),
      );
    }
    out.push(fieldset("Layers", this.labelled("Copper layers", copper), this.labelled("Technical layers", tech)));

    // Pad to die, fabrication, simulation
    out.push(
      fieldset(
        "Other",
        row(
          this.sw("Specify pad to die length", c.padToDie !== null, (on) => (c.padToDie = on ? (this.orig?.padToDie ?? 0) : null), { rerender: true, disabled: !connection, key: "padToDieOn" }),
          ...(c.padToDie !== null ? [this.length("Pad to die length", c.padToDie, (v) => (c.padToDie = v ?? 0), { key: "padToDie" })] : []),
        ),
        row(
          this.sw("Specify pad to die delay", c.padToDieDelay !== null, (on) => (c.padToDieDelay = on ? (this.orig?.padToDieDelay ?? 0) : null), {
            rerender: true,
            disabled: !connection,
            key: "padToDieDelayOn",
          }),
          // (KiCad's time unit is the attosecond)
          ...(c.padToDieDelay !== null
            ? [this.number("Pad to die delay", c.padToDieDelay / 1e6, "ps", (v) => (c.padToDieDelay = Math.round((v ?? 0) * 1e6)), { key: "padToDieDelay" })]
            : []),
        ),
        this.labelled(
          "Fabrication property",
          this.chooser("Fabrication property", FAB_PROPERTIES[c.fabProperty], FAB_PROPERTIES.map((t, i) => ({ id: String(i), label: t })), (id) => {
            c.fabProperty = Number(id);
            this.render();
            this.changed();
          }),
        ),
        this.labelled("Simulation electrical type", this.seg<string>("Simulation electrical type", [["0", "None"], ["1", "Source"], ["2", "Sink"]], String(c.simType), (v) => (c.simType = Number(v)), "simType")),
      ),
    );
    return out;
  }

  private connections(c: PadControls): HTMLElement[] {
    const l = this.layer();
    const custom = l.shape === CUSTOM_CIRCLE || l.shape === CUSTOM_RECT;
    return [
      fieldset(
        "Connection to Copper Zones",
        this.labelled(
          "Pad connection",
          this.seg<string>("Pad connection", [["0", "From parent footprint"], ["1", "Solid"], ["2", "Thermal relief"], ["3", "None"]], String(c.zoneConnection), (v) => (c.zoneConnection = Number(v)), "zoneConnection"),
        ),
        ...(custom
          ? [this.labelled("Zone knockout", this.seg<string>("Zone knockout", [["0", "Pad shape"], ["1", "Pad convex hull"]], String(c.customShapeInZone), (v) => (c.customShapeInZone = Number(v)), "customShapeInZone"))]
          : []),
      ),
      fieldset(
        "Thermal Relief Overrides",
        row(
          this.length("Relief gap", c.thermalGap, (v) => (c.thermalGap = v), { optional: true, key: "thermalGap" }),
          this.length("Spoke width", c.spokeWidth, (v) => (c.spokeWidth = v), { optional: true, key: "spokeWidth" }),
        ),
        row(this.number("Spoke angle", c.spokeAngle, "°", (v) => (c.spokeAngle = v ?? 0), { kind: "angle", key: "spokeAngle" })),
      ),
    ];
  }

  private clearances(c: PadControls): HTMLElement[] {
    const note = Object.assign(document.createElement("p"), {
      className: "pad-note",
      textContent: "Leave blank to inherit from the footprint, netclass, or board setup. Solder mask and paste values are used only for pads on copper layers.",
    });
    return [
      fieldset(
        "Clearance Overrides",
        note,
        row(
          this.length("Pad clearance", c.clearance, (v) => (c.clearance = v), { optional: true, key: "clearance" }),
          this.length("Solder mask expansion", c.maskMargin, (v) => (c.maskMargin = v), { optional: true, key: "maskMargin" }),
        ),
        row(
          this.length("Solder paste clearance", c.pasteMargin, (v) => (c.pasteMargin = v), { optional: true, key: "pasteMargin" }),
          this.number("Solder paste relative clearance", c.pasteRatio, "%", (v) => (c.pasteRatio = v), { optional: true, key: "pasteRatio" }),
        ),
      ),
    ];
  }

  private teardrops(c: PadControls, info: PadDialogInfo): HTMLElement[] {
    const t = c.teardrops;
    const legacy = info.legacyTeardrops;
    const out: HTMLElement[] = [];
    if (legacy) {
      out.push(Object.assign(document.createElement("p"), { className: "pad-note", textContent: "Board contains legacy teardrops. Use Edit > Edit Teardrops to apply automatic teardrops." }));
    }
    out.push(
      fieldset(
        "Teardrops",
        this.sw("Add teardrops on pad's track connections", t.enabled, (on) => (t.enabled = on), { disabled: legacy, key: "teardrops" }),
        this.sw("Prefer zone connection", t.preferZoneConnection, (on) => (t.preferZoneConnection = on), { disabled: legacy }),
        this.sw("Allow teardrops to span 2 track segments", t.useNextTrack, (on) => (t.useNextTrack = on), { disabled: legacy }),
        row(this.number("Track width limit", t.trackWidthPercent, "%", (v) => (t.trackWidthPercent = v ?? 0), { disabled: legacy })),
      ),
      fieldset(
        "Teardrop Shape",
        row(
          this.number("Best length (L)", t.lengthPercent, "%", (v) => (t.lengthPercent = v ?? 0), { disabled: legacy, key: "tdLength" }),
          this.length("Maximum length (L)", t.maxLength, (v) => (t.maxLength = v ?? 0), { disabled: legacy }),
        ),
        row(
          this.number("Best width (W)", t.widthPercent, "%", (v) => (t.widthPercent = v ?? 0), { disabled: legacy }),
          this.length("Maximum width (W)", t.maxWidth, (v) => (t.maxWidth = v ?? 0), { disabled: legacy }),
        ),
        this.sw("Curved edges", t.curvedEdges, (on) => (t.curvedEdges = on), { disabled: legacy }),
      ),
    );
    return out;
  }

  /** PadTypeSelected(): a new type's default layers; its hole, number and net cleared or put back. */
  private setType(type: number) {
    const c = this.c!;
    const o = this.orig!;
    c.type = type;
    const d = this.info!.typeDefaults[type];
    c.copperLayers = d.copperLayers;
    c.techLayers = [...d.techLayers];
    if (!hasHole(type)) {
      c.holeX = 0;
      c.holeY = 0;
    } else if (c.holeX === 0) {
      c.holeX = o.holeX;
      c.holeY = o.holeY;
    }
    if (!hasConnection(type)) {
      c.number = "";
      c.net = "";
      c.padToDie = null;
      c.padToDieDelay = null;
    } else if (!c.number) {
      c.number = o.number;
      c.net = o.net;
    }
    // (padstack controls: through-hole pads only)
    if (type !== PTH) this.editLayer = F_CU;
    this.render();
    this.changed();
  }

  /** onPadShapeSelection(): a new shape's default ratios and corner, the spoke angle for circles. */
  private setShape(shape: number) {
    const l = this.layer();
    const c = this.c!;
    const wasCircle = l.shape === CIRCLE || l.shape === CUSTOM_CIRCLE;
    l.shape = shape;
    const ipc = this.info!.ipcRatio[String(this.editLayer)] ?? 25;
    if (shape === ROUNDRECT && l.cornerRatio === 0) l.cornerRatio = ipc;
    if (shape === CHAMFERED) {
      if (l.chamferRatio === 0) l.chamferRatio = 20;
      const k = l.chamfers;
      if (!k.topLeft && !k.topRight && !k.bottomLeft && !k.bottomRight) l.chamfers = { topLeft: true, topRight: false, bottomLeft: false, bottomRight: false };
    }
    if (shape === CHAMFERED_ROUNDED && l.cornerRatio === 0 && l.chamferRatio === 0) {
      l.cornerRatio = ipc;
      l.chamferRatio = 20;
    }
    if (shape === CIRCLE) {
      if (!wasCircle && c.spokeAngle === 90) c.spokeAngle = 45;
      l.offset = false;
    } else if (wasCircle && c.spokeAngle === 45) c.spokeAngle = 90;
    this.render();
    this.changed();
  }

  private setMode(mode: PadControls["padstackMode"]) {
    const c = this.c!;
    c.padstackMode = mode;
    const layers = this.info!.editLayers[mode].map((l) => l.layer);
    // afterPadstackModeChanged(): the edit layer stays where it can
    if (!layers.includes(this.editLayer)) this.editLayer = mode === "frontInnerBack" && this.editLayer !== F_CU && this.editLayer !== 2 ? 4 : F_CU;
    this.visited.add(this.editLayer);
  }

  private setEditLayer(id: number) {
    this.editLayer = id;
    this.layer(id);
    this.visited.add(id);
  }

  /** The request: the general controls and the edit layers visited, the front layer first. */
  request(): PadControls {
    const c = structuredClone(this.c!);
    const allowed = new Set(this.info!.editLayers[c.padstackMode].map((l) => l.layer));
    const ids = [F_CU, ...[...this.visited].filter((id) => id !== F_CU && allowed.has(id))];
    c.layers = ids.map((id) => structuredClone(this.layer(id)));
    return c;
  }

  /** A change: the core's checks again, shortly (the dialog's warnings, the corner radius readout). */
  private changed() {
    clearTimeout(this.checkTimer);
    this.checkTimer = window.setTimeout(() => void this.check(), 250);
  }

  private async check() {
    const seq = ++this.checkSeq;
    const r = await this.deps.client.request("sharedcopper.edit.v1.SetPadProperties", { kiid: this.kiid, controls: this.request(), orig: this.orig!, check: true });
    if (seq !== this.checkSeq || !this.shown) return;
    this.errors = r.errors ?? (r.error ? [r.error] : []);
    this.warnings = r.warnings ?? [];
    if (r.info) this.info = { ...this.info!, ipcRatio: r.info.ipcRatio };
    // The derived readouts of the layers shown
    for (const l of r.controls?.layers ?? []) {
      const mine = this.c!.layers.find((x) => x.layer === l.layer);
      if (mine) mine.cornerRadius = l.cornerRadius;
    }
    const focused = document.activeElement as HTMLElement | null;
    const key = focused?.dataset.control;
    this.render();
    if (key) this.shell.body.querySelector<HTMLElement>(`[data-control="${key}"]`)?.focus();
  }

  private async apply() {
    clearTimeout(this.checkTimer);
    const controls = this.request();
    let errors: string[] = [];
    let warnings: string[] = [];
    const r = await this.deps.session.edit(async () => {
      const result = await this.deps.client.request("sharedcopper.edit.v1.SetPadProperties", { kiid: this.kiid, controls, orig: this.orig! });
      errors = result.errors ?? [];
      warnings = result.warnings ?? [];
      return result;
    });
    this.last = { ok: r.ok, error: r.error, errors, warnings };
    if (!r.ok) {
      this.errors = errors.length ? errors : [r.error ? `Could not update pad properties: ${r.error}` : "Could not update pad properties."];
      this.warnings = warnings;
      this.render();
      this.shell.error.textContent = "Fix the errors above before applying.";
      return false;
    }
    this.deps.status(warnings.length ? `Pad properties changed. ${warnings.join(" ")}` : "Pad properties changed.");
    return true;
  }
}

/** PAD_TOOL's Copy, Paste and Push Pad Properties; Push opens DIALOG_PUSH_PAD_PROPERTIES. */
export class PadActions {
  /** Copy Pad Properties to Default: the tool's buffer pad, kept for the session. */
  buffer: PadBuffer | null = null;
  private readonly shell: DialogShell;
  private kiid = "";
  private sameFootprints = false;
  private readonly filters = { shape: true, size: true, layers: true, orientation: true, type: true };
  /** The last push or paste (tests read it). */
  last: { ok: boolean; count?: number; error?: string } | null = null;

  constructor(private readonly deps: PadDialogDeps) {
    this.shell = new DialogShell("push-pad-properties", "Push Pad Properties", "Change Pads on Current Footprint", () => this.push(), "pad-properties");
    this.shell.dialog.classList.add("pad-push-dialog");
    // Its second button (wxID_APPLY)
    const identical = Object.assign(document.createElement("button"), { type: "button", textContent: "Change Pads on Identical Footprints" });
    identical.dataset.action = "identical";
    identical.addEventListener("click", () => {
      this.sameFootprints = true;
      this.shell.form.requestSubmit();
    });
    if (!deps.footprintEditor) this.shell.ok.before(identical);
    this.shell.ok.addEventListener("click", () => (this.sameFootprints = false));
  }

  get pushShown() {
    return this.shell.dialog.open;
  }

  async copy(kiid: string) {
    const r = await this.deps.client.request("sharedcopper.edit.v1.PadSettings", { action: "copy", kiid });
    if (!r.ok || !r.buffer) {
      this.deps.status(r.error ? `Could not copy pad properties: ${r.error}` : "Could not copy pad properties.");
      return;
    }
    this.buffer = r.buffer;
    this.deps.status("Pad properties copied.");
  }

  async paste(kiids: string[]) {
    if (!this.buffer) return;
    const buffer = this.buffer;
    let count: number | undefined;
    const r = await this.deps.session.edit(async () => {
      const result = await this.deps.client.request("sharedcopper.edit.v1.PadSettings", { action: "paste", kiids, buffer });
      count = result.count;
      return result;
    });
    this.last = { ok: r.ok, count, error: r.error };
    this.deps.status(
      !r.ok
        ? r.error
          ? `Could not paste pad properties: ${r.error}`
          : "Could not paste pad properties."
        : count
          ? `Pad properties pasted to ${count} ${count === 1 ? "pad" : "pads"}.`
          : "No matching pads to update.",
    );
  }

  openPush(kiid: string) {
    this.kiid = kiid;
    const sw = (label: string, key: keyof PadActions["filters"]) => {
      const s = new Switch(label, this.filters[key], (on) => (this.filters[key] = on));
      s.el.dataset.filter = key;
      return s.el;
    };
    this.shell.body.replaceChildren(
      fieldset(
        "Options",
        sw("Do not modify pads having a different shape", "shape"),
        sw("Do not modify pads having a different size", "size"),
        sw("Do not modify pads having different layers", "layers"),
        sw("Do not modify pads having a different orientation", "orientation"),
        sw("Do not modify pads having a different type", "type"),
      ),
    );
    this.shell.open();
  }

  private async push() {
    let count: number | undefined;
    const r = await this.deps.session.edit(async () => {
      const result = await this.deps.client.request("sharedcopper.edit.v1.PadSettings", {
        action: "push",
        kiid: this.kiid,
        sameFootprints: this.sameFootprints,
        filters: { ...this.filters },
      });
      count = result.count;
      return result;
    });
    this.last = { ok: r.ok, count, error: r.error };
    if (!r.ok) {
      this.shell.error.textContent = r.error ? `Could not push pad properties: ${r.error}` : "Could not push pad properties.";
      return false;
    }
    this.deps.status(count ? `Pad properties pushed to ${count} ${count === 1 ? "pad" : "pads"}.` : "No matching pads to update.");
    return true;
  }
}
