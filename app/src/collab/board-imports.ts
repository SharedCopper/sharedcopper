// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's File > Import commands that change the open board (the ⋯ menu), each one op group:
//   Import Netlist…           a netlist file (KiCad's, its older format, or OrCAD PCB2's) through what Update PCB from
//                             Schematic uses (core-harness/src/board_netlist.h), with a preview of the changes
//   Import Specctra Session…  an external autorouter's result (.ses): its tracks and vias take the place of the board's,
//                             locked ones aside, and its parts go where it has them (core-harness/src/autoroute.h)

import type { CoreClient } from "../client";
import { h } from "../pages/ui";
import type { NetlistOptions, UpdatePcbResult } from "../protocol";
import { ReportView } from "../schematic/update-panel";
import { labelled, Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import type { FootprintLibrary } from "./footprints";
import type { CollabSession } from "./session";

export interface BoardImportDeps {
  client: CoreClient;
  session: CollabSession;
  fplib: FootprintLibrary;
  select(kiids: string[]): Promise<unknown>;
  status(text: string): void;
}

const count = (n: number, noun: string) => `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;
const tracks = (n: number) => (n === 1 ? "1 track or via" : `${n.toLocaleString("en-US")} tracks or vias`);
/** "1 track, 2 vias, and 3 parts" */
const list = (parts: string[]) => (parts.length > 2 ? `${parts.slice(0, -1).join(", ")}, and ${parts.at(-1)}` : parts.join(" and "));

/** Asks for a file, and hands it on. */
class FileChoice {
  private readonly input = Object.assign(document.createElement("input"), { type: "file" });

  constructor(accept: string, take: (file: File) => Promise<unknown>) {
    this.input.accept = accept;
    this.input.addEventListener("change", () => {
      const file = this.input.files?.[0];
      this.input.value = "";
      if (file) void take(file);
    });
  }

  ask() {
    this.input.click();
  }
}

export class ImportNetlistDialog {
  private readonly shell = new DialogShell("import-netlist", "Import Netlist", "Import", () => this.submit(), "import-netlist");
  private readonly file = h("div", { className: "dlg-note" });
  private readonly match = new Segmented<"id" | "reference">("Match parts by", [["id", "Unique ID"], ["reference", "Reference"]], "id", () => void this.preview());
  private readonly replace = new Switch("Replace footprints with those in the netlist", true, () => this.preview());
  private readonly deleteExtra = new Switch("Delete footprints that aren't in the netlist", false, () => this.preview());
  private readonly groups = new Switch("Group footprints according to the netlist", false, () => this.preview());
  private readonly overrideLocks = new Switch("Allow replacing or deleting locked footprints", false, () => this.preview());
  private readonly status = h("div", { className: "dlg-note", role: "status" });
  private readonly report = new ReportView("Changes from the netlist", ["error", "warning", "action"]);
  private readonly choice = new FileChoice(".net,.txt,.asc", (file) => this.open(file));
  private text = "";
  private seq = 0;
  /** The last preview or import (tests read it). */
  last: UpdatePcbResult | null = null;

  constructor(private readonly deps: BoardImportDeps) {
    this.shell.dialog.classList.add("import-netlist-dialog");
    this.shell.body.append(
      this.file,
      labelled("Match parts by", this.match.el),
      h("div", { className: "panel-group" }, this.replace.el, this.deleteExtra.el, this.groups.el, this.overrideLocks.el),
      this.status,
      this.report.el,
    );
  }

  get shown() {
    return this.shell.dialog.open;
  }

  choose() {
    if (this.deps.session.readOnly) return this.deps.status("You can view this board but not change it.");
    this.choice.ask();
  }

  /** Show what @a file would change. */
  async open(file: File) {
    const { client, fplib, status } = this.deps;
    status(`Reading ${file.name}…`);
    this.text = await file.text();
    const info = await client.request("sharedcopper.board.v1.NetlistInfo", { text: this.text });
    if (!info.ok) return status(`${file.name} can't be imported: ${info.error}`);
    status("");
    this.file.textContent = `${file.name}: ${count(info.parts, "part")}`;
    // (Another program's netlist knows nothing of this board's IDs: then its references tell the parts)
    this.match.set(info.byId || !info.byReference ? "id" : "reference");
    this.replace.set(true);
    for (const s of [this.deleteExtra, this.groups, this.overrideLocks]) s.set(false);
    this.report.set("", []);
    this.shell.ok.disabled = true;
    this.shell.open();
    this.status.textContent = "Loading footprint libraries…";
    await fplib.libraries.ready();
    // A library the server doesn't have stays missing: the report names its footprints
    await Promise.all(info.libs.filter((l) => l.official && !l.available).map((l) => fplib.fetch(l.official!).catch(() => undefined)));
    await this.preview();
  }

  private options(): Partial<NetlistOptions> {
    return {
      relink: this.match.get() === "reference",
      replaceFootprints: this.replace.get(),
      deleteExtraFootprints: this.deleteExtra.get(),
      transferGroups: this.groups.get(),
      overrideLocks: this.overrideLocks.get(),
    };
  }

  private async preview() {
    if (!this.shown) return;
    const mine = ++this.seq;
    this.status.textContent = "Checking…";
    this.shell.cancel.textContent = "Cancel";
    const r = await this.deps.client.request("sharedcopper.board.v1.ImportNetlist", { text: this.text, options: this.options(), dryRun: true });
    if (mine !== this.seq) return;
    this.last = r;
    this.shell.ok.disabled = !r.ok;
    this.shell.error.textContent = r.ok ? "" : (r.error ?? "The netlist can't be imported.");
    this.status.textContent = r.ok && !r.report?.length ? "The board already matches the netlist." : "";
    this.report.set(r.report?.length ? "Changes" : "", r.report ?? []);
  }

  private async submit() {
    const { client, session, select, status } = this.deps;
    ++this.seq;
    let r: UpdatePcbResult = { ok: false, ops: [] };
    await session.edit(async () => (r = await client.request("sharedcopper.board.v1.ImportNetlist", { text: this.text, options: this.options(), dryRun: false })));
    this.last = r;
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "The netlist can't be imported.";
      return false;
    }
    status(r.ops.length ? `Netlist imported: ${count(r.ops.length, "change")}.` : "The netlist didn't change the board.");
    // pcbnew then moves the new footprints with the pointer; here they are selected, ready to move
    if (r.added?.length) await select(r.added);
    if (!r.errors) return true;
    // What went wrong stays to be read
    this.shell.cancel.textContent = "Close";
    this.report.set("Import results", r.report ?? []);
    this.status.textContent = `${r.ops.length ? "Imported, with" : "Nothing was imported:"} ${count(r.errors, "error")}. See the list below.`;
    this.shell.ok.disabled = true;
    return false;
  }
}

