// SPDX-License-Identifier: AGPL-3.0-or-later
//
// eeschema's Edit Symbol Library Links, as the third action of the Change Symbols panel: each library symbol the
// schematic's symbols name, with the symbols that use it, and another one to point them all to. The ones their library
// doesn't have come first, and Find Missing Symbols looks for a symbol of the same name in the other libraries. One edit
// (core-harness/src/sch_symbol_edits.h): the symbols take the new one's drawing and pins.

import type { CoreClient } from "../client";
import { Switch } from "../collab/controls";
import type { CollabSession } from "../collab/session";
import { h } from "../pages/ui";
import type { ReportLine, SchSymbolPick, SymbolLink } from "../protocol";
import type { SymbolLibrary } from "./symbol-chooser";
import { group } from "./update-panel";

export interface SymbolLinksDeps {
  core: CoreClient;
  schematic: CollabSession;
  library: SymbolLibrary;
  chooseSymbol(): Promise<SchSymbolPick | null>;
  /** The panel's status line and report. */
  say(text: string): void;
  report(lines: ReportLine[]): void;
}

interface Row {
  link: SymbolLink;
  el: HTMLElement;
  input: HTMLInputElement;
  /** Other libraries with a symbol of its name. */
  others: HTMLElement;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

let ids = 0;

export class SymbolLinks {
  readonly el: HTMLElement;
  readonly find: HTMLButtonElement;
  private readonly list = h("div", { className: "link-rows" });
  private readonly summary = h("div", { className: "dlg-note" });
  readonly updateFields = new Switch("Also reset fields (except Reference) from the new library symbols", false);
  rows: Row[] = [];

  /** @a onChange: a new link was typed or taken away. */
  constructor(
    private readonly deps: SymbolLinksDeps,
    private readonly onChange: () => void,
  ) {
    this.find = h("button", { type: "button", onclick: () => void this.findMissing() }, "Find Missing Symbols");
    this.el = h("div", { className: "symbol-links" }, group("Library Symbols", this.summary, this.find, this.list), group("Update Options", this.updateFields.el));
  }

  /** The schematic's links as they are now; what was typed for one that is still there stays. */
  async refresh() {
    const { core, library } = this.deps;
    await library.libraries.ready();
    let r = await core.request("sharedcopper.schchange.v1.Links", {});
    if (!r.ok) return this.deps.say(r.error);
    const missing = r.libraries.filter((l) => l.official && !l.available);
    if (missing.length) {
      // (a library the release does not have stays missing: its symbols aren't found)
      await Promise.all(missing.map((l) => library.fetch(l.official!).catch(() => undefined)));
      r = await core.request("sharedcopper.schchange.v1.Links", {});
      if (!r.ok) return this.deps.say(r.error);
    }
    const typed = new Map(this.rows.map((row) => [row.link.libId, row.input.value]));
    this.rows = [...r.links].sort((a, b) => Number(!!a.found) - Number(!!b.found)).map((link) => this.row(link, typed.get(link.libId) ?? ""));
    this.list.replaceChildren(...this.rows.map((row) => row.el));
    const lost = this.missing().length;
    this.summary.textContent = !this.rows.length ? "The schematic has no symbols." : lost ? `${count(lost, "library symbol")} of ${this.rows.length} can't be found.` : `${count(this.rows.length, "library symbol")}, all found.`;
    this.find.hidden = !lost;
    this.onChange();
  }

  private missing() {
    return this.rows.filter((row) => !row.link.found);
  }

