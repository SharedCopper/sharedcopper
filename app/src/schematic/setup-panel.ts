// SPDX-License-Identifier: AGPL-3.0-or-later
//
// eeschema's Schematic Setup as a dock panel (DIALOG_SCHEMATIC_SETUP's pages): Formatting, Annotation, Field
// Name Templates, Violation Severity, Compare Symbol with Library, Pin Conflicts Map, Net Classes, Bus Alias
// Definitions, Net Chains, Text Variables and Embedded Files, with KiCad's labels. Every page is the
// project's (a piece of the .kicad_pro or of the root sheet file, core-harness/src/sch_setup.h); Apply is one
// edit of the schematic's collaboration session (setup/panel.ts: the pages, drafts and Apply both setup panels
// share). The net classes and text variables are the board's too (core-harness/src/project_pieces.h): Apply
// sends the same change to the board's session when the project has a board, as Board Setup sends its own
// to the schematic. (BOM Presets are the Symbol Fields Table's.)

import type { CoreClient } from "../client";
import { Segmented, Switch } from "../collab/controls";
import type { CollabSession } from "../collab/session";
import type { EditResult, SchSetup, SchSetupPage, SharedSetupPage } from "../protocol";
import {
  button,
  clone,
  escape,
  labelled,
  note,
  SetupPanel,
  textEntry,
  withKey,
  type Json,
  type NetClassColumn,
  type NumberSpec,
  type SendResult,
  type SetupData,
  type State,
} from "../setup/panel";
import { group } from "./update-panel";

export interface SetupDeps {
  core: CoreClient;
  schematic: CollabSession;
  /** The project's board session, if it has a board: the net classes and text variables are its too. */
  board: CollabSession | null;
  onMessage(text: string): void;
}

const PAGES: [SchSetupPage, string][] = [
  ["sch-formatting", "Formatting"],
  ["annotation", "Annotation"],
  ["field-templates", "Field Name Templates"],
  ["erc-severities", "Violation Severity"],
  ["symbol-parity", "Compare Symbol with Library"],
  ["erc-pin-map", "Pin Conflicts Map"],
  ["net-settings", "Net Classes"],
  ["bus-aliases", "Bus Alias Definitions"],
  ["net-chains", "Net Chains"],
  ["text-variables", "Text Variables"],
  ["embedded-files", "Embedded Files"],
];

/** The pages whose settings the board shares. */
export const SHARED: SharedSetupPage[] = ["net-settings", "text-variables"];

/** PANEL_SETUP_NETCLASSES' eeschema columns: wire and bus thickness (mils), colour, line style. */
const SCH_COLUMNS: NetClassColumn[] = [
  { key: "wire_width", label: "Wire thickness", kind: "length", unit: "mils" },
  { key: "bus_width", label: "Bus thickness", kind: "length", unit: "mils" },
  { key: "schematic_color", label: "Color", kind: "color" },
  { key: "line_style", label: "Line style", kind: "lineStyle" },
];

/** SCH_NETCHAIN::IsValidName(): no quotes, parentheses or spaces. */
const validChainName = (n: string) => n !== "" && !/["'() ]/.test(n);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function bytes(n: number) {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1024 / 1024).toFixed(1)} MiB`;
}

/** A page's state as the panel edits it: the Net Chains page also holds the chains' classes (net settings). */
function pageState(setup: SchSetup, page: SchSetupPage): State {
  if (page !== "net-chains") return setup.pages[page] as State;
  return { chains: setup.pages["net-chains"].chains ?? {}, net_chain_classes: setup.pages["net-settings"].net_chain_classes ?? {} };
}

export class SchematicSetupPanel extends SetupPanel<SchSetupPage> {
  /** Every page as the document has it, with the Violation Severity rows and the pin types (tests read it). */
  setup: SchSetup | null = null;

  constructor(
    private readonly deps: SetupDeps,
    host: HTMLElement,
    menuHost: HTMLElement,
  ) {
    super(host, menuHost, "sch-setup", "Schematic Setup", PAGES, (t) => deps.onMessage(t));
  }

