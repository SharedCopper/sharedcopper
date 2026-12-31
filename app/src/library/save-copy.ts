// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Save a Copy: the part shown, under a name of its choice, into another library of the project's, its
// organization's, or the user's own, or into a new one. The server puts it there (server/src/library-parts.ts), so that library needn't be open anywhere.

import { DialogShell } from "../collab/dialog-shell";
import { LibraryPicker, refuseEntry } from "../collab/library-picker";
import { api, h } from "../pages/ui";
import { userLibrariesChanged, type LibraryAt } from "../libraries";
import { openedFrom } from "../placed";
import { libraryUrl, orgLibraryUrl, userLibraryUrl, type LibraryPageKind, type RepoInfo } from "../repo-urls";

/** Whose libraries a copy may go into. */
interface Owner {
  /** The project's id, or an organization's (ownerOf()); "": the user. */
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
  /** The organization whose libraries are used here (null: none's). */
  org: string | null;
  /** Where the library shown is: it isn't offered (that's Duplicate). */
  here: LibraryAt | null;
  /** The placed item this page was opened from (placed.ts): the copy's page offers to use it there. */
  placedItem: string | null;
  /** The user's name, for a server without accounts. */
  user(): Promise<string>;
  status(text: string): void;
  /** The copy is there, and this page stays. */
  onSaved?(): void;
}

const orgId = (slug: string) => `org:${slug}`;
/** The Owner.id of the library at @a at. */
const ownerOf = (at: LibraryAt) => ("project" in at ? at.project : "org" in at ? orgId(at.org) : "user" in at ? "" : null);

export const libraryName = (path: string) => path.split("/").at(-1)!.replace(/\.(kicad_sym(dir)?|pretty)$/i, "");

/** The library a file is in, of @a kind; null: none. */
function libraryAt(kind: LibraryPageKind, path: string) {
  const m = (kind === "symbols" ? /^((?:.*\/)?[^/]+\.kicad_symdir)\/[^/]+\.kicad_sym$/i : /^((?:.*\/)?[^/]+\.pretty)\/[^/]+\.kicad_mod$/i).exec(path);
  return m ? m[1] : kind === "symbols" && /\.kicad_sym$/i.test(path) ? path : null;
}

/** Whose libraries the user may add to from here: the project's (or, from one of KiCad's libraries, each project's in the
 *  repo), its organization's, and their own. */
export async function owners({ kind, repo, project, org, here }: Pick<SaveCopyDeps, "kind" | "repo" | "project" | "org" | "here">): Promise<Owner[]> {
  const libraries = (owner: string, files: { path: string }[]) =>
    [...new Set(files.map((f) => libraryAt(kind, f.path)).filter((p) => p !== null))].filter((p) => !here || !("path" in here) || ownerOf(here) !== owner || here.path !== p).sort((a, b) => libraryName(a).localeCompare(libraryName(b)));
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
  const owned = (at: string) =>
    api<{ name: string; write: boolean; files: { path: string }[] }>(at).catch((e: Error & { status?: number }) => {
      if ([400, 401, 404].includes(e.status ?? 0)) return null; // signed out, a server without accounts, or not a member
      throw e;
    });
  const orgApi = org && `/api/orgs/${encodeURIComponent(org)}/libraries`;
  const [ours, mine] = await Promise.all([orgApi ? owned(orgApi) : null, owned("/api/me/libraries")]);
  const shared: Owner | null = ours?.write
    ? { id: orgId(org!), label: ours.name, libraries: libraries(orgId(org!), ours.files), save: `${orgApi}/parts`, url: (path, part) => orgLibraryUrl(org!, kind, path, part) }
    : null;
  const user: Owner | null = mine && { id: "", label: "All My Projects", libraries: libraries("", mine.files), save: "/api/me/libraries/parts", url: (path, part) => userLibraryUrl(kind, path, part) };
  return [...found, shared, user].filter((o) => o !== null);
}

export async function saveCopy(d: SaveCopyDeps, part: { name: string; text: () => Promise<string> }) {
  const all = await owners(d);
  if (!all.length) return d.status("Sign in to save a copy to your own libraries.");
  const name = h("input", { type: "text", value: part.name, autocomplete: "off", spellcheck: "false" });
  const libraries = all.flatMap((o) => o.libraries.map((path) => ({ owner: o.id, name: libraryName(path), path })));
  const picker = new LibraryPicker("save-copy", all, libraries, `sharedcopper.saveCopy.${d.kind}`);
  const { created } = picker;

  // ---- Saving
  let opens = true;
  const refuse = (at: HTMLInputElement, why: string, suggested = false) => refuseEntry(shell.error, at, why, suggested);
  // (What was wrong is over once it's typed again)
  const again = () => {
    for (const i of [name, created]) i.removeAttribute("aria-invalid");
    shell.error.textContent = "";
  };
  for (const i of [name, created]) i.addEventListener("input", again);
  const shell = new DialogShell("save-copy", "Save a Copy", "Save and Open", async () => {
    again();
    if (!name.value.trim()) return refuse(name, `The ${d.noun} needs a name.`);
    const { owner, place, create } = picker.picked;
    if (!place && !create) return refuse(created, "The new library needs a name.");
    const to = all.find((o) => o.id === owner)!;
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
    picker.remember(to.id, saved.path);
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
  shell.body.append(h("label", { className: "field" }, h("span", { text: "Name" }), name), ...picker.el);
  shell.dialog.addEventListener("close", () => shell.dialog.remove());
  shell.open();
  picker.start();
  name.select();
}
