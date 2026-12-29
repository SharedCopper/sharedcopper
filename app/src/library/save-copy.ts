// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Save a Copy: the part shown, under a name of its choice, into another library of the project's or the user's own, or
// into a new one. The server puts it there (server/src/library-parts.ts), so that library needn't be open anywhere.

import { Segmented } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import { breakable } from "../collab/part-list";
import { iconSvg } from "../icons";
import { api, h } from "../pages/ui";
import { userLibrariesChanged } from "../libraries";
import { openedFrom } from "../placed";
import { libraryUrl, userLibraryUrl, type LibraryPageKind, type RepoInfo } from "../repo-urls";

/** Whose libraries a copy may go into. */
interface Owner {
  /** The project's id; "": the user. */
  id: string;
  label: string;
  /** Its libraries' paths. */
  libraries: string[];
  save: string;
  url(path: string, part: string): string;
}

export interface SaveCopyDeps {
  kind: LibraryPageKind;
  noun: string;
  repo: RepoInfo | null;
  /** The project whose library this is, if it's one's: the others of the repo aren't offered. */
  project: string | null;
  /** Where the library shown is: it isn't offered (that's Duplicate). */
  here: { owner: string; path: string } | null;
  /** The placed item this page was opened from (placed.ts): the copy's page offers to use it there. */
  placedItem: string | null;
  /** The user's name, for a server without accounts. */
  user(): Promise<string>;
  status(text: string): void;
  /** The copy is there, and this page stays. */
  onSaved?(): void;
}

const libraryName = (path: string) => path.split("/").at(-1)!.replace(/\.(kicad_sym(dir)?|pretty)$/i, "");

/** The library a file is in, of @a kind; null: none. */
function libraryAt(kind: LibraryPageKind, path: string) {
  const m = (kind === "symbols" ? /^((?:.*\/)?[^/]+\.kicad_symdir)\/[^/]+\.kicad_sym$/i : /^((?:.*\/)?[^/]+\.pretty)\/[^/]+\.kicad_mod$/i).exec(path);
  return m ? m[1] : kind === "symbols" && /\.kicad_sym$/i.test(path) ? path : null;
}

/** Whose libraries the user may add to from here: the project's (or, from one of KiCad's libraries, each project's in the
 *  repo) and their own. */
async function owners({ kind, repo, project, here }: SaveCopyDeps): Promise<Owner[]> {
  const libraries = (owner: string, files: { path: string }[]) =>
    [...new Set(files.map((f) => libraryAt(kind, f.path)).filter((p) => p !== null))].filter((p) => here?.owner !== owner || here.path !== p).sort((a, b) => libraryName(a).localeCompare(libraryName(b)));
  const projects = (repo?.projects ?? []).filter((p) => !project || p.id === project);
  const found = await Promise.all(
    projects.map(async (p): Promise<Owner | null> => {
      const at = `/api/projects/${encodeURIComponent(p.id)}`;
      const { files, write } = await api<{ files: { path: string }[]; write: boolean }>(at);
      if (!write) return null;
      const label = projects.length > 1 ? (p.title ?? p.name) : "This Project";
      return { id: p.id, label, libraries: libraries(p.id, files), save: `${at}/library/parts`, url: (path, part) => libraryUrl(repo!.url, kind, p.dirPath, path, part) };
    }),
  );
  const mine = await api<{ files: { path: string }[] }>("/api/me/libraries").catch((e: Error & { status?: number }) => {
    if (e.status === 401 || e.status === 400) return null; // signed out, or a server without accounts
    throw e;
  });
  const user: Owner | null = mine && { id: "", label: "All My Projects", libraries: libraries("", mine.files), save: "/api/me/libraries/parts", url: (path, part) => userLibraryUrl(kind, path, part) };
  return [...found, user].filter((o) => o !== null);
}

function newIcon() {
  const icon = h("span", { className: "save-copy-plus", "aria-hidden": "true" });
  icon.innerHTML = iconSvg("plus");
  return icon;
}

/** Where the last copy went ("<owner> <path>"), offered first next time. */
const lastKey = (kind: LibraryPageKind) => `sharedcopper.saveCopy.${kind}`;