  protected async load(): Promise<SetupData<SchSetupPage> | { error: string }> {
    const setup = await this.deps.core.request("kicadweb.schsetup.v1.Get", {});
    if (!setup.ok) return { error: setup.error ?? "Could not load Schematic Setup." };
    this.setup = setup;
    const pages = Object.fromEntries(PAGES.map(([p]) => [p, pageState(setup, p)])) as Record<SchSetupPage, State>;
    return { pages, defaults: setup.defaults as Partial<Record<SchSetupPage, State>> };
  }

  protected prepareApply(page: SchSetupPage, keepWhiteSpace?: boolean): EditResult | null {
    if (page !== "field-templates") return null;
    const fields = (this.get("/schematic/drawing/field_names") as { name: string }[]).filter((f) => f.name !== "");
    const padded = fields.find((f) => f.name.trim() !== f.name);
    if (padded && keepWhiteSpace === undefined) {
      this.askWhiteSpace(padded.name);
      return { ok: false, ops: [], error: "white space" };
    }
    this.set("/schematic/drawing/field_names", keepWhiteSpace === false ? fields.map((f) => ({ ...f, name: f.name.trim() })) : fields);
    return null;
  }

  protected async send(page: SchSetupPage, changes: Record<string, Json>): Promise<SendResult> {
    // The Net Chains page sets the chains, then their classes (the net settings' net_chain_classes)
    const requests: { kiid: SchSetupPage; changes: Record<string, Json> }[] = [];
    if (page === "net-chains") {
      const of = (prefix: string) => Object.fromEntries(Object.entries(changes).filter(([p]) => p === prefix || p.startsWith(`${prefix}/`)));
      for (const [kiid, prefix] of [["net-chains", "/chains"], ["net-settings", "/net_chain_classes"]] as const)
        if (Object.keys(of(prefix)).length) requests.push({ kiid, changes: of(prefix) });
    } else requests.push({ kiid: page, changes });
    let res: SendResult = { ok: false, ops: [] };
    const r = await this.deps.schematic.edit(async () => {
      const ops: EditResult["ops"] = [];
      for (const req of requests) {
        res = await this.deps.core.request("kicadweb.schsetup.v1.Set", req);
        // (the chains' classes after the chains: the chains' own op stands if their classes are refused)
        if (!res.ok) return ops.length ? { ok: true, ops } : res;
        ops.push(...res.ops);
      }
      return { ok: true, ops };
    });
    if (!r.ok) return { ...r, invalid: res.invalid };
    if (!res.ok) return { ...res, applied: true };
    // The board's copy of the project takes the same change (as KiCad's one project file)
    const board = this.deps.board;
    const shared = requests.filter((q) => (SHARED as SchSetupPage[]).includes(q.kiid));
    for (const req of board ? shared : []) {
      const b = await board!.edit(() => this.deps.core.request("kicadweb.boardsetup.v1.Set", { kiid: req.kiid as SharedSetupPage, changes: req.changes }));
      if (!b.ok) return { ok: false, ops: [], error: `Applied to the schematic, but updating the board failed: ${b.error ?? "unknown error"}`, applied: true };
    }
    return r;
  }

  protected fill(page: SchSetupPage): HTMLElement[] {
    const board = !!this.deps.board;
    const fill: Record<SchSetupPage, () => HTMLElement[]> = {
      "sch-formatting": () => this.formatting(),
      annotation: () => this.annotation(),
      "field-templates": () => this.fieldTemplates(),
      "erc-severities": () => this.severities(),
      "symbol-parity": () => this.symbolParity(),
      "erc-pin-map": () => this.pinMap(),
      "net-settings": () =>
        this.netClassesPage(
          SCH_COLUMNS,
          `Wire and bus thickness are in mils; leave blank to inherit from Default.${board ? " Changes here also update the board's net classes." : ""}`,
        ),
      "bus-aliases": () => this.busAliases(),
      "net-chains": () => this.netChains(),
      "text-variables": () => this.textVariablesPage(board ? " The board uses the same variables." : ""),
      "embedded-files": () => this.embeddedFiles(),
    };
    return fill[page]();
  }

