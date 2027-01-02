// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Pin Planner's section for the chip modules that the project has of its own (../chip-modules.ts): which there are,
// what each is for on this schematic, and adding and removing one. Adding asks first: it says what was read, and that
// nobody has checked it.

import { isFor } from "../../../chips/check.ts";
import type { Chip } from "../../../chips/format.ts";
import type { Found } from "../../../chips/modules/index.ts";
import { type ChipModules, moduleIn } from "../chip-modules";
import { icon } from "../icons";
import { h } from "../pages/ui";
import type { SchPart } from "../protocol";

export interface ChipModulesHost {
  modules: ChipModules;
  /** The schematic's parts, and the chip that each is now, if it is one. */
  parts(): { part: SchPart; is?: Found }[];
  readOnly(): boolean;
  /** Show the panel again. @a focus: the control's data-key. */
  changed(focus?: string): void;
  /** The project's modules are others now: the chips are looked up again. */
  reload(): Promise<void>;
  onMessage(text: string): void;
}

const both = new Intl.ListFormat("en-US", { type: "conjunction" });
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class ChipModulesSection {
  /** What was chosen: being read, a chip to add, or what is wrong with it. */
  private chosen: { file: string; chip?: Chip; wrong?: string[] } | null = null;
  /** The module that may be removed, by its path. */
  private removing: string | null = null;
  private busy = false;
  private readonly input = h("input", { type: "file", hidden: true, accept: ".js,.mjs,.json", "aria-label": "Choose a chip module" });

  constructor(private readonly host: ChipModulesHost) {
    this.input.addEventListener("change", () => {
      const file = this.input.files?.[0];
      this.input.value = "";
      if (file) void this.choose(file);
    });
  }

  /** Read a file that somebody chose, and ask whether to add it. */
  async choose(file: File) {
    const chosen: NonNullable<typeof this.chosen> = { file: file.name };
    this.chosen = chosen;
    this.removing = null;
    this.host.changed();
    try {
      const chip = await moduleIn(file);
      await this.host.modules.load(); // (What it would replace: somebody may have pushed one)
      chosen.chip = chip;
    } catch (e) {
      chosen.wrong = message(e).split("\n");
    }
    if (this.chosen === chosen) this.host.changed(chosen.chip ? "module-cancel" : "module-add");
  }

  private cancel() {
    this.chosen = null;
    this.removing = null;
    this.host.changed("module-add");
  }

  private async does(what: () => Promise<void>, done: string, failed: string) {
    this.busy = true;
    this.host.changed();
    try {
      await what();
      this.chosen = null;
      this.removing = null;
      this.host.onMessage(done);
    } catch (e) {
      this.host.onMessage(`${failed}: ${message(e)}`);
    }
    this.busy = false;
    await this.host.reload();
    this.host.changed("module-add");
  }

  private button(text: string, key: string, run: () => void, className = "") {
    return h("button", { type: "button", className, text, "data-key": key, disabled: this.busy, onclick: run });
  }

  private note(text: string, className = "") {
    return h("div", { className: `pins-note ${className}`.trim(), text });
  }

  /** The references of the parts that are a chip by the module at @a path. */
  private usedBy(path: string) {
    return this.host.parts().flatMap(({ part, is }) => (is?.module === path ? [part.ref] : []));
  }

  render(): HTMLElement {
    const { modules } = this.host;
    const box = h("div", { className: "pins-settings pins-modules" }, h("div", { className: "props-group", text: "Chip Modules" }));
    const may = !this.host.readOnly();
    if (!modules.all.length) box.append(this.note(`A chip module tells the planner what a chip's pins can do.${may ? " Add one for a chip it doesn't know." : " This project has none of its own."}`));
    for (const m of modules.all) box.append(this.row(m, may));
    const { chosen } = this;
    if (chosen && may) box.append(chosen.chip ? this.question(chosen.chip) : chosen.wrong ? this.wrong(chosen.file, chosen.wrong) : this.note(`Reading ${chosen.file}…`));
    if (may && !chosen?.chip) box.append(h("div", { className: "props-actions" }, this.button("Add Chip Module…", "module-add", () => this.input.click()), this.input));
    return box;
  }

  private row(m: ChipModules["all"][number], may: boolean) {
    const { modules } = this.host;
    const file = m.path.split("/").at(-1)!;
    const name = "chip" in m ? m.chip.name : file;
    const row = h("div", { className: "pins-module", "data-module": m.path });
    const head = h("div", { className: "pins-use-head" }, h("span", { className: "pins-signal", text: name }), "chip" in m ? h("span", { className: "pins-kind", text: m.chip.maker }) : null);
    if (may) head.append(h("button", { type: "button", className: "icon-btn", "aria-label": `Remove ${name}…`, "data-key": `module-remove-${m.path}`, disabled: this.busy, onclick: () => ((this.removing = m.path), (this.chosen = null), this.host.changed("module-cancel")) }, icon("close")));
    row.append(head);
    const used = this.usedBy(m.path);
    if ("problems" in m) row.append(this.note(`Can't be used: ${m.problems[0]}${m.problems.length > 1 ? ` (and ${m.problems.length - 1} more)` : ""}`, "pins-avoid"));
    else row.append(this.note(used.length ? `Used for ${both.format(used)}.` : "No chip on this schematic uses it."));
    if (this.removing === m.path && may)
      row.append(
        this.ask(
          [`Remove ${name} from this project for everyone?${used.length ? ` ${both.format(used)} will keep ${used.length > 1 ? "their plans, but the planner can't show or change them" : "its plan, but the planner can't show or change it"} without a module for that chip.` : ""}`],
          this.button("Remove", "module-confirm", () => void this.does(() => modules.remove(m.path), `Removed the chip module ${name}.`, `Couldn't remove ${name}`), "danger"),
        ),
      );
    return row;
  }

  private ask(lines: string[], confirm: HTMLElement, title?: string) {
    return h(
      "div",
      { className: "dlg-confirm", role: "group" },
      title ? h("div", { className: "pins-signal", text: title }) : null,
      ...lines.map((text) => h("div", { text })),
      h("div", { className: "dlg-actions" }, this.button("Cancel", "module-cancel", () => this.cancel()), confirm),
    );
  }

  private question(chip: Chip) {
    const { modules } = this.host;
    const mine = this.host.parts().filter(({ part }) => isFor(chip, part));
    const refs = (some: typeof mine) => both.format(some.map(({ part }) => part.ref));
    const ours = mine.filter(({ is }) => is && !is.module);
    const lines = [
      `Packages: ${both.format(chip.packages.map((p) => p.name))}.`,
      mine.length ? `On this schematic, it is for ${refs(mine)}.` : `No chip on this schematic matches it. It is for ${both.format(chip.packages.flatMap((p) => p.parts))}.`,
      ...(ours.length ? [`It replaces SharedCopper's own module for ${refs(ours)}.`] : []),
      ...modules.replacedBy(chip).map((m) => `It replaces ${m.path}, which this project has now.`),
      "SharedCopper checked only the module's format, not its pins. Compare it with the datasheet before you rely on it.",
    ];
    const add = this.button("Add to Project", "module-confirm", () => void this.does(() => modules.add(chip), `Added the chip module ${chip.name}.`, `Couldn't add ${chip.name}`), "primary-btn");
    return this.ask(lines, add, `${chip.name} (${chip.maker})`);
  }

  private wrong(file: string, problems: string[]) {
    return h("div", { className: "dlg-error", role: "alert" }, h("div", { text: `Can't add ${file}:` }), ...problems.map((text) => h("div", { text })));
  }
}