export class ImportSession {
  private readonly choice = new FileChoice(".ses", (file) => this.import(file));

  constructor(private readonly deps: BoardImportDeps) {}

  choose() {
    if (this.deps.session.readOnly) return this.deps.status("You can view this board but not change it.");
    this.choice.ask();
  }

  async import(file: File) {
    const { client, session, status } = this.deps;
    status(`Importing ${file.name}…`);
    const text = await file.text();
    let r = { ok: false, ops: [] } as Awaited<ReturnType<typeof client.request<"sharedcopper.board.v1.ImportSession">>>;
    await session.edit(async () => (r = await client.request("sharedcopper.board.v1.ImportSession", { text })));
    if (!r.ok) return status(`${file.name} can't be imported: ${r.error ?? "It isn't a valid Specctra session (.ses) file."}`);
    const did = [r.added && `${tracks(r.added)} added`, r.removed && `${r.added ? r.removed.toLocaleString("en-US") : tracks(r.removed)} removed`, r.moved && `${count(r.moved, "part")} moved`].filter((s): s is string => !!s);
    status(`${file.name} imported: ${did.length ? list(did) : "nothing changed"}.${r.skipped ? ` ${count(r.skipped, "item")} didn't match this board and ${r.skipped === 1 ? "was" : "were"} left out.` : ""}`);
  }
}