  /** PANEL_TEMPLATE_FIELDNAMES' question about a name with white space around it (inline). */
  private askWhiteSpace(name: string) {
    this.confirm.replaceChildren(
      Object.assign(document.createElement("strong"), { textContent: `The field name '${name}' contains trailing and/or leading white space.` }),
      Object.assign(document.createElement("span"), {
        textContent:
          "This may result in what appears to be duplicate field names but are actually unique names differing only by white space characters. Removing the white space characters will have no effect on existing symbol field names.",
      }),
    );
    const actions = document.createElement("div");
    actions.className = "dlg-actions";
    actions.append(
      button("Keep White Space", () => {
        this.confirm.hidden = true;
        void this.applyPage(true);
      }),
      button("Remove White Space", () => {
        this.confirm.hidden = true;
        void this.applyPage(false);
      }, "primary-btn"),
    );
    this.confirm.append(actions);
    this.confirm.hidden = false;
    (actions.lastElementChild as HTMLElement).focus();
  }

  private busAliases() {
    // PANEL_SETUP_BUSES: an alias's name and its members (nets or other aliases)
    const ptr = "/schematic/bus_aliases";
    const aliases = () => ((this.get(ptr) ?? {}) as Record<string, string[]>);
    const write = (next: Record<string, string[]>, rerender = true) => {
      this.set(ptr, next);
      if (rerender) this.render();
    };
    const list = document.createElement("ul");
    list.className = "setup-fields";
    list.setAttribute("aria-label", "Bus Alias Definitions");
    Object.entries(aliases()).forEach(([name0, members], i) => {
      let key = name0;
      const li = document.createElement("li");
      li.dataset.alias = key;
      const name = this.parsed("Alias", key, `alias-${i}-name`, (text) => {
        const t = text.trim();
        if (t === "") return { problem: "Alias name cannot be empty." };
        if (t !== key && t in aliases()) return { problem: `Alias name '${t}' already in use.` };
        return { value: t };
      }, (v) => {
        const next = v as string;
        if (next === key) return;
        const renamed: Record<string, string[]> = {};
        for (const [n, m] of Object.entries(aliases())) renamed[n === key ? next : n] = m;
        key = next;
        li.dataset.alias = key;
        write(renamed, false);
      });
      const mem = this.parsed("Members", members.join(" "), `alias-${i}-members`, (text) => {
        const list = text.split(/[\s,]+/).filter((m) => m !== "");
        return list.length ? { value: list } : { problem: "Member net/alias name cannot be empty." };
      }, (v) => write({ ...aliases(), [key]: v as string[] }, false));
      li.append(name.row, mem.row, this.actions(button("Delete", () => {
        const next = { ...aliases() };
        delete next[key];
        write(next);
      })));
      list.append(li);
    });
    if (!Object.keys(aliases()).length) list.append(Object.assign(document.createElement("li"), { className: "dlg-note", textContent: "No bus aliases." }));
    const add = button("Add Alias", () => {
      const name = SchematicSetupPanel.freshName("ALIAS", (n) => n in aliases(), "_");
      write({ ...aliases(), [name]: [`${name}0`] });
      this.body.querySelector<HTMLInputElement>(`li[data-alias="${CSS.escape(name)}"] input`)?.focus();
    });
    return [group("Bus Alias Definitions", list, this.actions(add), note("Members are net or alias names, separated by spaces: an alias DATA with D0 D1 D2 makes {DATA} a bus of those nets."))];
  }

