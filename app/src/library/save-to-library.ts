// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Save Symbols to Library and Save Footprints to Library (eeschema's Export Symbols, pcbnew's Export Footprints; here the ⋯
// menu): the parts of a schematic or a board, each once, into a library of the project's, its organization's, or the user's
// own, or into a new one. The core says which parts they are (core-harness/src/design_parts.h), and the server puts them there
// (server/src/library-parts.ts). The design's items can then be told that they come from that library: one op group.

import type { CoreClient } from "../client";
import { Segmented, Switch } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import { LibraryPicker, refuseEntry } from "../collab/library-picker";
import type { CollabSession } from "../collab/session";
import { PageLibraries, userLibrariesChanged } from "../libraries";
import { api, h } from "../pages/ui";
import type { DesignPart } from "../protocol";
import type { RepoInfo } from "../repo-urls";
import { libraryName, owners } from "./save-copy";

const WORDS = {
  symbols: { noun: "symbol", design: "schematic", title: "Save Symbols to Library" },
  footprints: { noun: "footprint", design: "board", title: "Save Footprints to Library" },
} as const;

const REQUESTS = {
  symbols: { parts: "sharedcopper.schchange.v1.Parts", link: "sharedcopper.schchange.v1.LinkParts" },
  footprints: { parts: "sharedcopper.edit.v1.FootprintParts", link: "sharedcopper.edit.v1.LinkFootprints" },
} as const;

export interface SaveToLibraryDeps {
  kind: keyof typeof WORDS;
  core: CoreClient;
  session: CollabSession;
  repo: RepoInfo | null;
  /** The project's id (null: a board alone). */
  project: string | null;
  org: string | null;
  /** The ids of what is selected. */
  selected: string[];
  /** The user's name, for a server without accounts. */
  user(): Promise<string>;
  status(text: string): void;
}

interface Saved {
  path: string;
  nickname: string | null;
  added: number;
  replaced: number;
  same: number;
  kept: number;
  /** Of a new library of the project's: the import that added it, and its files. */
  import?: number | null;
  files?: string[];
}