  private row(link: SymbolLink, typed: string): Row {
    const id = `symlink-${++ids}`;
    const from = link.libId || "the symbols with no library";
    const input = h("input", { id, type: "text", autocomplete: "off", spellcheck: "false", placeholder: "library:symbol", "aria-label": `New library symbol for ${from}` });
    input.value = typed;
    input.addEventListener("keydown", (e) => e.stopPropagation());
    input.addEventListener("input", () => this.onChange());
    const others = h("div", { className: "link-others", hidden: true });
    const { references: refs } = link;
    const el = h(
      "div",
      { className: "link-row", "data-lib-id": link.libId },
      h("div", { className: "link-from" }, h("span", { className: "link-id", text: link.libId || "(no library)" }), !link.found && h("span", { className: "link-lost", text: "Not found" })),
      h("div", { className: "link-refs", text: `${refs.slice(0, 12).join(", ")}${refs.length > 12 ? `, and ${refs.length - 12} more` : ""}` }),
      h("div", { className: "entry-box" }, input, h("button", { type: "button", "aria-label": `Choose a new library symbol for ${from}`, onclick: () => void this.choose(row) }, "Choose…")),
      others,
    );
    const row: Row = { link, el, input, others };
    return row;
  }

  private async choose(row: Row) {
    const pick = await this.deps.chooseSymbol();
    if (pick) this.set(row, `${pick.lib}:${pick.name}`);
  }

  private set(row: Row, libId: string) {
    row.input.value = libId;
    this.onChange();
  }

  /** eeschema's Map Orphans: a symbol of the same name in another library, the project's own first. */
  private async findMissing() {
    const { library, say } = this.deps;
    this.find.disabled = true;
    try {
      await library.refresh();
      let found = 0;
      const missing = this.missing();
      for (const row of missing) {
        const name = row.link.libId.slice(row.link.libId.indexOf(":") + 1);
        const [first, ...more] = library.named(name).map((lib) => `${lib}:${name}`);
        if (!first) continue;
        found++;
        this.set(row, first);
        row.others.hidden = !more.length;
        row.others.replaceChildren(
          "Also in ",
          ...more.flatMap((libId, i) => [i ? ", " : "", h("button", { type: "button", className: "link-btn", onclick: () => this.set(row, libId) }, libId.slice(0, libId.indexOf(":")))]),
        );
      }
      const none = missing.length - found;
      say([found ? `Found ${found === 1 ? "a symbol" : `${found} symbols`} of the same name. Check the list, then click Apply.` : "", none ? `${count(none, "symbol")} ${none === 1 ? "isn't" : "aren't"} in any available library. Enter a replacement, click Choose…, or add the library in Manage Symbol Libraries.` : ""].filter(Boolean).join(" "));
    } catch (e) {
      say((e as Error).message);
    } finally {
      this.find.disabled = false;
    }
  }

  /** The links to change. */
  changes(): { from: string; to: string }[] {
    return this.rows.map((row) => ({ from: row.link.libId, to: row.input.value.trim() })).filter(({ from, to }) => to && to !== from);
  }

  /** Point the symbols to what was entered: one edit. */
  async apply() {
    const { core, schematic, library, say, report } = this.deps;
    const links = this.changes();
    const bad = this.rows.find(({ input }) => input.value.trim() && !/^[^:]+:[^:]+$/.test(input.value.trim()));
    if (bad) {
      say(`“${bad.input.value.trim()}” isn't a library link. Enter it as library:symbol, or click Choose….`);
      bad.input.focus();
      return null;
    }
    say("Changing library links…");
    // (A library that isn't here stays missing: the report says so)
    await Promise.all([...new Set(links.map(({ to }) => to.slice(0, to.indexOf(":"))))].map((lib) => library.ensure(lib).catch(() => undefined)));
    let messages: ReportLine[] = [];
    let processed = 0;
    const r = await schematic.edit(async () => {
      const res = await core.request("sharedcopper.schchange.v1.EditLinks", { links, updateFields: this.updateFields.get() });
      messages = res.messages ?? [];
      processed = res.processed ?? 0;
      return res;
    });
    report(messages);
    if (r.ok) await this.refresh();
    say(
      !r.ok
        ? `Couldn't change the library links${r.error ? `: ${r.error}` : ". Check the links, and try again."}`
        : processed
          ? `${count(processed, "symbol")} linked to ${processed === 1 ? "its" : "their"} new library symbol${processed === 1 ? "" : "s"}.`
          : "No symbols were changed. Check the messages below.",
    );
    return r;
  }
}