  private netChains() {
    // PANEL_SETUP_NET_CHAINS: each committed chain's name, member nets, chain class, net class override and
    // colour; deleting a chain. (Net chains are made with Create Net Chain, which is not in the page yet.)
    const chains = () => (this.get("/chains") ?? {}) as Record<string, { net_class?: string; color?: string; [k: string]: Json }>;
    const classesOf = () => (this.get("/net_chain_classes") ?? {}) as Record<string, string>;
    const netClassNames = Object.keys((this.setup!.pages["net-settings"].classes ?? {}) as Record<string, unknown>);
    const counts = this.setup!.chainNets;
    const list = document.createElement("ul");
    list.className = "setup-fields";
    list.setAttribute("aria-label", "Net Chains");
    Object.entries(chains()).forEach(([name0, c], i) => {
      let key = name0;
      const li = document.createElement("li");
      li.dataset.chain = key;
      const set = (fn: (x: typeof c) => typeof c) => this.set("/chains", { ...chains(), [key]: fn(chains()[key]) });
      const name = this.parsed("Name", key, `chain-${i}-name`, (text) => {
        const t = text.trim();
        if (t === "") return { problem: `Net chain on row ${i + 1} cannot have an empty name.` };
        if (!validChainName(t)) return { problem: `Net chain name '${t}' contains invalid characters.` };
        if (t !== key && t in chains()) return { problem: `Duplicate net chain name '${t}' on row ${i + 1}.` };
        return { value: t };
      }, (v) => {
        const next = v as string;
        if (next === key) return;
        // (RenameCommittedNetChain(): the chain and its class assignment move to the new name)
        const renamed: Record<string, typeof c> = {};
        for (const [n, x] of Object.entries(chains())) renamed[n === key ? next : n] = x;
        const cls = { ...classesOf() };
        if (key in cls) {
          cls[next] = cls[key];
          delete cls[key];
        }
        this.set("/net_chain_classes", cls);
        key = next;
        li.dataset.chain = key;
        this.set("/chains", renamed);
      });
      const chainClass = textEntry("Chain class", classesOf()[key] ?? "", (v) => {
        const cls = { ...classesOf() };
        if (v.trim() === "") delete cls[key];
        else cls[key] = v.trim();
        this.set("/net_chain_classes", cls);
      });
      const members = Object.assign(document.createElement("div"), { className: "dlg-note", textContent: plural(counts[key] ?? (c.nets as string[] | undefined)?.length ?? 0, "net") });
      li.append(
        name.row,
        members,
        chainClass.row,
        this.menuButton("Net class", [["", "<None>"], ...netClassNames.map((n) => [n, n] as [string, string])], c.net_class ?? "", (id) =>
          set((x) => withKey(x, "net_class", id === "" ? undefined : id))),
        this.colorEntry("Color", c.color, `chain-${i}-color`, null, (v) => set((x) => withKey(x, "color", v))).row,
        this.actions(button("Delete", () => {
          const next = { ...chains() };
          delete next[key];
          const cls = { ...classesOf() };
          delete cls[key];
          this.set("/net_chain_classes", cls);
          this.set("/chains", next);
          this.render();
        })),
      );
      list.append(li);
    });
    const n = Object.keys(chains()).length;
    if (!n) list.append(Object.assign(document.createElement("li"), { className: "dlg-note", textContent: "No net chains. Create net chains in desktop KiCad." }));
    return [group(`${n} net ${n === 1 ? "chain" : "chains"}`, list, note("A chain class groups chains for the board's design rules; the net class applies to every net in the chain."))];
  }