export async function saveCopy(d: SaveCopyDeps, part: { name: string; text: () => Promise<string> }) {
  const all = await owners(d);
  if (!all.length) return d.status("Sign in to save a copy to your own libraries.");
  const input = (value: string) => h("input", { type: "text", value, autocomplete: "off", spellcheck: "false" });
  const name = input(part.name);
  const created = input("");
  const owner = new Segmented<string>("Available in", all.map((o) => [o.id, o.label]), all[0].id);
  owner.el.classList.add("compact", "wrap");

  // ---- The libraries, and a new one last
  const places = [...all.flatMap((o) => o.libraries.map((path) => ({ owner: o, path }))), null];
  let last = "";
  try {
    last = localStorage.getItem(lastKey(d.kind)) ?? "";
  } catch {
    // private window: nothing remembered
  }
  let at = Math.max(0, places.findIndex((p) => p && `${p.owner.id} ${p.path}` === last));
  const fresh = h(
    "div",
    { className: "save-copy-new" },
    h("label", { className: "field" }, h("span", { text: "Library name" }), created),
    all.length > 1 ? h("div", { className: "field" }, h("span", { text: "Available in" }), owner.el) : false,
  );
  const options = places.map((p, i) =>
    h(
      "div",
      { className: "sym-option", role: "option", id: `save-copy-${i}`, onclick: () => pick(i, true) },
      p ? h("span", { className: "sym-name" }, ...breakable(libraryName(p.path))) : h("span", { className: "sym-name save-copy-fresh" }, newIcon(), "New library…"),
      p && all.length > 1 && h("span", { className: "sym-descr", text: p.owner.label }),
    ),
  );
  const list = h("div", { className: "sym-list save-copy-list", role: "listbox", tabindex: "0", "aria-label": "Library" }, ...options);
  const pick = (i: number, chosen = false) => {
    at = i;
    options.forEach((o, n) => o.setAttribute("aria-selected", String(n === i)));
    list.setAttribute("aria-activedescendant", options[i].id);
    options[i].scrollIntoView({ block: "nearest" });
    fresh.hidden = places[i] !== null;
    if (chosen && !places[i]) created.focus();
  };
  list.addEventListener("keydown", (e) => {
    const to: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: places.length - 1 };
    if (to[e.key] === undefined || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    pick(Math.max(0, Math.min(places.length - 1, to[e.key])));
  });

  // ---- Saving
  let opens = true;
  /** Say why it isn't saved, at the entry it's about. @a suggested: that entry has a name now that would do. */
  const refuse = (at: HTMLInputElement, why: string, suggested = false) => {
    shell.error.textContent = why;
    shell.error.classList.toggle("note", suggested);
    if (!suggested) at.setAttribute("aria-invalid", "true");
    at.setAttribute("aria-describedby", shell.error.id);
    at.focus();
    at.select();
    return false;
  };
  // (What was wrong is over once it's typed again)
  const again = () => {
    for (const i of [name, created]) i.removeAttribute("aria-invalid");
    shell.error.textContent = "";
  };
  for (const i of [name, created]) i.addEventListener("input", again);
  const shell = new DialogShell("save-copy", "Save a Copy", "Save and Open", async () => {
    again();
    if (!name.value.trim()) return refuse(name, `The ${d.noun} needs a name.`);
    const place = places[at];
    const create = created.value.trim();
    if (!place && !create) return refuse(created, "The new library needs a name.");
    const to = place?.owner ?? all.find((o) => o.id === owner.get())!;
    const body = { kind: d.kind, name: name.value.trim(), text: await part.text(), author: await d.user(), ...(place ? { path: place.path } : { create }) };
    let saved: { path: string; name: string };
    try {
      saved = await api(to.save, { body });
    } catch (e) {
      const { message, body } = e as Error & { body?: { free?: string } };
      if (!body?.free) return refuse(place ? name : created, message);
      name.value = body.free;
      return refuse(name, `${message} You can use ${body.free}.`, true);
    }
    try {
      localStorage.setItem(lastKey(d.kind), `${to.id} ${saved.path}`);
    } catch {
      // private window: not remembered
    }
    if (!to.id) userLibrariesChanged();
    d.status(`Saved ${saved.name} in ${libraryName(saved.path)}`);
    const url = to.url(saved.path, saved.name);
    if (opens) location.href = d.placedItem ? openedFrom(url, d.placedItem) : url;
    else d.onSaved?.();
    return true;
  });
  shell.ok.addEventListener("click", () => (opens = true));
  shell.error.id = "save-copy-error";
  const stay = h("button", { type: "button", text: "Save", onclick: () => ((opens = false), shell.form.requestSubmit()) });
  shell.ok.before(stay);
  shell.body.append(h("label", { className: "field" }, h("span", { text: "Name" }), name), h("div", { className: "field" }, h("span", { text: "Library" }), list), fresh);
  shell.dialog.addEventListener("close", () => shell.dialog.remove());
  shell.open();
  pick(at);
  name.select();
}
