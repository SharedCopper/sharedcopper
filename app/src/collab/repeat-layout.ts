// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Repeat Layout (DIALOG_MULTICHANNEL_REPEAT_LAYOUT) and its linked layouts: the layout of the selected
// footprints, or of a placement rule area, copied to the circuits that match. Which ones match and the copies are KiCad's
// (core-harness/src/layout_channels.h). The board shows the result while the dialog is open: a preview that only this
// page has (session.preview()), which becomes one edit with Repeat Layout and goes away with Cancel.

import type { CoreClient } from "../client";
import { iconButton } from "../library/properties-parts";
import { h } from "../pages/ui";
import type { ItemInfo, RepeatChannel, RepeatLayoutOptions, RepeatLayoutResult } from "../protocol";
import { Combo } from "./combo";
import { Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import { lookAround, type LookAroundView } from "./look-around";
import type { MenuItem } from "./menu";
import type { CollabSession } from "./session";
import type { SelectMoveTool } from "./tools";

type Box = [number, number, number, number];

export interface RepeatLayoutDeps {
  client: CoreClient;
  session: CollabSession;
  tool: SelectMoveTool;
  stage: HTMLElement;
  view: LookAroundView;
  /** Ring this part of the board (nm), or nothing. */
  ring(box: Box | null): void;
  centreOn(box: Box): void;
  status(text: string): void;
}

/** The choices, in KiCad's order: each one's key, its label, and the one it needs. */
const OPTIONS: [Exclude<keyof RepeatLayoutOptions, "anchor">, string, Exclude<keyof RepeatLayoutOptions, "anchor">?][] = [
  ["placement", "Footprint placement"],
  ["routing", "Tracks and vias"],
  ["connectedOnly", "Only tracks connected to the footprints", "routing"],
  ["other", "Zones, shapes, and text"],
];

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** "C1, C2, R1, R2, R3, and 8 more" */
const listed = (names: string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(names.length > 6 ? [...names.slice(0, 5), `${names.length - 5} more`] : names);

const REFUSED = "The layout can't be repeated.";

export class RepeatLayoutDialog {
  private readonly shell: DialogShell;
  private readonly source = h("p", { className: "dlg-note" });
  private readonly list = h("div", { className: "is-list rl-list", role: "group", "aria-label": "Copy to" });
  private readonly info = h("div", { className: "dlg-note is-info", role: "status" });
  private readonly all = h("button", { type: "button", text: "Select All" });
  private readonly loose = new Switch("Include circuits missing a footprint", false, () => this.changed());
  private readonly group = new Switch("Group each copy", false, () => this.changed());
  private readonly locked = new Switch("Change locked items", false, () => this.changed());
  private readonly link = new Switch("Keep layouts linked to update together", false, () => this.changed());
  private readonly options = new Map(
    OPTIONS.map(([key, label, needs]) => {
      const sw = new Switch(label, false, () => this.changed());
      sw.el.classList.toggle("dependent", !!needs);
      return [key, sw];
    }),
  );
  private readonly anchorHost = h("div", {});
  private anchor: Combo | null = null;
  private kiids: string[] = [];
  /** The circuits left out. */
  private readonly off = new Set<string>();
  /** What the core made of the choices (tests read it). */
  result: RepeatLayoutResult | null = null;
  private working: Promise<void> | null = null;
  private opening = false;
  private stale = false;
  private kept = false;

  constructor(private readonly d: RepeatLayoutDeps) {
    this.shell = new DialogShell("repeat-layout", "Repeat Layout", "Repeat Layout", () => this.submit(), "repeat-layout");
    this.shell.dialog.classList.add("side-dialog");
    lookAround(this.shell.dialog, d.stage, () => d.view);
    this.all.addEventListener("click", () => {
      const usable = this.usable();
      const every = this.chosen().length === usable.length;
      this.off.clear();
      if (every) for (const c of usable) this.off.add(c.id);
      this.changed();
    });
    this.shell.body.append(
      this.source,
      h("div", { className: "is-head" }, h("span", { className: "dlg-note", text: "Copy to" }), this.all),
      this.list,
      this.loose.el,
      h(
        "div",
        { className: "dlg-group", role: "group", "aria-label": "What to copy" },
        h("span", { className: "dlg-note", text: "What to copy" }),
        ...[...this.options.values()].map((s) => s.el),
      ),
      this.anchorHost,
      this.group.el,
      this.locked.el,
      this.link.el,
      this.info,
    );
    this.shell.dialog.addEventListener("close", () => {
      d.ring(null);
      if (!this.kept) void this.idle().then(() => d.session.endPreview(false));
    });
  }

  get shown() {
    return this.shell.dialog.open;
  }

  /** Repeat the layout of @a kiids: footprints, their group, or a placement rule area. */
  async open(kiids: string[]) {
    if (this.shown || this.opening) return;
    if (!kiids.length) return this.d.status("Select the footprints of a circuit first, or a placement rule area.");
    if (this.d.session.readOnly) return this.d.status("You can view this board but not change it.");
    this.opening = true;
    this.d.status("Finding circuits that match…");
    try {
      await this.idle();
      this.kiids = kiids;
      this.off.clear();
      this.kept = false;
      this.loose.set(false);
      const r = await this.d.session.preview(() => this.d.client.request("sharedcopper.edit.v1.RepeatLayout", { kiids }));
      if (!r.ok) {
        await this.d.session.endPreview(false);
        return this.d.status(r.error ?? REFUSED);
      }
      this.d.status("");
      for (const c of r.channels) if (c.ok && !c.on) this.off.add(c.id);
      this.link.set(r.link);
      this.group.set(r.options.group);
      this.locked.set(r.options.locked);
      for (const [key, sw] of this.options) sw.set(r.options[key]);
      const anchor = r.parts.find((p) => p.kiid === r.options.anchor) ?? r.parts[0];
      this.anchor = new Combo("Align copies by", r.parts.map((p) => p.ref), anchor?.ref ?? "", () => this.changed());
      this.anchorHost.replaceChildren(this.anchor.el);
      this.loose.el.hidden = r.from === "area";
      const parts = count(r.parts.length, "footprint");
      this.source.textContent = `Copies the layout of ${r.name ? `${r.name} (${parts})` : parts}: ${listed(r.parts.map((p) => p.ref))}.`;
      this.show(r);
      this.shell.open();
    } finally {
      this.opening = false;
    }
  }

  /** Resolves once the board shows what is chosen. */
  async idle() {
    while (this.working) await this.working;
  }

  private usable() {
    return (this.result?.channels ?? []).filter((c) => c.ok);
  }

  private chosen() {
    return this.usable().filter((c) => !this.off.has(c.id));
  }

  /** Something was chosen: the board shows it as soon as it can (only the last choice counts). */
  private changed() {
    this.stale = true;
    this.working ??= this.update().finally(() => {
      this.working = null;
      this.sync();
    });
    this.sync();
  }

  private async update() {
    while (this.stale && this.shown) {
      this.stale = false;
      const picked = Object.fromEntries([...this.options].map(([key, sw]) => [key, sw.get()])) as Omit<RepeatLayoutOptions, "anchor">;
      const ref = this.anchor?.get();
      const anchor = this.result?.parts.find((p) => p.ref === ref)?.kiid ?? this.result?.options.anchor ?? null;
      const ask = {
        kiids: this.kiids,
        off: [...this.off],
        loose: this.loose.get(),
        link: this.link.get(),
        options: { ...picked, group: this.group.get(), locked: this.locked.get(), anchor },
      };
      const r = await this.d.session.preview(() => this.d.client.request("sharedcopper.edit.v1.RepeatLayout", ask));
      this.shell.error.textContent = r.ok ? "" : (r.error ?? REFUSED);
      if (r.ok) this.show(r);
    }
  }

  private show(r: RepeatLayoutResult) {
    this.result = r;
    const channelAt = (el: Element | null) => el?.closest<HTMLElement>("[data-channel]")?.dataset.channel;
    const focused = channelAt(document.activeElement);
    const scrolled = this.list.scrollTop;
    this.list.replaceChildren(...r.channels.map((c) => this.row(c)));
    if (!r.channels.length)
      this.list.append(h("p", { className: "dlg-note", text: r.from === "area" ? "No other placement rule area matches this one." : "No other circuit on the board matches these footprints." }));
    this.list.scrollTop = scrolled;
    if (focused) this.list.querySelector<HTMLElement>(`[data-channel="${CSS.escape(focused)}"] .switch`)?.focus();
    this.sync();
  }

  private row(c: RepeatChannel) {
    const name = c.name || listed(c.refs);
    const sw = new Switch(name, c.ok && !this.off.has(c.id), (on) => {
      if (on) this.off.delete(c.id);
      else this.off.add(c.id);
      this.changed();
    });
    sw.el.disabled = !c.ok;
    const notes = [c.name ? listed(c.refs) : "", c.linked ? "Linked" : "", c.missing.length ? `Missing: ${listed(c.missing)}` : "", c.error, ...c.reasons].filter(Boolean);
    const box = () => this.d.tool.boxOf(c.parts);
    const find = iconButton(`Show ${name} on the board`, "show", () => void box().then((b) => this.d.centreOn(b)));
    const row = h(
      "div",
      { className: `rl-row${c.ok ? "" : " off"}`, "data-channel": c.id },
      sw.el,
      find,
      h("div", { className: "rl-notes" }, ...notes.map((text) => h("span", { text }))),
    );
    const ring = () => void box().then((b) => row.matches(":hover, :focus-within") && this.d.ring(b));
    row.addEventListener("pointerenter", ring);
    row.addEventListener("focusin", ring);
    for (const left of ["pointerleave", "focusout"]) row.addEventListener(left, () => this.d.ring(null));
    return row;
  }

  private sync() {
    const usable = this.usable();
    const on = this.chosen().length;
    this.all.textContent = usable.length && on === usable.length ? "Deselect All" : "Select All";
    this.all.disabled = !usable.length;
    for (const [key, , needs] of OPTIONS) if (needs) this.options.get(key)!.el.disabled = !this.options.get(needs)!.get();
    this.info.textContent = this.stale || this.working ? "Updating the preview…" : on ? `The board shows a preview of ${count(on, "copy", "copies")}.` : usable.length ? "Turn on at least one circuit to copy to." : "";
    this.shell.ok.disabled = !on;
  }

  private async submit() {
    await this.idle();
    const r = this.result;
    if (!r?.ops.length) {
      this.shell.error.textContent = "The copies already match, so there is nothing to change.";
      return false;
    }
    this.kept = true;
    const kept = await this.d.session.endPreview(true);
    if (r.created) await this.d.tool.select([r.created]);
    this.d.status(kept.ok ? `Repeated the layout on ${count(this.chosen().length, "circuit")}` : (kept.error ?? REFUSED));
    return true;
  }
}

/** Repeat Layout and what goes with it, in the selection's menu. */
export class RepeatLayoutCommands {
  readonly dialog: RepeatLayoutDialog;

  constructor(private readonly d: RepeatLayoutDeps) {
    this.dialog = new RepeatLayoutDialog(d);
  }

  /** What fits @a selected: the layout's own entries, and those that select. */
  async menu(selected: ItemInfo[]): Promise<{ layout: MenuItem[]; select: MenuItem[] }> {
    if (!selected.some((i) => i.class === "FOOTPRINT" || i.class === "PCB_GROUP" || i.class === "ZONE")) return { layout: [], select: [] };
    const { parts, areas, linked } = await this.d.client.request("sharedcopper.edit.v1.LinkedLayouts", { kiids: selected.map((i) => i.kiid) });
    return {
      layout: [
        ...(parts || areas ? [{ id: "repeat:layout", label: "Repeat Layout…", icon: "repeatLayout" } satisfies MenuItem] : []),
        ...(linked === 1 ? [{ id: "repeat:update", label: "Update Linked Layouts", icon: "refresh" } satisfies MenuItem] : []),
        ...(linked ? [{ id: "repeat:unlink", label: linked === 1 ? "Unlink Layout" : "Unlink Layouts", icon: "unlink" } satisfies MenuItem] : []),
      ],
      select: parts
        ? [
            { id: "repeat:grow", label: "Repeating Neighbors" },
            { id: "repeat:largest", label: "Whole Repeating Circuit" },
          ]
        : [],
    };
  }

  /** Run a menu entry. False: it isn't one of these. */
  async run(id: string): Promise<boolean> {
    if (!id.startsWith("repeat:")) return false;
    const { client, session, tool, status } = this.d;
    const kiids = [...tool.selection];
    switch (id) {
      case "repeat:layout":
        await this.dialog.open(kiids);
        return true;
      case "repeat:update": {
        const r = await session.edit(() => client.request("sharedcopper.edit.v1.UpdateLinkedLayouts", { kiids }));
        const skipped = r.skipped?.length ? `. Not updated: ${r.skipped.join("; ")}` : "";
        status(r.ok ? (r.updated ? `Updated ${count(r.updated, "linked layout")}${skipped}` : `No linked layout was updated${skipped}`) : (r.error ?? "The linked layouts can't be updated."));
        return true;
      }
      case "repeat:unlink": {
        const r = await session.edit(() => client.request("sharedcopper.edit.v1.UnlinkLayouts", { kiids }));
        status(r.ok ? "Unlinked from the other layouts" : (r.error ?? "The selected layouts can't be unlinked."));
        return true;
      }
      case "repeat:grow":
      case "repeat:largest": {
        const r = await client.request("sharedcopper.select.v1.Repeating", { kiids, largest: id === "repeat:largest" });
        if (r.ok) await tool.select(r.kiids ?? kiids);
        status(r.ok ? `Selected ${count(r.kiids?.length ?? 0, "footprint")}` : (r.error ?? "Nothing larger repeats on the board."));
        return true;
      }
    }
    return false;
  }
}