  private embeddedFiles() {
    // PANEL_EMBEDDED_FILES: the files kept in the schematic, Add (at once: it uploads), Export, Remove (on
    // Apply), and "Embed fonts"
    const files = () => (this.get("/files") ?? {}) as Record<string, { type: string; size: number }>;
    const list = document.createElement("ul");
    list.className = "setup-fields";
    list.setAttribute("aria-label", "Embedded Files");
    for (const [name, f] of Object.entries(files())) {
      const li = document.createElement("li");
      li.dataset.file = name;
      li.append(
        Object.assign(document.createElement("strong"), { textContent: name }),
        Object.assign(document.createElement("div"), { className: "dlg-note", textContent: `${f.type}, ${bytes(f.size)}` }),
        this.actions(
          button("Download", () => void this.downloadFile(name)),
          button("Remove", () => {
            const next = { ...files() };
            delete next[name];
            this.set("/files", next);
            this.render();
          }),
        ),
      );
      list.append(li);
    }
    if (!Object.keys(files()).length) list.append(Object.assign(document.createElement("li"), { className: "dlg-note", textContent: "No embedded files." }));
    const picker = Object.assign(document.createElement("input"), { type: "file", hidden: true, multiple: true });
    picker.setAttribute("aria-hidden", "true");
    picker.addEventListener("change", () => void this.embed([...(picker.files ?? [])]));
    const add = button("Add File…", () => picker.click());
    return [
      group("Embedded Files", list, this.actions(add), picker,
        note("Added files are saved in the schematic immediately. Removals and Embed fonts take effect when you select Apply.")),
      group("Fonts", this.toggle_("/embedded_fonts", "Embed fonts")),
    ];
  }

  /** Add files to the schematic (one edit each), as PANEL_EMBEDDED_FILES::AddEmbeddedFile(). */
  async embed(files: { name: string; data: Uint8Array }[] | File[]) {
    for (const f of files) {
      const data = f instanceof File ? new Uint8Array(await f.arrayBuffer()) : f.data;
      let s = "";
      for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode(...data.subarray(i, i + 0x8000));
      const r = await this.deps.schematic.edit(() => this.deps.core.request("kicadweb.schsetup.v1.EmbedFile", { name: f.name, data: btoa(s) }));
      if (!r.ok) {
        this.status.textContent = r.error ?? `Failed to add file '${f.name}'.`;
        return r;
      }
      this.deps.onMessage(`Embedded '${f.name}'.`);
    }
    await this.refresh();
    return { ok: true, ops: [] } as EditResult;
  }

