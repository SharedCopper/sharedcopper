// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /<repo path>/-/files[/<folder>]: Project Files (P6 c): every file of the repository as it is now, KiCad's and any others
// (a README, firmware, documents). Each opens where it's edited, downloads, and, for editors, can be deleted; files
// dropped on the page or chosen go into the folder shown. What a drop would change in the schematic, the board, or files
// already here is shown first (import-plan.ts, the server's dry run).

import type { Me, ProjectFiles } from "../account-types";
import { formatBytes } from "../bytes";
import { planChanges, planReloads, planRows, readDrop, type Chosen, type ImportAnswer } from "../collab/import-plan";
import { icon } from "../icons";
import type { RepoInfo } from "../repo-urls";
import { deletable, describe, downloadUrl, folderEditor, folderRows, opens, placeOf, projectFolderIn, type FileRow, type ProjectFile } from "./file-list";
import { api, caret, confirmInline, crumbs, h, menuButton, rowMain, statusLine } from "./ui";

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export async function filesPage(main: HTMLElement, me: Me, repoPath: string, at: string) {
  const path = `/api/repos/${encodePath(repoPath)}`;
  let repo: RepoInfo;
  let access: { write: boolean };
  try {
    [repo, access] = await Promise.all([api<RepoInfo>(path), api<{ write: boolean }>(`${path}/-/access`)]);
  } catch (e) {
    if ((e as { status?: number }).status !== 404) throw e;
    document.title = "Not found · SharedCopper";
    main.append(h("h1", { text: "Not found" }), h("p", { text: `There's nothing at ${repoPath}, or you ${me.user ? "can't see it" : "need to sign in to see it"}.` }));
    return;
  }
  const project = repo.projects[0];
  if (!project) {
    main.append(h("h1", { text: "No project here" }), repo.boards.length ? h("p", {}, "This repository has a board alone. ", h("a", { href: repo.url, text: "Open the board" })) : h("p", { text: "This repository has no project yet." }));
    return;
  }
  const filesApi = `/api/projects/${encodeURIComponent(project.id)}/files`;
  const url = (folder: string) => `${repo.url}/-/files${folder ? `/${encodePath(folder)}` : ""}`;
  document.title = `Files · ${repo.path} · SharedCopper`;
  main.classList.remove("narrow");

  let files: ProjectFile[] = [];
  let folder = at;
  let busy = false;
  const load = async () => void (files = (await api<ProjectFiles>(filesApi)).files);
  await load();

  // ---- The page
  const nav = h("div", { className: "files-crumbs" });
  const place = h("h2", { tabindex: "-1" });
  const count = h("span", { className: "muted small" });
  const tools = h("div", { className: "row-actions" });
  const list = h("ul", { className: "rows file-rows" });
  const status = statusLine();
  const review = h("section", { className: "card files-review", hidden: true, "aria-labelledby": "files-review-title" });
  const drop = h("div", { className: "files-drop", "aria-hidden": "true", hidden: true }, icon("download"), h("span"));
  const card = h("section", { className: "card files-card" }, h("div", { className: "card-head" }, h("div", {}, place, count), tools), status.el, list, drop);

  const picker = (folders: boolean) => {
    const input = h("input", { type: "file", multiple: true, hidden: true, webkitdirectory: folders, "aria-label": folders ? "Choose a folder to add" : "Choose files to add" });
    input.addEventListener("change", () => {
      const chosen = [...(input.files ?? [])].map((file) => ({ file, path: file.webkitRelativePath }));
      input.value = "";
      void add(chosen);
    });
    return input;
  };
  const pickFiles = picker(false);
  const pickFolder = picker(true);
  const addButton = h("button", { type: "button", className: "primary small", id: "add-files" }, icon("plus"), "Add files", caret());
  const adding = access.write
    ? [
        menuButton(addButton, [
          h("button", { type: "button", text: "Choose files…", onclick: () => pickFiles.click() }),
          h("button", { type: "button", text: "Choose a folder…", onclick: () => pickFolder.click() }),
        ]).el,
        pickFiles,
        pickFolder,
      ]
    : [];
  main.append(
    nav,
    h("header", { className: "page-head" }, h("h1", { text: "Project files" }), h("div", { className: "page-head-actions" }, h("a", { className: "btn small", href: project.url, text: "Open project" }), ...adding)),
    review,
    card,
  );
  if (access.write) main.append(h("p", { className: "muted small files-hint", text: "You can also drop files or folders anywhere on this page. They're added to the folder you're looking at." }));

  const go = (to: string, push = true) => {
    folder = to;
    if (push) history.pushState(null, "", url(to));
    status.set("");
    render();
    window.scrollTo(0, 0);
    place.focus({ preventScroll: true });
  };
  window.addEventListener("popstate", () => {
    const base = `${decodeURIComponent(repo.url)}/-/files`;
    go(decodeURIComponent(location.pathname).slice(base.length).replace(/^\/|\/$/g, ""), false);
  });
  /** A link to a folder opens it in place. */
  const folderLink = (to: string) => (e: Event) => {
    const m = e as MouseEvent;
    if (m.ctrlKey || m.metaKey || m.shiftKey || m.altKey || m.button) return;
    e.preventDefault();
    go(to);
  };

  function render() {
    const parts = folder ? folder.split("/") : [];
    const trail = crumbs([
      { text: repo.org, href: `/${encodeURIComponent(repo.org)}` },
      ...(repo.folder ? repo.folder.split("/") : []).map((f, i, all) => ({ text: f, href: `/${encodePath([repo.org, ...all.slice(0, i + 1)].join("/"))}` })),
      { text: repo.slug, href: repo.url },
      { text: "Files", href: parts.length ? url("") : undefined },
      ...parts.map((text, i) => ({ text, href: i < parts.length - 1 ? url(parts.slice(0, i + 1).join("/")) : undefined })),
    ]);
    const links = [...trail.querySelectorAll("a")].slice(-parts.length || Infinity);
    links.forEach((a, i) => a.addEventListener("click", folderLink(parts.slice(0, i).join("/"))));
    nav.replaceChildren(trail);

    const rows = folderRows(files, folder);
    const inside = files.filter((f) => !folder || f.path.startsWith(`${folder}/`)).length;
    place.textContent = parts.at(-1) ?? repo.name;
    count.textContent = plural(inside, "file");
    const editor = folderEditor(folder, repo, project.dirPath);
    tools.replaceChildren(...(editor ? [h("a", { className: "btn small", href: editor.href, text: editor.label })] : []));
    list.setAttribute("aria-label", folder ? `Files in ${folder}` : "Files");
    list.replaceChildren(...rows.map(rowOf));
    if (!rows.length) list.append(h("li", { className: "row muted", text: access.write ? "Nothing here yet. Files you add now start this folder." : "There are no files here." }));
  }

  function rowOf(row: FileRow) {
    const { what, icon: glyph } = describe(row, project.name);
    const to = opens(row, repo, project);
    const isFolder = "files" in row;
    const link = to
      ? h("a", { href: to.href, target: to.tab ? "_blank" : null, rel: to.tab ? "noopener" : null, onclick: isFolder ? folderLink(row.path) : null }, row.name, to.tab ? h("span", { className: "visually-hidden", text: " (opens in a new tab)" }) : null)
      : h("span", { text: row.name });
    const actions = h("span", { className: "row-actions file-actions" });
    if (isFolder) {
      const editor = folderEditor(row.path, repo, project.dirPath);
      if (editor) actions.append(h("a", { className: "btn quiet-btn small", href: editor.href, text: editor.label }));
    } else {
      const from = downloadUrl(row.file, repo, project);
      if (from) actions.append(h("a", { className: "btn quiet-btn small", href: from, download: row.name, "aria-label": `Download ${row.name}`, text: "Download" }));
    }
    const mine = isFolder ? row.files : [row.file];
    if (access.write && mine.every(deletable))
      actions.append(
        confirmInline(h("button", { type: "button", className: "quiet-btn small", "aria-label": `Delete ${row.name}`, text: "Delete" }), {
          prompt: deletePrompt(row, mine),
          confirm: "Delete",
          run: () => remove(row, mine),
        }),
      );
    const size = isFolder ? plural(row.files.length, "file") : row.file.bytes === null ? null : formatBytes(row.file.bytes);
    return h("li", { className: "row file-row", "data-path": row.path }, h("span", { className: "row-leading" }, h("span", { className: "row-icon", "aria-hidden": "true" }, icon(glyph)), rowMain(link, [what, size])), actions);
  }

  function deletePrompt(row: FileRow, mine: ProjectFile[]) {
    const what = "files" in row && mine.length > 1 ? `${row.name} and the ${plural(mine.length, "file")} in it` : row.name;
    const has = (re: RegExp) => mine.some((f) => re.test(f.path));
    const models = mine.filter((f) => f.kind === "model").length;
    const then = has(/lib-table$/)
      ? "The project stops listing those libraries; their files stay."
      : has(/\.kicad_sym$/i)
        ? "Symbols already placed stay."
        : has(/\.kicad_mod$/i)
          ? "Footprints already placed stay."
          : models
            ? models > 1
              ? "Footprints that use them lose their 3D models."
              : "Footprints that use it lose their 3D model."
            : mine.some((f) => f.kind === "simulation")
              ? "Parts that use it can't be simulated until you give them another model."
              : has(/\.kicad_(dru|wks)$/i)
                ? "Pages that have the project open reload."
                : "";
    return `Delete ${what}?${then && ` ${then}`}`;
  }

  /** The files' API, a dry run or not: @a write under their full paths, @a gone deleted. */
  async function post(write: Chosen[], gone: string[], dryRun: boolean): Promise<ImportAnswer> {
    const form = new FormData();
    for (const c of write) form.append("files", c.file, c.file.name);
    form.append("paths", JSON.stringify(write.map((c) => c.path)));
    form.append("exact", "1");
    if (gone.length) form.append("remove", JSON.stringify(gone));
    if (dryRun) form.append("dryRun", "1");
    const r = await fetch(filesApi, { method: "POST", body: form });
    const body = (await r.json().catch(() => ({ error: `${r.status} ${r.statusText}` }))) as ImportAnswer;
    if (!r.ok) throw new Error(body.error ?? `${r.status} ${r.statusText}`);
    return body;
  }

  async function remove(row: FileRow, mine: ProjectFile[]) {
    await post([], mine.map((f) => f.path), false);
    await load();
    // (Its last file gone, a folder is too: back to the nearest one there still is)
    while (folder && !files.some((f) => f.path.startsWith(`${folder}/`))) folder = folder.split("/").slice(0, -1).join("/");
    history.replaceState(null, "", url(folder));
    render();
    status.set(`Deleted ${row.name}.`);
    place.focus({ preventScroll: true });
  }

  // ---- Adding files
  async function add(chosen: Chosen[]) {
    if (busy || !chosen.length) return;
    review.hidden = true;
    const names = chosen.map((c) => c.path || c.file.name);
    // The project's own folder: its files are the ones here, not a second copy of the project in a folder
    const own = folder ? "" : projectFolderIn(names, project.name);
    const write = chosen.flatMap((c, i) => {
      const to = placeOf(names[i].slice(own.length), folder);
      return to ? [{ file: c.file, path: to }] : [];
    });
    if (!write.length) return status.set("There's nothing to add.", true);
    let writing = false;
    await working(`Checking ${plural(write.length, "file")}…`, "Not added", async () => {
      const plan = await post(write, [], true);
      if (!planChanges(plan) && !plan.warnings.length) return status.set(write.length === 1 ? "That file is already here, just as it is." : "Those files are already here, just as they are.");
      const plain = !plan.documents.schematic?.ops && !plan.documents.board?.ops && !plan.warnings.length && !planReloads(plan) && plan.files.every((f) => f.action === "added" || f.action === "unchanged");
      if (plain) return (writing = true), apply(write);
      status.set("");
      ask(plan, write);
    }, () => writing);
  }

  async function apply(write: Chosen[], doing = "Adding") {
    status.set(`${doing} ${plural(write.length, "file")}…`);
    const r = await post(write, [], false);
    await load();
    render();
    const n = (a: string) => r.files.filter((f) => f.action === a).length;
    const done = [n("added") ? `added ${plural(n("added"), "file")}` : "", n("replaced") ? `replaced ${plural(n("replaced"), "file")}` : "", r.versions.schematic !== undefined ? "updated the schematic" : "", r.versions.board !== undefined ? "updated the board" : ""].filter(Boolean);
    const text = done.length > 1 ? `${done.slice(0, -1).join(", ")}${done.length > 2 ? "," : ""} and ${done.at(-1)}` : (done[0] ?? "nothing changed");
    status.set(`${text[0].toUpperCase()}${text.slice(1)}.`);
    place.focus({ preventScroll: true });
  }

  /** What adding @a write would change, to confirm. */
  function ask(plan: ImportAnswer, write: Chosen[]) {
    const changes = planChanges(plan) > 0;
    const close = () => {
      review.hidden = true;
      addButton.focus();
    };
    const yes = h("button", { type: "button", className: "primary", text: "Update files", hidden: !changes, onclick: () => ((review.hidden = true), void working("", "Not updated", () => apply(write, "Updating"), () => true)) });
    const title = h("h2", { id: "files-review-title", tabindex: "-1", text: changes ? "Check the changes" : write.length === 1 ? "This file can't be added" : "These files can't be added" });
    review.replaceChildren(title, ...planRows(plan, write.map((c) => c.path), "Files"), h("div", { className: "row-actions" }, yes, h("button", { type: "button", className: "quiet-btn", text: changes ? "Cancel" : "Close", onclick: close })));
    review.hidden = false;
    review.scrollIntoView({ block: "nearest" });
    title.focus();
  }

  /** Run @a run, saying @a text, or why it @a failed (@a writing: it may have changed the project by then). */
  async function working(text: string, failed: string, run: () => Promise<void> | void, writing: () => boolean) {
    busy = true;
    addButton.disabled = true;
    card.setAttribute("aria-busy", "true");
    status.set(text);
    try {
      await run();
    } catch (e) {
      const lost = writing() ? "Lost the connection to the server. Reload the page to see what changed." : "Couldn't reach the server. Check your connection and try again.";
      status.set(e instanceof TypeError ? lost : `${failed}: ${(e as Error).message}`, true);
    } finally {
      busy = false;
      addButton.disabled = false;
      card.removeAttribute("aria-busy");
    }
  }

  if (access.write) {
    // (The whole page takes a drop: one that missed the card would open the file instead)
    let depth = 0;
    const has = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const show = (on: boolean) => {
      // (Nothing is taken while the last ones are added)
      drop.hidden = !on || busy;
      drop.querySelector("span")!.textContent = folder ? `Add to ${folder}` : "Add to the project";
    };
    document.addEventListener("dragenter", (e) => has(e) && (e.preventDefault(), ++depth === 1 && show(true)));
    document.addEventListener("dragover", (e) => has(e) && e.preventDefault());
    document.addEventListener("dragleave", (e) => has(e) && --depth <= 0 && ((depth = 0), show(false)));
    document.addEventListener("drop", (e) => {
      if (!has(e)) return;
      e.preventDefault();
      depth = 0;
      show(false);
      readDrop(e.dataTransfer!).then(add, (err: Error) => status.set(`Couldn't read the dropped files: ${err.message}`, true));
    });
  }

  render();
}
