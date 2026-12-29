// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Board Setup's Import Settings from Another Board (DIALOG_IMPORT_SETTINGS, its groups in its order). The board is one of
// the person's own here or a file (board-source.ts). Each group says how much of it differs here before anything is
// changed, and what is chosen is one edit, with the schematic's copy of the net classes, where pcbnew fills in the
// dialog's pages for its OK. Layers that go away with what is on them are said, and confirmed, in the dialog.

import type { CoreClient } from "../client";
import { h } from "../pages/ui";
import type { BoardPagesResult, BoardSetup, BoardSetupPage } from "../protocol";
import { button, diff, getAt, setAt, type Json } from "../setup/panel";
import { BoardSource, type OtherBoard } from "./board-source";
import { Switch } from "./controls";
import { DialogShell } from "./dialog-shell";

type Changes = Record<string, Json>;

interface Group {
  id: string;
  label: string;
  /** The pages, in the order they are set (the count of copper layers before the layers), and what of each. */
  pages: [BoardSetupPage, ((ptr: string) => boolean)?][];
  /** The board's file holds them; the others are in its project file. */
  inBoard?: boolean;
}

const HATCH = "/zone_layer_offsets";
/** What the stackup's page works out from its layers. */
const DERIVED = ["/has_stackup", "/thickness"];
const GROUPS: Group[] = [
  { id: "layers", label: "Layers, stackup, and finish", pages: [["board-stackup", (p) => !DERIVED.includes(p)], ["board-layers"], ["board-finish"]], inBoard: true },
  { id: "mask", label: "Solder mask and paste", pages: [["board-mask-paste"]], inBoard: true },
  { id: "hatch", label: "Zone hatched fill offsets", pages: [["board-zones", (p) => p.startsWith(HATCH)]] },
  { id: "defaults", label: "Text and graphics defaults", pages: [["board-defaults"]] },
  { id: "formatting", label: "Text and graphics formatting", pages: [["board-formatting"]] },
  { id: "constraints", label: "Constraints", pages: [["board-constraints"]] },
  { id: "sizes", label: "Track and via sizes", pages: [["board-sizes"], ["board-via-stacks"]] },
  { id: "zones", label: "Zone defaults", pages: [["board-zones", (p) => !p.startsWith(HATCH)]] },
  { id: "teardrops", label: "Teardrops", pages: [["board-teardrops"]] },
  { id: "tuning", label: "Length-tuning patterns", pages: [["board-tuning"]] },
  // (the nets' own colors and chains are this board's)
  { id: "classes", label: "Net classes", pages: [["net-settings", (p) => /^\/(classes|netclass_patterns)\b/.test(p)]] },
  { id: "components", label: "Component classes", pages: [["board-component-classes"]] },
  { id: "profiles", label: "Tuning profiles", pages: [["board-tuning-profiles"]] },
  { id: "rules", label: "Custom rules", pages: [["design-rules"]] },
  { id: "severities", label: "Violation severities", pages: [["board-severities"]] },
];

const RULES = "/sharedcopper/design_rules";

/** Pre-defined Sizes as its page keeps them: "use net class" (zeros) first, the rest sorted (BoardPieceNormalize()). */
function sizesInOrder(state: Record<string, Json>) {
  const ordered = (rows: Json, keys: string[]) => {
    const at = (row: Json) => (keys.length ? keys.map((k) => Number((row as Record<string, Json>)[k])) : [Number(row)]);
    const used = (Array.isArray(rows) ? (rows as Json[]) : []).filter((r) => at(r).some(Boolean));
    used.sort((a, b) => at(a).map((v, i) => v - at(b)[i]).find(Boolean) ?? 0);
    return [keys.length ? Object.fromEntries(keys.map((k) => [k, 0])) : 0, ...used];
  };
  return {
    track_widths: ordered(state.track_widths, []),
    via_dimensions: ordered(state.via_dimensions, ["diameter", "drill"]),
    diff_pair_dimensions: ordered(state.diff_pair_dimensions, ["gap", "via_gap", "width"]),
  };
}

export interface ImportSettingsDeps {
  client: CoreClient;
  /** This board's document. */
  self: string;
  /** Why nothing can be changed now, or "". */
  locked(): string;
  /** This board's settings as they are. */
  mine(): Promise<BoardSetup>;
  /** Set the pages as one edit. */
  apply(pages: { kiid: BoardSetupPage; changes: Changes }[]): Promise<BoardPagesResult>;
  /** What was imported, and from where. */
  done(text: string): void;
}