  /** Export: the file's bytes, downloaded under its name. */
  private async downloadFile(name: string) {
    const r = await this.deps.core.request("kicadweb.schsetup.v1.EmbeddedFile", { name });
    if (!r.ok || r.data === undefined) {
      this.status.textContent = r.error ?? `Failed to open file '${name}'.`;
      return;
    }
    const bin = atob(r.data);
    const data = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([data]));
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  private formatting() {
    const mils = (ptr: string, label: string, min: number, max: number): NumberSpec => ({ ptr, label, unit: "mils", min, max });
    const pct = (ptr: string, label: string, max?: number): NumberSpec => ({ ptr, label, unit: "%", scale: 100, min: max === undefined ? undefined : 0, max });
    const sizes = (names: string[]) => names.map((n, i) => [String(i), n] as [string, string]);
    const iref = this.get("/drawing/intersheets_ref_show") === true;
    const range = (unit: string) =>
      [["~" + unit, "Auto"], ...["f", "p", "n", "u", "m", "", "K", "M", "G", "T", "P"].map((p) => [p + unit, p + unit] as [string, string])] as [string, string][];
    const short = this.choice("/drawing/intersheets_ref_short", "Format", [["standard", "Standard (1,2,3)"], ["short", "Abbreviated (1..3)"]],
      (t) => t === "short", (v) => (v === true ? "short" : "standard"));
    const irefGroup = [this.toggle_("/drawing/intersheets_ref_own_page", "Show own page reference"), labelled("Format", short.el),
      this.text("/drawing/intersheets_ref_prefix", "Prefix"), this.text("/drawing/intersheets_ref_suffix", "Suffix")];
    for (const el of irefGroup) {
      el.classList.toggle("setup-off", !iref);
      el.inert = !iref;
    }
    return [
      group("Text",
        this.number(mils("/drawing/default_text_size", "Default text size", 5, 1000)),
        this.number(pct("/drawing/overbar_offset_ratio", "Overbar offset ratio")),
        this.number(pct("/drawing/text_offset_ratio", "Label offset ratio", 200)),
        note("Percentage of the text size to offset labels above (or below) a wire, bus, or pin"),
        this.number(pct("/drawing/label_size_ratio", "Global label margin ratio", 200)),
        note("Percentage of the text size to use as space around a global label")),
      group("Symbols",
        this.number(mils("/drawing/default_line_thickness", "Default line width", 5, 1000)),
        this.number(mils("/drawing/pin_symbol_size", "Pin symbol size", 0, 1000)),
        this.toggle_("/drawing/show_dnp_markers", "Show 'Do not populate' markers"),
        note("Draw a cross over symbols marked 'Do not populate'")),
      group("Connections",
        labelled("Junction dot size", this.choice("/drawing/junction_size_choice", "Junction dot size",
          sizes(["None", "Smallest", "Small", "Default", "Large", "Largest"]), Number, (v) => String(v)).el),
        labelled("Hop-over size", this.choice("/drawing/hop_over_size_choice", "Hop-over size",
          sizes(["None", "Smallest", "Small", "Medium", "Large", "Largest"]), Number, (v) => String(v)).el),
        this.number(mils("/connection_grid_size", "Connection grid", 25, 10000))),
      group("Inter-sheet References", this.refsSwitch(), ...irefGroup),
      group("Dashed Lines",
        this.number({ ptr: "/drawing/dashed_lines_dash_length_ratio", label: "Dash length", unit: "" }),
        this.number({ ptr: "/drawing/dashed_lines_gap_length_ratio", label: "Gap length", unit: "" }),
        note("Dash and dot lengths are ratios of the line width.")),
      group("Operating-point Overlay",
        this.number({ ptr: "/drawing/operating_point_overlay_v_precision", label: "Significant digits (voltages)", unit: "", integer: true, min: 0 }),
        this.menuChoice("/drawing/operating_point_overlay_v_range", "Range (voltages)", range("V")),
        this.number({ ptr: "/drawing/operating_point_overlay_i_precision", label: "Significant digits (currents)", unit: "", integer: true, min: 0 }),
        this.menuChoice("/drawing/operating_point_overlay_i_range", "Range (currents)", range("A"))),
    ];
  }

  /** "Show inter-sheet references": the format, prefix and suffix are off without it (onCheckBoxIref()). */
  private refsSwitch() {
    const ptr = "/drawing/intersheets_ref_show";
    const s = new Switch("Show inter-sheet references", this.get(ptr) === true, (on) => {
      this.set(ptr, on);
      this.render();
      this.body.querySelector<HTMLElement>(`[data-ptr="${ptr}"]`)?.focus();
    });
    s.el.dataset.ptr = ptr;
    return s.el;
  }