const count = (n: number, noun: string) => `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;

/** "C1, C2, and C3", or the first ones and how many more. */
function listed(names: string[], most = 6) {
  const shown = names.length > most ? [...names.slice(0, most - 1), `${names.length - most + 1} more`] : names;
  return shown.length < 3 ? shown.join(" and ") : `${shown.slice(0, -1).join(", ")}, and ${shown.at(-1)}`;
}

export async function saveToLibrary(d: SaveToLibraryDeps) {
  const { kind, core, session } = d;
  const { noun, design, title } = WORDS[kind];
  const scope = (selected: string[] | null, power: boolean) => ({ ...(selected ? { selected } : {}), ...(kind === "symbols" ? { power } : {}) });
  const ask = async (selected: string[] | null, power: boolean) => {
    const r = await core.request(REQUESTS[kind].parts, scope(selected, power));
    if (!r.ok) throw new Error(r.error);
    return r;
  };
  const [all, picked, to] = await Promise.all([ask(null, false), d.selected.length ? ask(d.selected, false) : null, owners({ ...d, here: null })]);
  if (!all.parts.length && !all.power) return d.status(`The ${design} has no ${kind} to save.`);
  if (!to.length) return d.status(`Sign in to save ${kind} to your own libraries.`);

  /** Only what is selected (if there are parts in it). */
  let selected = picked && (picked.parts.length || picked.power) ? d.selected : null;
  let parts: DesignPart[] = [];

  // ---- The dialog
  const note = h("p", { className: "dlg-note", role: "status" });
  const changed = h("p", { className: "dlg-note" });
  const power = new Switch("Power symbols too", false, () => void recount());
  const which = new Segmented<"all" | "selected">("Save", [["selected", "Selected"], ["all", `All ${kind === "symbols" ? "Symbols" : "Footprints"}`]], selected ? "selected" : "all", (v) => {
    selected = v === "selected" ? d.selected : null;
    void recount();
  });
  which.el.classList.add("compact");
  const link = new Switch(`Link the ${design}'s ${kind} to this library`, true);
  // (Shown once the library is known to have other parts of these names)
  const there = new Segmented<"keep" | "replace">("Parts already there", [["keep", "Keep Them"], ["replace", "Replace Them"]], "keep");
  there.el.classList.add("compact");
  const clash = h("div", { className: "field", hidden: true }, h("span", { text: `${kind === "symbols" ? "Symbols" : "Footprints"} already there` }), there.el);
  const again = () => {
    picker.created.removeAttribute("aria-invalid");
    shell.error.textContent = "";
    clash.hidden = true;
  };
  const libraries = to.flatMap((o) => o.libraries.map((path) => ({ owner: o.id, name: libraryName(path), path })));
  const picker = new LibraryPicker("save-parts", to, libraries, `sharedcopper.saveCopy.${kind}`, () => again());

  let asked = 0;
  const recount = async () => {
    const mine = ++asked;
    again();
    const r = await ask(selected, power.get());
    if (mine !== asked) return;
    parts = r.parts;
    power.el.hidden = kind !== "symbols" || (!r.power && !power.get());
    const items = parts.reduce((n, p) => n + p.count, 0);
    const unnamed = r.unnamed ? ` ${count(r.unnamed, noun)} without a name ${r.unnamed === 1 ? "is" : "are"} left out.` : "";
    note.textContent = parts.length ? `Saves ${count(parts.length, `library ${noun}`)}, used by ${count(items, noun)} in the ${design}.${unnamed}` : `No ${kind} to save.${unnamed}`;
    const other = parts.flatMap((p) => p.changed);
    changed.textContent = `${listed(other)} ${other.length === 1 ? "differs" : "differ"} from the other ${kind} of the same name. The version used most is saved.`;
    changed.hidden = !other.length;
    shell.ok.disabled = !parts.length;
  };

  const save = async () => {
    const { owner, place, create } = picker.picked;
    if (!place && !create) return refuseEntry(shell.error, picker.created, "The new library needs a name.");
    const at = to.find((o) => o.id === owner)!;
    const body = {
      kind,
      parts: parts.map(({ name, text }) => ({ name, text })),
      author: await d.user(),
      ...(place ? { path: place.path } : { create }),
      ...(clash.hidden ? {} : { there: there.get() }),
    };
    shell.error.textContent = "";
    let saved: Saved;
    try {
      saved = await api(at.save, { body });
    } catch (e) {
      const { message, body } = e as Error & { body?: { there?: string[] } };
      if (!body?.there) {
        if (!place) return refuseEntry(shell.error, picker.created, message);
        shell.error.textContent = message;
        return false;
      }
      shell.error.textContent = `${body.there.length === 1 ? message : `${message.replace(/\.$/, "")}: ${listed(body.there)}.`} Choose which ones stay, then save again.`;
      clash.hidden = false;
      clash.scrollIntoView({ block: "nearest" });
      return false;
    }
    picker.remember(at.id, saved.path);
    // The new parts into this page's core: Update from Library has them at once
    if (d.project && at.id === d.project) {
      if (saved.import && saved.files) await PageLibraries.of(core).projectFilesChanged(d.project, { import: saved.import, files: saved.files });
      else await PageLibraries.of(core).refreshProject(d.project, saved.path);
    }
    if (!at.id) {
      userLibrariesChanged();
      void PageLibraries.of(core).user.refresh();
    }
    const library = libraryName(saved.path);
    const what = [
      saved.added && `${saved.added} added`,
      saved.replaced && `${saved.replaced} replaced`,
      saved.same && `${saved.same} already there`,
      saved.kept && `${saved.kept} kept as ${saved.kept === 1 ? "it was" : "they were"}`,
    ].filter(Boolean);
    let said = `Saved to ${library}: ${what.join(", ")}.`;
    if (link.get() && !session.locked) {
      if (!saved.nickname) said += ` The ${kind} aren't linked to it, because it isn't in the project's library table. Add it in Manage ${kind === "symbols" ? "Symbol" : "Footprint"} Libraries… to link them.`;
      else {
        const links = parts.flatMap((p) => p.from.map((from) => ({ from, to: `${saved.nickname}:${p.name}` })));
        const r = await session.edit(() => core.request(REQUESTS[kind].link, { links, ...scope(selected, power.get()) }));
        if (!r.ok) said += ` The ${kind} couldn't be linked to it: ${r.error}`;
      }
    }
    d.status(said);
    return true;
  };
  const shell = new DialogShell("save-parts", title, "Save", save, "save-to-library");
  shell.error.id = "save-parts-error";
  for (const e of ["input", "change"]) picker.created.addEventListener(e, again);
  shell.body.append(
    ...(selected ? [which.el] : []),
    note,
    changed,
    power.el,
    ...picker.el,
    clash,
    ...(session.locked ? [] : [link.el, h("p", { className: "dlg-note", text: `${kind === "symbols" ? "Update Symbols from Library" : "Update from Library"} then uses this library. How the ${kind} look doesn't change.` })]),
  );
  changed.hidden = true;
  shell.dialog.addEventListener("close", () => shell.dialog.remove());
  await recount();
  shell.open();
  picker.start();
  picker.list.focus();
}