const count = (n: number, noun: string) => `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;
const listed = (names: string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(names);

export class ImportSettingsDialog {
  private readonly shell: DialogShell;
  readonly source: BoardSource;
  private readonly rows = new Map<string, { sw: Switch; note: HTMLElement; row: HTMLElement }>();
  private readonly all: HTMLButtonElement;
  private readonly info = h("div", { className: "dlg-note is-info", role: "status" });
  private readonly warning = h("div", { className: "dlg-note is-warning", role: "status", hidden: true });
  private board: OtherBoard | null = null;
  /** Each group's changes to this board, once the other's settings are read (tests read it). */
  changes: Map<string, { kiid: BoardSetupPage; changes: Changes }[]> | null = null;
  private seq = 0;
  /** What goes with layers that go away, as it was last said: a press on the button means yes to that. */
  private removes = false;

  constructor(private readonly deps: ImportSettingsDeps) {
    this.shell = new DialogShell("import-settings", "Import Settings from Another Board", "Import", () => this.submit(), "import-settings");
    this.shell.dialog.classList.add("import-settings-dialog");
    this.source = new BoardSource({
      id: "import-settings",
      self: deps.self,
      settings: true,
      fileNote: "For KiCad, choose the .kicad_pcb and .kicad_pro files together, and the .kicad_dru file if there are custom rules.",
      onChange: (board, error, busy) => void this.show(board, error, busy),
      onChoose: () => {
        if (!this.shell.ok.disabled) this.shell.form.requestSubmit();
      },
    });
    this.source.takeDrops(this.shell.dialog);
    this.all = button("Select All", () => {
      const on = !this.allOn();
      for (const g of GROUPS) if (this.usable(g)) this.rows.get(g.id)!.sw.set(on);
      void this.sync();
    });
    const list = h("div", { className: "is-list", role: "group", "aria-label": "Settings to import" });
    for (const g of GROUPS) {
      const sw = new Switch(g.label, false, () => void this.sync());
      const note = h("span", { className: "is-count" });
      const row = h("div", { className: "is-row", "data-group": g.id }, sw.el, note);
      this.rows.set(g.id, { sw, note, row });
      list.append(row);
    }
    this.shell.body.append(
      h(
        "div",
        { className: "ab-cols" },
        this.source.el,
        h("div", { className: "is-side" }, h("div", { className: "is-head" }, h("span", { className: "dlg-note", text: "Settings to import" }), this.all), list, this.info),
      ),
      this.warning,
    );
  }

  get shown() {
    return this.shell.dialog.open;
  }

  async open() {
    this.shell.ok.disabled = true;
    for (const { sw } of this.rows.values()) sw.set(false);
    this.shell.open();
    await this.source.open();
    this.source.focus();
  }

  private usable(g: Group) {
    return !!this.changes?.get(g.id)?.length;
  }

  private allOn() {
    const n = this.chosen().length;
    return n > 0 && n === GROUPS.filter((g) => this.usable(g)).length;
  }

  private chosen() {
    return GROUPS.filter((g) => this.usable(g) && this.rows.get(g.id)!.sw.get());
  }

  private async show(board: OtherBoard | null, error: string, busy: string) {
    const mine = ++this.seq;
    this.board = null;
    this.changes = null;
    this.shell.error.textContent = error;
    this.info.textContent = busy;
    this.list();
    if (!board) return void this.sync();
    this.info.textContent = "Comparing settings…";
    const [here, there] = await Promise.all([
      this.deps.mine(),
      this.deps.client.request("sharedcopper.boardsetup.v1.Of", { pcb: board.pcb, pro: board.pro }).catch((): BoardSetup => ({ ok: false, pages: {} as BoardSetup["pages"], defaults: {} })),
    ]);
    if (mine !== this.seq || !this.shown) return;
    this.info.textContent = "";
    if (!here.ok || !there.ok) {
      this.shell.error.textContent = here.ok ? "The selected board can't be read." : (here.error ?? "The open board's settings can't be read.");
      return;
    }
    // (a file's rules are in a file of their own)
    if (board.dru !== null) setAt(there.pages["design-rules"], RULES, board.dru);
    for (const pages of [here.pages, there.pages]) pages["board-sizes"] = sizesInOrder(pages["board-sizes"]);
    this.board = board;
    this.changes = new Map();
    for (const g of GROUPS) {
      if (!g.inBoard && (g.id === "rules" && !board.id ? board.dru : board.pro) === null) continue;
      const pages = [];
      for (const [kiid, only] of g.pages) {
        const changes: Changes = {};
        // (a value gone there is sent as null: the core removes that key)
        for (const ptr of diff(here.pages[kiid], there.pages[kiid])) if (!only || only(ptr)) changes[ptr] = getAt(there.pages[kiid], ptr) ?? null;
        if (Object.keys(changes).length) pages.push({ kiid, changes });
      }
      this.changes.set(g.id, pages);
    }
    this.list();
    if (board.pro === null) this.info.textContent = board.id ? "The selected board has no project file, so only its layers, stackup, finish, and solder mask and paste can be imported." : "To import the rest, choose the board's .kicad_pro file (and its .kicad_dru file, for custom rules) together with it.";
    else if (!GROUPS.some((g) => this.usable(g))) this.info.textContent = "Both boards have the same settings.";
    void this.sync();
  }

  /** Every group's row: how much of it differs, or why there is nothing to import. */
  private list() {
    for (const g of GROUPS) {
      const { sw, note, row } = this.rows.get(g.id)!;
      const pages = this.changes?.get(g.id);
      const n = pages?.reduce((sum, p) => sum + Object.keys(p.changes).length, 0) ?? 0;
      note.textContent = !this.changes ? "" : !pages ? (this.board?.id ? "No project file" : `No ${g.id === "rules" ? ".kicad_dru" : ".kicad_pro"} file`) : n ? count(n, "change") : "Already matches";
      sw.el.disabled = !n;
      if (this.changes && !n) sw.set(false);
      row.classList.toggle("off", !n);
    }
  }

  private async sync() {
    const chosen = this.chosen();
    this.all.textContent = this.allOn() ? "Deselect All" : "Select All";
    this.all.disabled = !GROUPS.some((g) => this.usable(g));
    const locked = this.deps.locked();
    if (this.board && locked) this.shell.error.textContent = locked;
    this.shell.ok.disabled = true;
    const removals = await this.removals(chosen);
    if (removals === null) return;
    this.warning.textContent = removals;
    this.warning.hidden = !removals;
    this.warning.classList.toggle("deletes", this.removes);
    this.shell.ok.textContent = this.removes ? "Delete Items and Import" : "Import";
    this.shell.ok.className = this.removes ? "danger-btn" : "primary-btn";
    this.shell.ok.disabled = !!locked || !chosen.length;
  }

  /** What would go with layers this board loses (PANEL_SETUP_LAYERS' question), "", or null: the choice changed meanwhile. */
  private async removals(chosen: Group[]): Promise<string | null> {
    const mine = this.seq;
    const layers = chosen.find((g) => g.id === "layers");
    this.removes = false;
    if (!layers) return "";
    const items = new Map<string, number>();
    const hidden = new Set<string>();
    for (const page of this.changes!.get(layers.id)!.filter((p) => p.kiid !== "board-finish")) {
      const r = await this.deps.client.request("sharedcopper.boardsetup.v1.Removals", page);
      if (mine !== this.seq || !this.chosen().includes(layers)) return null;
      if (!r.ok) continue;
      for (const l of r.layers) items.set(l.layer, l.items);
      for (const l of r.footprintLayers) hidden.add(l);
    }
    this.removes = [...items.values()].some((n) => n > 0);
    return [
      items.size ? `Items on layers the selected board doesn't have will be deleted: ${listed([...items].map(([l, n]) => `${l} (${count(n, "item")})`))}.` : "",
      hidden.size ? `Footprint items on ${listed([...hidden])}, which the selected board doesn't have, will be hidden, not deleted.` : "",
    ].filter(Boolean).join(" ");
  }

  private async submit() {
    const chosen = this.chosen();
    if (!this.board || !chosen.length) return false;
    // One page once, with every group's part of it, in the groups' order
    const pages = new Map<BoardSetupPage, Changes>();
    for (const g of chosen) for (const p of this.changes!.get(g.id)!) pages.set(p.kiid, { ...pages.get(p.kiid), ...p.changes });
    const r = await this.deps.apply([...pages].map(([kiid, changes]) => ({ kiid, changes })));
    if (!r.ok) {
      const at = r.kiid && GROUPS.find((g) => g.pages.some(([p]) => p === r.kiid))?.label;
      this.shell.error.textContent = `Nothing was imported. ${at ? `${at}: ` : ""}${r.error ?? "The settings couldn't be applied."}`;
      return false;
    }
    this.deps.done(`Imported ${chosen.length === 1 ? chosen[0].label.toLowerCase() : `${chosen.length} groups of settings`} from ${this.board.name}.`);
    return true;
  }
}