  private annotation() {
    // PANEL_EESCHEMA_ANNOTATION_OPTIONS' unit notation: [separator, first id]
    const notations: [string, string, number, number][] = [
      ["A", "A", 0, 65], [".A", ".A", 46, 65], ["-A", "-A", 45, 65], ["_A", "_A", 95, 65],
      [".1", ".1", 46, 49], ["-1", "-1", 45, 49], ["_1", "_1", 95, 49],
    ];
    const sep = Number(this.get("/subpart_id_separator") ?? 0), first = Number(this.get("/subpart_first_id") ?? 65);
    // (loadEEschemaSettings(): a numbered notation without a separator shows as ".1")
    const nowNotation = notations.find(([, , s, f]) => s === sep && (f === 65) === (first >= 65))?.[0] ?? (first >= 65 ? "A" : ".1");
    const units = new Segmented("Symbol unit notation", notations.map(([v, l]) => [v, l] as [string, string]), nowNotation, (v) => {
      const [, , s, f] = notations.find(([n]) => n === v)!;
      this.set("/subpart_id_separator", s);
      this.set("/subpart_first_id", f);
    });
    units.el.classList.add("wrap");
    units.el.dataset.ptr = "/subpart_id_separator";
    const method = this.choice("/annotation/method", "Numbering",
      [["0", "Use first free number after:"], ["1", "First free after sheet number X 100"], ["2", "First free after sheet number X 1000"]],
      Number, (v) => String(v ?? 0));
    const start = this.number({ ptr: "/annotate_start_num", label: "Start after", unit: "", integer: true, min: 0 });
    return [
      group("Units", labelled("Symbol unit notation", units.el)),
      group("Order", this.choice("/annotation/sort_order", "Order",
        [["0", "Sort symbols by X position"], ["1", "Sort symbols by Y position"]], Number, (v) => String(v ?? 0)).el),
      group("Numbering", method.el, start, this.toggle_("/reuse_designators", "Allow reference reuse")),
      group("Reused Sheets",
        this.choice("/annotation/reused_sheet_suffixes", "Reused Sheets",
          [["separate", "Number each sheet instance separately (R1, R2 ...)"], ["suffix", "Number each file once and add the sheet's reference suffix (R1_M1, R1_M2 ...)"]],
          (t) => t === "suffix", (v) => (v === true ? "suffix" : "separate")).el,
        note("Repeated instances of one sheet file need distinct full reference suffixes. Set Reference Suffix in Sheet Properties."),
        this.toggle_("/annotation/increment_pasted_suffix", "Give pasted sheets the next free reference suffix"),
        note("A pasted sheet whose suffix is already in use continues its series, so _M1 becomes _M4 when _M3 is in use")),
    ];
  }

  private fieldTemplates() {
    const ptr = "/schematic/drawing/field_names";
    const fields = (this.get(ptr) as { name: string; visible: boolean; url: boolean }[]) ?? [];
    const list = document.createElement("ul");
    list.className = "setup-fields";
    list.setAttribute("aria-label", "Field Name Templates");
    const write = (next: typeof fields, rerender = true) => {
      this.set(ptr, next);
      if (rerender) this.render();
    };
    fields.forEach((f, i) => {
      const li = document.createElement("li");
      li.dataset.field = String(i);
      const name = textEntry("Name", f.name, (v) => write(fields.map((g, j) => (j === i ? { ...g, name: v } : g)), false));
      const visible = new Switch("Visible", f.visible, (on) => write(fields.map((g, j) => (j === i ? { ...g, visible: on } : g)), false));
      const url = new Switch("URL", f.url, (on) => write(fields.map((g, j) => (j === i ? { ...g, url: on } : g)), false));
      const acts = document.createElement("div");
      acts.className = "props-actions";
      const up = button("Move Up", () => write(fields.map((g, j) => (j === i - 1 ? fields[i] : j === i ? fields[i - 1] : g))));
      const down = button("Move Down", () => write(fields.map((g, j) => (j === i + 1 ? fields[i] : j === i ? fields[i + 1] : g))));
      up.disabled = i === 0;
      down.disabled = i === fields.length - 1;
      acts.append(up, down, button("Delete", () => write(fields.filter((_, j) => j !== i))));
      li.append(name.row, visible.el, url.el, acts);
      list.append(li);
    });
    if (!fields.length) list.append(Object.assign(document.createElement("li"), { className: "dlg-note", textContent: "No field name templates." }));
    const add = button("Add Field", () => {
      // PANEL_TEMPLATE_FIELDNAMES' add: "Untitled Field", then "Untitled Field 2", ...
      let name = "Untitled Field";
      for (let n = 2; fields.some((f) => f.name === name); n++) name = `Untitled Field ${n}`;
      write([...fields, { name, visible: false, url: false }]);
      this.body.querySelector<HTMLInputElement>(`li[data-field="${fields.length}"] input`)?.focus();
    });
    const actions = document.createElement("div");
    actions.className = "props-actions";
    actions.append(add);
    return [group("Project Field Name Templates", list, actions)];
  }

  private severities() {
    const rows: HTMLElement[] = [];
    let current: HTMLElement[] = [];
    let heading = "";
    const flush = () => {
      if (current.length) rows.push(group(heading || "Violations", ...current));
      current = [];
    };
    for (const s of this.setup!.severities) {
      if (s.heading) {
        flush();
        heading = s.title;
        continue;
      }
      const ptr = `/rule_severities/${escape(s.key)}`;
      // The pin conflicts map's row: "From Pin Conflicts Map" or "Ignore" (PANEL_SETUP_SEVERITIES)
      const options: [string, string][] = s.pinMap ? [["error", "From Pin Conflicts Map"], ["ignore", "Ignore"]] : [["error", "Error"], ["warning", "Warning"], ["ignore", "Ignore"]];
      const now = String(this.get(ptr) ?? "error");
      const seg = this.choice(ptr, s.title, options, (t) => t, () => (s.pinMap && now === "warning" ? "error" : now));
      if (s.pinMap) {
        flush();
        heading = "";
      }
      current.push(labelled(s.title, seg.el));
    }
    flush();
    return rows;
  }

  private symbolParity() {
    const t = (key: string, label: string) => this.toggle_(`/compare_symbols/${key}`, label);
    return [
      group("Fields", t("missing_fields", "Check for missing fields"), t("extra_fields", "Check for extra fields"),
        t("field_texts", "Compare non-reference field text"), t("field_visibilities", "Compare field visibilities"),
        t("field_styles", "Compare field text sizes and styles"), t("field_positions", "Compare field positions")),
      group("Pins", t("pin_name_number_visibilities", "Compare pin name/number visibilities"),
        t("pin_alt_function_definitions", "Compare alternate pin functions")),
      group("Attributes", t("exclude_from_board_flags", "Compare exclude from board flags"), t("dnp_flags", "Compare do not populate flags"),
        t("exclude_from_bom_flags", "Compare exclude from bill of materials flags"),
        t("exclude_from_position_file_flags", "Compare exclude from position file flags")),
    ];
  }

  private pinMap() {
    // PANEL_SETUP_PINMAP: the lower triangle; a click cycles no error -> warning -> error and sets both
    // halves of the symmetric map. Rows and columns are numbered; the legend names the pin types.
    const names = this.setup!.pinTypes;
    const map = this.get("/pin_map") as number[][];
    const level = ["No error or warning", "Generate warning", "Generate error"];
    const table = document.createElement("table");
    table.className = "pinmap";
    const head = table.createTHead().insertRow();
    head.append(document.createElement("th"));
    names.forEach((n, c) => {
      const th = Object.assign(document.createElement("th"), { scope: "col", textContent: String(c + 1) });
      th.setAttribute("aria-label", n);
      head.append(th);
    });
    const tbody = table.createTBody();
    names.forEach((rowName, r) => {
      const tr = tbody.insertRow();
      const th = Object.assign(document.createElement("th"), { scope: "row", textContent: String(r + 1) });
      th.setAttribute("aria-label", rowName);
      tr.append(th);
      names.forEach((colName, c) => {
        const td = tr.insertCell();
        if (c > r) return;
        const v = map[r][c];
        const b = Object.assign(document.createElement("button"), { type: "button", className: `pinmap-cell lvl-${v}` });
        b.dataset.ptr = `/pin_map/${r}/${c}`;
        b.textContent = v === 2 ? "E" : v === 1 ? "W" : "";
        b.setAttribute("aria-label", `${rowName} and ${colName}: ${level[v]}`);
        b.addEventListener("click", () => {
          const next = clone(map);
          next[r][c] = (v + 1) % 3;
          next[c][r] = next[r][c];
          this.set("/pin_map", next);
          this.render();
          this.body.querySelector<HTMLButtonElement>(`[data-ptr="/pin_map/${r}/${c}"]`)?.focus();
        });
        td.append(b);
      });
    });
    const legend = document.createElement("ol");
    legend.className = "pinmap-legend";
    for (const n of names) legend.append(Object.assign(document.createElement("li"), { textContent: n }));
    return [group("Pin Conflicts Map", table, note("E: error; W: warning; blank: no conflict. Select a cell to change it."), legend)];
  }
}
