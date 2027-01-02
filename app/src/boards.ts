// SPDX-License-Identifier: AGPL-3.0-or-later
// The home page (/): signed out, what SharedCopper is and the public repos; signed in, invitations to join orgs,
// the user's orgs' repos (New repository goes to /new), and their projects and boards: open one (its repo's page,
// /<org>/<repo>: app/src/repo-urls.ts), see a project's sheet hierarchy, download a board or a project (a
// Download menu), delete one (confirmed inline in its row; a project's board goes with its project). /new makes a
// new repo in one of the user's orgs or folders (chips; ?org=<slug>[&folder=<path>] picks it), starting from an
// empty KiCad project (?start=empty picks it) or an upload: a board or a whole KiCad project (a folder, or its zip),
// or another tool's design (converted to KiCad in this browser or on the server). ?copy=<a repo's path> (Make a Copy, in
// the editor's menu) starts from that repo as it is now, or as it was at a version (&at=schematic:12, from History).

// (First: the feedback dialog's recent errors start here)
import "./feedback/errors";

import { deletedStatus, deleteDocument, deleteFailure, deletePrompt, type DeleteTarget } from "./collab/delete-doc";
import { discardEdits, waitingEdits, type WaitingEdits } from "./collab/unsent";
import { gitAddress } from "./git-address";
import { unzip } from "./unzip";
import { conversionNotes, convertHere, hasNotes, zipNames, type DesignFile } from "./convert";
import { COMPANION_EXTENSIONS, convertedDesign, importFailure, isOlderKicadDesign, isOtherToolDesign, OLDER_KICAD_EXTENSIONS, OTHER_TOOL_EXTENSIONS, summaryOf, usedInConversion, type ImportChoice, type ImportSummary } from "./convert-formats";
import type { InvitationForMe, Me, RepoList, RepoSummary } from "./account-types";
import type { RepoInfo } from "./repo-urls";
import { helpUrl } from "./help";
import { icon } from "./icons";
import { inDesignBlock } from "./project-files";
import { accountMenu, loadMe, loginUrl } from "./pages/menu";
import { canManageRepo, repoList } from "./pages/repo-list";
import { TemplatePicker } from "./templates";
import { thumbnailTile } from "./thumbnail";
import { avatarBadge, caret, h, menuButton, roleArticle, roleLabel, segmented, time } from "./pages/ui";

interface BoardRow {
  id: string;
  name: string;
  title?: string;
  createdAt?: number;
  uploadedBy?: string;
  fileVersion?: number | null;
  generatorVersion?: string | null;
  seq: number | null;
  clients: { name: string; color: string }[];
  lastChange: number | null;
  /** The project the board came with (listed there instead). */
  project?: string;
  /** Its page (app/src/repo-urls.ts). */
  url: string;
}

interface SheetRow {
  path: string;
  name: string;
  file: string;
  page: string;
  depth: number;
  symbols: number;
}

interface ProjectRow {
  id: string;
  name: string;
  title?: string;
  createdAt: number;
  uploadedBy?: string;
  fileVersion: number | null;
  generatorVersion: string | null;
  sheets: SheetRow[];
  files: { path: string; kind: string }[];
  skipped: string[];
  board: string | null;
  /** Its page, and its board's alone (app/src/repo-urls.ts). */
  url: string;
  boardUrl: string | null;
  seq: number | null;
  clients: { name: string; color: string }[];
  lastChange: number | null;
  /** Its mirror on GitHub or another git host (B3c; server/src/git-mirror.ts MirrorInfo). */
  mirror: MirrorInfo | null;
}

interface MirrorInfo {
  label: string;
  webUrl: string;
  branch: string;
  lastOk: number | null;
  status: { at: number; result: "pushed" | "up-to-date" | "imported" | "merged" | "diverged" | "blocked" | "error"; message: string; branch?: string | null; lines?: string[] } | null;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---- the account (plans/accounts-phase2.md step 6): the menu, invitations, the repo list, where uploads go

/** /new: a new repository (an empty project or an upload), into ?org=<slug> (and ?folder=<its path>) if given. */
const newRepoPage = location.pathname === "/new";
/** Where uploads go: "<org>[/<folder path>]", remembered in this browser. */
const INTO_KEY = "sharedcopper.org";
let into = "";

function readInto() {
  try {
    return localStorage.getItem(INTO_KEY) ?? "";
  } catch {
    return "";
  }
}

interface Target {
  value: string;
  label: string;
  personal: boolean;
}

/** Where the user can make repos: the orgs they're an editor or owner of, the folders they are themselves
 *  (plans/orgs-and-folders.md), and ?org= with ?folder= in one of those (the server checks it again). */
function intoTargets(me: Me): Target[] {
  const orgs = me.orgs.filter((o) => o.role === "owner" || o.role === "editor");
  const folders = me.folders.filter((f) => f.role === "owner" || f.role === "editor");
  const t: Target[] = [
    ...orgs.map((o) => ({ value: o.slug, label: o.personal ? `${o.slug} (you)` : o.slug, personal: o.personal })),
    ...folders.map((f) => ({ value: `${f.org}/${f.path}`, label: `${f.org}/${f.path}`, personal: false })),
  ];
  const q = new URLSearchParams(location.search);
  const org = q.get("org");
  const folder = q.get("folder")?.replace(/^\/+|\/+$/g, "");
  const asked = org && folder ? `${org}/${folder}` : null;
  const inside = (f: (typeof folders)[number]) => f.org === org && (folder === f.path || folder?.startsWith(`${f.path}/`));
  if (asked && !t.some((x) => x.value === asked) && (orgs.some((o) => o.slug === org) || folders.some(inside))) t.push({ value: asked, label: asked, personal: false });
  return t;
}

/** Where the new repo goes, as chips: ?org= (with ?folder=), else the last one used, else their own org. */
function intoChips(can: Target[]) {
  const q = new URLSearchParams(location.search);
  const asked = q.get("org") ? [q.get("org"), q.get("folder")?.replace(/^\/+|\/+$/g, "")].filter(Boolean).join("/") : readInto();
  into = can.find((o) => o.value === asked)?.value ?? can.find((o) => o.personal)?.value ?? can[0]?.value ?? "";
  const chips = segmented(
    "Organization or folder",
    can.map((o) => ({ value: o.value, label: o.label })),
    into,
    (v) => {
      into = v;
      if (start === "copy") suggestCopyName();
      try {
        localStorage.setItem(INTO_KEY, v);
      } catch {
        // ignore: it's chosen again next time
      }
    },
  );
  for (const b of chips.el.querySelectorAll<HTMLButtonElement>("button")) b.dataset.org = b.dataset.value;
  $("into").replaceWith(Object.assign(chips.el, { id: "into" }));
  $("into").setAttribute("aria-labelledby", "into-label");
  if (can.some((o) => o.value.includes("/"))) $("into-label").textContent = "Organization or folder";
}

/** Edits made offline in pages closed since (collab/unsent.ts): opening the document sends them. */
function showWaiting(list: WaitingEdits[]) {
  const box = $("waiting");
  box.hidden = !list.length;
  box.replaceChildren(
    ...list.map((w) => {
      const n = w.edits === 1 ? "1 edit" : `${w.edits} edits`;
      const them = w.edits === 1 ? "it" : "them";
      const what = h("div", { className: "muted small" });
      const error = h("span", { className: "row-error", role: "alert" });
      const actions = h("div", { className: "invitation-actions" });
      const ask = () => {
        const yes = h("button", {
          type: "button",
          className: "danger-btn small",
          text: `Discard ${n}`,
          onclick: () =>
            void discardEdits(w).then(
              () => {
                row.remove();
                box.hidden = !box.childElementCount;
              },
              (e) => (error.textContent = `Couldn't discard ${them}: ${(e as Error).message}`),
            ),
        });
        const keep = h("button", { type: "button", className: "small", text: "Keep", onclick: offer });
        what.textContent = `Discard ${n} permanently? This can't be undone.`;
        actions.replaceChildren(yes, keep);
        actions.onkeydown = (e) => void (e.key === "Escape" && offer());
        keep.focus();
      };
      const offer = () => {
        const back = actions.contains(document.activeElement);
        what.textContent = `You made ${them} in this browser without a connection.`;
        actions.onkeydown = null;
        actions.replaceChildren(
          h("a", { className: "btn primary small", href: w.url, text: "Open and save" }),
          h("button", { type: "button", className: "small", text: "Discard", onclick: ask }),
        );
        if (back) actions.querySelector("button")!.focus();
      };
      const row = h(
        "div",
        { className: "notice invitation" },
        h(
          "div",
          { className: "invitation-text" },
          h("div", {}, h("strong", { text: w.title }), ` has ${n} that ${w.edits === 1 ? "isn't" : "aren't"} saved yet.`),
          what,
        ),
        actions,
        error,
      );
      offer();
      return row;
    }),
  );
}

/** Invitations to join an org: accept or decline here. */
function invitations(list: InvitationForMe[]) {
  const box = $("invitations");
  box.hidden = !list.length;
  box.replaceChildren(
    ...list.map((i) => {
      const status = h("span", { className: "row-error", role: "alert" });
      const answer = (accept: boolean) => async () => {
        const r = await fetch(`/api/auth/organization/${accept ? "accept" : "reject"}-invitation`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ invitationId: i.id }),
        });
        if (!r.ok) return void (status.textContent = `That didn't work (${r.status} ${r.statusText}).`);
        if (accept) location.href = `/${encodeURIComponent(i.org.slug)}`;
        else row.remove();
      };
      const row = h(
        "div",
        { className: "notice invitation" },
        avatarBadge(i.org.name, { size: "md", shape: "rounded", seed: i.org.slug }),
        h(
          "div",
          { className: "invitation-text" },
          h("div", {}, h("strong", { text: i.inviter }), ` invited you to join `, h("strong", { text: i.org.name }), ` as ${roleArticle(i.role)}.`),
          h("div", { className: "muted small" }, h("span", { className: "badge", text: roleLabel[i.role] }), " · Expires ", time(i.expiresAt)),
        ),
        h(
          "div",
          { className: "invitation-actions" },
          h("button", { type: "button", className: "primary small", text: "Accept", onclick: answer(true) }),
          h("button", { type: "button", className: "small", text: "Decline", onclick: answer(false) }),
        ),
        status,
      );
      return row;
    }),
  );
}

/** Quick-access strip for the user's organizations and shared folders on the home page. */
function renderWorkspaces(me: Me) {
  if (!me.user || (!me.orgs.length && !me.folders.length)) return;
  const existing = document.getElementById("workspaces-strip");
  existing?.remove();
  const chips: HTMLElement[] = [
    ...me.orgs.map((o) =>
      h(
        "a",
        { className: "workspace-chip", href: `/${encodeURIComponent(o.slug)}` },
        avatarBadge(o.name, { size: "sm", shape: o.personal ? "circle" : "rounded", seed: o.slug }),
        h("span", { className: "workspace-chip-name", text: o.name }),
        h("span", { className: "badge", text: o.personal ? "Personal" : roleLabel[o.role] }),
      ),
    ),
    ...me.folders.map((f) =>
      h(
        "a",
        { className: "workspace-chip", href: f.url },
        icon("folder", "ic workspace-folder-ic"),
        h("span", { className: "workspace-chip-name", text: `${f.org}/${f.path}` }),
        h("span", { className: "badge", text: roleLabel[f.role] }),
      ),
    ),
    h("a", { className: "workspace-chip workspace-chip-add", href: "/settings#new-org" }, icon("plus"), h("span", { text: "New org" })),
  ];
  const strip = h(
    "section",
    { className: "workspaces-strip", id: "workspaces-strip", "aria-label": "Your workspaces" },
    h("span", { className: "workspaces-strip-label", text: "Workspaces" }),
    h("div", { className: "workspaces-chips" }, ...chips),
  );
  $("repos-head").before(strip);
}

/** Render the home repository list with optional live search & org filter. */
function renderRepoBrowser(me: Me | null, repos: RepoSummary[], empty: string | Node | null) {
  const host = $("repos");
  const listOpts = { showOrg: true, canManage: (r: RepoSummary) => canManageRepo(me, r) };
  const orgNames = [...new Set(repos.map((r) => r.org))];
  const showBar = !!me?.user && (repos.length >= 2 || orgNames.length >= 2);
  if (!showBar) {
    host.replaceChildren(repoList(repos, empty, listOpts));
    return;
  }

  let query = "";
  let orgFilter = "all";
  const listWrap = h("div");
  const draw = () => {
    const q = query.trim().toLowerCase();
    const filtered = repos.filter((r) => {
      if (orgFilter !== "all" && r.org !== orgFilter) return false;
      if (!q) return true;
      return `${r.path} ${r.name} ${r.description ?? ""}`.toLowerCase().includes(q);
    });
    const noMatch = q || orgFilter !== "all" ? "No repositories match this filter." : empty;
    listWrap.replaceChildren(repoList(filtered, noMatch, listOpts));
  };

  const search = h("input", {
    type: "search",
    className: "repo-filter-input",
    placeholder: "Filter repositories…",
    "aria-label": "Filter repositories",
    spellcheck: "false",
    autocomplete: "off",
  });
  search.addEventListener("input", () => {
    query = search.value;
    draw();
  });

  const orgSeg =
    orgNames.length >= 2
      ? segmented(
          "Filter by organization",
          [{ value: "all", label: `All (${repos.length})` }, ...orgNames.map((slug) => ({ value: slug, label: slug }))],
          "all",
          (v) => {
            orgFilter = v;
            draw();
          },
        ).el
      : null;

  const bar = h("div", { className: "repo-filter-bar" }, h("div", { className: "repo-search-wrap" }, icon("search", "ic repo-search-ic"), search), orgSeg);
  draw();
  host.replaceChildren(bar, listWrap);
}

async function account() {
  const me = await loadMe();
  $("account-slot").replaceWith(accountMenu(me));
  const signedIn = !!me?.user;
  const can = me?.user ? intoTargets(me) : [];
  if (me?.user) invitations(me.invitations);
  if (!newRepoPage) {
    let shown = "";
    const look = () =>
      waitingEdits(me?.user?.id ?? "").then(
        (list) => {
          const key = JSON.stringify(list);
          if (key !== shown) showWaiting(list);
          shown = key;
        },
        (e) => console.warn("Edits kept in this browser:", e),
      );
    void look();
    // (The page this one was opened from may be on its way out still)
    setTimeout(look, 1500);
    // (What another tab left when it closed is there once the user is back here)
    window.addEventListener("focus", look);
  }
  if (newRepoPage) {
    if (!signedIn) return location.replace(loginUrl());
    document.title = "New repository · SharedCopper";
    $("repos-title").textContent = "New repository";
    for (const id of ["repos-card", "projects-card", "boards-card", "list-status"]) $(id).hidden = true;
    if (can.length) {
      intoChips(can);
      $("upload-card").hidden = false;
      if (copyPath) {
        showStart();
        void loadCopy(copyPath).catch((err) => $("copy-about").replaceChildren(h("p", { className: "error", role: "alert", text: `Couldn't load the repository to copy: ${(err as Error).message}` })));
      }
    } else {
      $("repos-card").hidden = false;
      $("repos").replaceChildren(h("p", { className: "muted", text: "You're not an editor or owner of any organization or folder, so you can't add repositories yet. Ask an organization's owner to invite you." }));
    }
    return;
  }
  if (me?.user) renderWorkspaces(me);
  // (Signed out: what this is, and the way in)
  $("sign-in-card").hidden = signedIn;
  $("new-repo").hidden = !can.length;
  const list = (await (await fetch("/api/repos")).json()) as RepoList;
  const mine = list.scope !== "public";
  // (Signed out with nothing public to show, the hero is the page)
  if (!mine && !list.repos.length) {
    $("repos-head").hidden = true;
    $("repos-card").hidden = true;
    return;
  }
  $("repos-title").textContent = { all: "All repositories", mine: "Your repositories", public: "Public repositories" }[list.scope];
  const empty = mine
    ? can.length
      ? h("span", {}, "No repositories yet. ", h("a", { href: "/new?start=empty", text: "Start an empty project" }), " or ", h("a", { href: "/new", text: "upload files" }), ".")
      : "No repositories yet. Ask an organization's owner to invite you."
    : null;
  renderRepoBrowser(me, list.repos, empty);
}

void account().catch((e) => ($("repos").textContent = `Couldn't load your account: ${(e as Error).message}`));

function format(b: { fileVersion?: number | null; generatorVersion?: string | null }) {
  if (!b.fileVersion) return "";
  const release = b.generatorVersion ? `KiCad ${b.generatorVersion}` : "KiCad";
  return `${release} (${b.fileVersion})`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Parts of a line, with separators between the ones given. */
function meta(...parts: (Node | string | null | false | undefined)[]) {
  const line = h("p", { className: "item-meta" });
  parts.filter((p): p is Node | string => !!p).forEach((p, i) => {
    if (i) line.append(h("span", { className: "sep", "aria-hidden": "true", text: "·" }));
    line.append(p);
  });
  return line;
}

/** "Added <time> by <who>" */
const added = (ms: number | undefined, by: string | undefined) => (ms ? h("span", {}, "Added ", time(ms), by ? ` by ${by}` : "") : null);

/** A document's last change ("No edits yet" before the first). */
const changed = (seq: number | null, ms: number | null, prefix = "Changed ") => (seq === null && !ms ? "No edits yet" : ms ? h("span", {}, prefix, time(ms)) : null);

/** A Download menu: each item a file to save. */
function downloads(name: string, files: { text: string; href: string }[]) {
  const button = h("button", { type: "button", className: "small", "aria-label": `Download ${name}` }, "Download", caret());
  return menuButton(
    button,
    files.map((f) => h("a", { href: f.href, download: "", text: f.text })),
  ).el;
}

/** The project's mirror: when it last synced, or what keeps it from syncing. */
function mirrorLine(m: MirrorInfo) {
  const line = h("div", { className: "mirror" });
  const repo = h("a", { href: m.webUrl, target: "_blank", rel: "noopener", text: m.label });
  const s = m.status;
  if (!s) line.append("Not yet synced with ", repo);
  else if (s.result === "diverged") {
    line.classList.add("mirror-problem");
    line.append(repo, `: both sides changed. SharedCopper's changes are on ${s.branch}. Merge them into ${m.branch}.`);
  } else if (s.result === "blocked") {
    line.classList.add("mirror-problem");
    const why = (s.lines ?? []).find((l) => l.startsWith("  "))?.trim() ?? s.lines?.[0] ?? "";
    line.append("Can't import from ", repo, `.${why ? ` ${why}` : ""} Fix it on ${m.branch}.`);
  } else if (s.result === "error") {
    line.classList.add("mirror-problem");
    line.append("Couldn't sync with ", repo, " ", time(s.at), `: ${s.message}`);
  } else line.append("Synced with ", repo, " ", time(m.lastOk ?? s.at));
  return line;
}

/** Who has the document open now: their colour and name. */
function peers(clients: { name: string; color: string }[], el: HTMLElement) {
  for (const c of clients ?? []) {
    const dot = h("span", { className: "peer", text: c.name });
    dot.style.setProperty("--peer", c.color);
    el.append(dot);
  }
  if (clients?.length) el.setAttribute("aria-label", `Open now: ${clients.map((c) => c.name).join(", ")}`);
  return el;
}

// ---- delete: the row's Delete turns its actions into "Delete <name>? This removes it for everyone."

const listStatus = $("list-status");
/** Rows with a confirm open or a delete under way ("board:<id>"): the periodic refresh waits for them. */
const busyRows = new Set<string>();
/** Why the server refused a row's delete, shown in the row (until it goes, or the next try). */
const rowErrors = new Map<string, string>();

/** The status line says @a text (@a error: a problem). */
function say(text: string, error = false) {
  listStatus.textContent = text;
  listStatus.classList.toggle("error", error);
}

/** The actions' Delete for a board or project @a row, and the error of its last try. */
function addDelete(target: DeleteTarget, row: HTMLElement, actions: HTMLElement) {
  const { kind, id, name } = target;
  const key = `${kind}:${id}`;
  const button = h("button", { type: "button", className: "link-btn danger", text: "Delete", "aria-label": `Delete ${name}` });
  actions.append(button);
  const error = h("div", { className: "row-error", role: "alert", text: rowErrors.get(key) ?? "" });
  actions.after(error);

  button.addEventListener("click", () => {
    busyRows.add(key);
    error.textContent = "";
    rowErrors.delete(key);
    const before = [...actions.childNodes];
    const yes = h("button", { type: "button", className: "danger-btn", text: "Delete" });
    const no = h("button", { type: "button", className: "quiet-btn", text: "Cancel" });
    const confirm = h("div", { className: "confirm", role: "group", "aria-label": `Delete ${name}` }, h("span", { className: "confirm-text", text: deletePrompt(target) }), h("span", { className: "confirm-buttons" }, yes, no));
    actions.classList.add("confirming");
    actions.replaceChildren(confirm);
    no.focus();

    const restore = () => {
      actions.classList.remove("confirming");
      actions.replaceChildren(...before);
      busyRows.delete(key);
    };
    const cancel = () => {
      restore();
      button.focus();
    };
    no.addEventListener("click", cancel);
    confirm.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !yes.disabled) {
        e.preventDefault();
        cancel();
      }
    });
    yes.addEventListener("click", async () => {
      yes.disabled = no.disabled = true;
      yes.textContent = "Deleting…";
      try {
        await deleteDocument(kind, id);
      } catch (err) {
        restore();
        const why = deleteFailure(name, err);
        rowErrors.set(key, why);
        error.textContent = why;
        button.focus();
        return;
      }
      busyRows.delete(key);
      row.remove();
      say(deletedStatus(name));
      // The card goes once its last row went
      if (!busyRows.size) void refresh().catch(refreshFailed);
    });
  });
}

function renderProjects(projects: ProjectRow[]) {
  const host = $("projects");
  $("projects-card").hidden = !projects.length;
  // The list refreshes every few seconds: keep the sheet lists the user opened open
  const open = new Set([...host.querySelectorAll<HTMLElement>("details[open]")].map((d) => d.dataset.project));
  host.replaceChildren(
    ...projects.map((p) => {
      const name = p.title || p.name;
      const card = h("article", { className: "project has-thumb", "aria-label": name, "data-project-card": p.id });
      const actions = h("div", { className: "actions" }, h("a", { className: "btn small primary", href: p.url, text: "Open" }));
      if (p.boardUrl) actions.append(h("a", { className: "btn small", href: p.boardUrl, text: "Board alone", "aria-label": `Open ${name}'s board alone` }));
      const api = `/api/projects/${p.id}/download`;
      actions.append(
        downloads(name, [
          { text: "Project zip, KiCad 10", href: `${api}?format=kicad10&save=1` },
          { text: "Project zip, KiCad nightly", href: `${api}?format=native&save=1` },
        ]),
      );
      const head = h("div", { className: "project-head" }, h("h3", { className: "project-title" }, h("a", { href: p.url, text: name })), actions);
      if (signedIn) addDelete({ kind: "project", id: p.id, name, hasBoard: !!p.board }, card, actions);

      // The sheet hierarchy, each sheet a link into the project
      const sheets = h("details", { className: "sheets", "data-project": p.id });
      sheets.open = open.has(p.id);
      const list = h("ul", { className: "sheet-list" });
      for (const s of p.sheets) {
        const li = h(
          "li",
          {},
          h("span", { className: "page-no", text: s.page }),
          h("a", { href: `${p.url}?sheet=${encodeURIComponent(s.path)}`, text: s.depth === 0 ? `${p.name} (root)` : s.name }),
          h("span", { className: "muted small", text: ` ${s.file} · ${plural(s.symbols, "symbol")}` }),
        );
        li.style.paddingLeft = `${10 + s.depth * 16}px`;
        list.append(li);
      }
      sheets.append(h("summary", { text: `${plural(p.sheets.length, "sheet")}, ${plural(p.sheets.reduce((n, s) => n + s.symbols, 0), "symbol")}` }), list);
      card.append(
        // (The picture opens the project too; its title is the link for keyboards and screen readers)
        h("a", { className: "thumb-link", href: p.url, tabindex: "-1", "aria-hidden": "true" }, thumbnailTile(`/api/projects/${encodeURIComponent(p.id)}/thumbnail`)),
        h(
          "div",
          { className: "project-body" },
          head,
          meta(`${p.name}.kicad_pro`, format(p), added(p.createdAt, p.uploadedBy), p.board ? changed(p.seq, p.lastChange, "Board changed ") : "No board"),
          ...(p.mirror ? [mirrorLine(p.mirror)] : []),
          peers(p.clients, h("div", { className: "project-peers" })),
          sheets,
        ),
      );
      return card;
    }),
  );
}

function renderBoards(boards: BoardRow[]) {
  const alone = boards.filter((b) => !b.project);
  $("boards-card").hidden = !alone.length;
  $("boards").replaceChildren(
    ...alone.map((b) => {
      const name = b.title || b.name;
      const tr = h("tr", { "data-board": b.id });
      const actions = h("span", { className: "actions" }, h("a", { className: "btn small primary", href: b.url, text: "Open", "aria-label": `Open ${name}` }));
      const api = `/api/boards/${b.id}/download`;
      actions.append(
        downloads(name, [
          { text: "Board, KiCad 10", href: `${api}?format=kicad10` },
          { text: "Board, KiCad nightly", href: `${api}?format=native` },
        ]),
      );
      // (In its cell first: addDelete puts the row's error after the actions)
      const actionsCell = h("td", { className: "actions-cell" }, actions);
      if (signedIn) addDelete({ kind: "board", id: b.id, name }, tr, actions);
      tr.append(
        h("td", { className: "board-cell" }, h("a", { className: "board-name", href: b.url, text: name }), meta(b.title ? `${b.name}.kicad_pcb` : null, added(b.createdAt, b.uploadedBy))),
        h("td", { className: "when-cell" }, b.seq === null && !b.lastChange ? "No edits yet" : b.lastChange ? h("span", {}, h("span", { className: "cell-label", text: "Changed " }), time(b.lastChange)) : "—"),
        h("td", { className: "format-cell", text: format(b) }),
        peers(b.clients, h("td", { className: "peers-cell" })),
        actionsCell,
      );
      return tr;
    }),
  );
}

/** Whether someone is signed in (Delete is theirs to try: the server says if they may). */
let signedIn = false;

/** The list's last refresh failed: say so (and clear it once one works). */
let refreshError = false;
function refreshFailed(e: unknown) {
  refreshError = true;
  say(`Couldn't refresh the list: ${(e as Error).message ?? e}. Retrying.`, true);
}

async function refresh() {
  const get = async <T>(path: string): Promise<T> => {
    const r = await fetch(path, { headers: { accept: "application/json" } });
    if (!r.ok) throw new Error(`${path} answered ${r.status} ${r.statusText}`);
    return (await r.json()) as T;
  };
  const [boards, projects, me] = await Promise.all([get<BoardRow[]>("/api/boards"), get<ProjectRow[]>("/api/projects"), loadMe()]);
  // (Signed out, nothing here is the visitor's to delete)
  signedIn = !!me?.user;
  if (refreshError) {
    refreshError = false;
    say("");
  }
  // Not while a row asks to confirm a delete, or is deleting: this would rebuild it
  if (busyRows.size) return;
  const ids = new Set([...boards.map((b) => `board:${b.id}`), ...projects.map((p) => `project:${p.id}`)]);
  for (const key of rowErrors.keys()) if (!ids.has(key)) rowErrors.delete(key);
  renderProjects(projects);
  renderBoards(boards);
}

// ---- upload: a board (.kicad_pcb + .kicad_pro), or a project (a folder's files, or its zip)

interface Chosen {
  file: File;
  /** Its path inside a dropped or chosen folder ("" for a file chosen alone). */
  path: string;
}

const filesInput = $<HTMLInputElement>("files");
const folderInput = $<HTMLInputElement>("folder");
const submit = $<HTMLButtonElement>("submit");
const uploadStatus = $("upload-status");
/** What the upload is doing, or (@a failed) why it stopped. */
function tell(text: string, failed = false) {
  uploadStatus.classList.toggle("error", failed);
  uploadStatus.setAttribute("role", failed ? "alert" : "status");
  uploadStatus.textContent = text;
}

let chosen: Chosen[] = [];
/** The files in the chosen zips, by the zip (choose()). */
const zipped = new Map<File, string[]>();

const lower = (c: Chosen) => c.file.name.toLowerCase();

/** What the chosen files are: a project (zip or folder), a board, another tool's design, or nothing usable. */
function kindOfChoice(list: Chosen[]) {
  const zip = list.find((c) => lower(c).endsWith(".zip"));
  // (a folder's zips count as what the folder itself holds: a KiCad project's is an archive of something)
  const names = list.flatMap((c) => zipped.get(c.file) ?? [c.path || c.file.name]);
  const older = isOlderKicadDesign(names);
  if (older || isOtherToolDesign(names)) {
    const files = list.map((c) => ({ path: c.path || c.file.name, file: c.file })).filter((f) => usedInConversion(f.path, older));
    return { kind: "convert" as const, files, older };
  }
  // (a design block's sheet and layout, in a library, are none of the project's own)
  const own = list.filter((c) => !inDesignBlock(c.path));
  const pro = own.find((c) => lower(c).endsWith(".kicad_pro"));
  const sch = own.some((c) => lower(c).endsWith(".kicad_sch"));
  const pcb = own.find((c) => lower(c).endsWith(".kicad_pcb"));
  if (pro && sch) return { kind: "project" as const, pro: pro.file };
  if (pcb) return { kind: "board" as const, pcb: pcb.file, pro: pro?.file };
  if (zip) return { kind: "zip" as const, zip: zip.file };
  return { kind: "none" as const };
}

// ---- what the new repo starts from: files, or an empty project or one of KiCad's templates (POST /api/projects with JSON;
// ?start=empty and ?start=template pick them), or a copy of another repo (?copy=), or a git repository elsewhere (?git=<address>)

type Start = "copy" | "upload" | "git" | "empty" | "template";
const STARTS: { value: Start; label: string }[] = [
  { value: "upload", label: "Upload files" },
  { value: "git", label: "Git repository" },
  { value: "empty", label: "Empty project" },
  { value: "template", label: "Template" },
];
const copyPath = newRepoPage ? new URLSearchParams(location.search).get("copy") : null;
/** The repo to copy, once its record is here. */
let copyOf: { repo: RepoInfo; name: string; title: string; board: boolean } | null = null;
/** &at=schematic:12 or board:8: the copy is of the project as it was when that version was made. */
const copyAt = ((at) => at && { doc: at[1] as "schematic" | "board", seq: Number(at[2]) })(/^(schematic|board):(\d+)$/.exec(new URLSearchParams(location.search).get("at") ?? ""));
if (copyPath) STARTS.unshift({ value: "copy", label: "Copy" });
const gitAsked = newRepoPage ? new URLSearchParams(location.search).get("git") : null;
let start: Start = copyPath ? "copy" : gitAsked ? "git" : (STARTS.find((s) => s.value === new URLSearchParams(location.search).get("start"))?.value ?? "upload");
const nameInput = $<HTMLInputElement>("name");
const titleInput = $<HTMLInputElement>("title");
/** The project name a template gave, which the next one may replace. */
let suggested = "";
const templates = new TemplatePicker((t) => {
  if (!nameInput.value.trim() || nameInput.value === suggested) nameInput.value = suggested = t.title.replace(/[^A-Za-z0-9 ._-]/g, "").trim();
  showSubmit();
});
templates.el.setAttribute("aria-labelledby", "templates-label");
$("templates").append(templates.el, templates.about);

// ---- a git repository: its files come through the server as a zip, which is then what was chosen

const gitUrl = $<HTMLInputElement>("git-url");
const gitBranch = $<HTMLInputElement>("git-branch");
const gitToken = $<HTMLInputElement>("git-token");
/** Its files are here. */
let gitGot = false;
for (const input of [gitUrl, gitBranch, gitToken])
  input.addEventListener("input", () => {
    if (gitGot) forgetChosen();
    showSubmit();
  });
/** A page of the repository, or its ssh address, becomes the address to download from. */
function tidyGit(text = gitUrl.value) {
  const { url, branch } = gitAddress(text);
  gitUrl.value = url;
  if (branch) gitBranch.value = branch;
}
gitUrl.addEventListener("change", () => tidyGit());

/** (Not the ones that KiCad keeps as backups: projects.ts isLeftover()) */
const isProjectFile = (name: string) => /\.kicad_pro$/i.test(name) && !/(^|\/)([^/]*-backups\/|\.history\/|(_autosave-|_saved_|~)[^/]*$)/.test(name);

/** Get the repository's files; whether they can be added without asking anything else. */
async function fetchGit() {
  tidyGit();
  tell("Downloading the repository…");
  const res = await fetch("/api/git-zip", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: gitUrl.value, branch: gitBranch.value.trim() || undefined, token: gitToken.value.trim() || undefined }),
  });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
  const name = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get("Content-Disposition") ?? "")?.[1];
  await choose([{ file: new File([await res.blob()], name ? decodeURIComponent(name) : "repository.zip", { type: "application/zip" }), path: "" }]);
  const k = kindOfChoice(chosen);
  if (k.kind === "zip" && !(zipped.get(k.zip) ?? []).some(isProjectFile)) {
    forgetChosen();
    throw new Error("This repository has no KiCad project (.kicad_pro), and no design to convert. If it has a board on its own, download the board and choose it under Upload files.");
  }
  gitGot = true;
  if (k.kind === "zip" && projectsIn.length < 2) return true;
  const got = `Downloaded ${decodeURIComponent(res.headers.get("X-Git-Branch") ?? "")} at ${(res.headers.get("X-Git-Commit") ?? "").slice(0, 7)}.`;
  tell(k.kind === "convert" ? `${got} Click Convert and open to convert its design to KiCad.` : `${got} Choose a project, then click Open project.`);
  return false;
}

// ---- which project, when a zip or a repository holds several

/** Their .kicad_pro files, and the one to add. */
let projectsIn: string[] = [];
let projectIn = "";

function askProject(pros: string[]) {
  const depth = (p: string) => p.split("/").length;
  projectsIn = [...pros].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b, "en", { numeric: true }));
  projectIn = projectsIn[0];
  const label = `${projectsIn.length} projects found. Choose one to add.`;
  $("convert-design-label").textContent = label;
  // (A repository's paths all start with its name)
  const top = `${projectsIn[0].split("/")[0]}/`;
  const same = projectsIn.every((p) => p.startsWith(top));
  const { el } = segmented(
    label,
    projectsIn.map((p) => ({
      value: p,
      label: p.slice(p.lastIndexOf("/") + 1).replace(/\.kicad_pro$/i, ""),
      detail: (same ? p.slice(top.length) : p).split("/").slice(0, -1).join("/") || undefined,
    })),
    projectIn,
    (v) => (projectIn = v),
  );
  el.classList.add("stacked");
  $("convert-designs").replaceChildren(el);
}

/** The files of the chosen project alone. */
async function filesOfProject(zip: File): Promise<DesignFile[]> {
  const folder = (p: string) => p.slice(0, p.lastIndexOf("/") + 1);
  const dir = folder(projectIn);
  // (Another project in the same folder would make it unclear which is meant)
  const others = new Set(projectsIn.filter((p) => p !== projectIn && folder(p) === dir));
  const files = await unzip(new Uint8Array(await zip.arrayBuffer()), MOST_UNPACKED, "The project is over 1 GB unpacked.", (n) => n.startsWith(dir) && !n.endsWith("/") && !others.has(n));
  return files.map(({ name, data }) => ({ path: name, file: new File([data], name.slice(name.lastIndexOf("/") + 1)) }));
}
const MOST_UNPACKED = 1024 ** 3;

const dropText = [...$("drop-text").childNodes].map((n) => n.cloneNode(true));
function forgetChosen() {
  chosen = [];
  designs = [];
  projectsIn = [];
  gitGot = false;
  $("drop").classList.remove("chosen", "refused");
  $("drop-text").replaceChildren(...dropText.map((n) => n.cloneNode(true)));
  $("convert-result").hidden = true;
  tell("");
}

/** The submit button and the convert choice, for what starts the repo now. */
function showSubmit() {
  if (start === "git" && !gitGot) {
    submit.disabled = !gitUrl.value.trim();
    submit.textContent = "Download and open";
    $("convert").hidden = true;
    $("convert-design").hidden = true;
    return;
  }
  if (start !== "upload" && start !== "git") {
    submit.disabled = !nameInput.value.trim() || (start === "template" && !templates.chosen) || (start === "copy" && !copyOf);
    submit.textContent = start === "copy" ? "Copy and open" : "Create and open";
    $("convert").hidden = true;
    $("convert-design").hidden = true;
    return;
  }
  const k = kindOfChoice(chosen);
  submit.disabled = k.kind === "none";
  submit.textContent = k.kind === "convert" ? "Convert and open" : start === "git" ? "Open project" : "Upload and open";
  $("convert").hidden = k.kind !== "convert";
  $("convert-label").textContent = k.kind === "convert" && k.older ? "Convert to the current KiCad" : "Convert to KiCad";
  $("convert-design").hidden = !(k.kind === "convert" ? designs.length : k.kind === "zip" && projectsIn.length);
}

function showStart() {
  const upload = start === "upload";
  const git = start === "git";
  $("name-field").hidden = upload || git;
  $("git-from").hidden = !git;
  $("templates").hidden = start !== "template";
  $("copy-about").hidden = start !== "copy";
  if (newRepoPage) {
    $("repos-title").textContent = start === "copy" ? "Make a copy" : "New repository";
    document.title = `${start === "copy" ? "Make a copy" : "New repository"} · SharedCopper`;
  }
  const boardCopy = start === "copy" && !!copyOf?.board;
  $("name-label").textContent = boardCopy ? "Board name" : "Project name";
  $("name-files-project").hidden = boardCopy;
  $("name-files-board").hidden = !boardCopy;
  $("project-note").hidden = boardCopy;
  $("drop").hidden = !upload;
  $("upload-formats").hidden = !upload;
  $("git-formats").hidden = !git;
  if (start === "template") void templates.load();
  $("convert-result").hidden = true;
  tell("");
  showSubmit();
}

$("start").replaceWith(
  Object.assign(
    segmented<Start>(
      "Start from",
      STARTS,
      start,
      (v) => {
        // (Dropped files aren't a repository's, nor the other way around)
        if (v === "git" || start === "git") forgetChosen();
        start = v;
        // (The copy's name and title are only the copy's)
        if (v === "copy") suggestCopyName();
        else {
          if (nameInput.value === suggested) nameInput.value = suggested = "";
          if (copyOf && titleInput.value === copyOf.title) titleInput.value = "";
        }
        showStart();
        if (v === "empty") nameInput.focus();
        if (v === "git") gitUrl.focus();
      },
    ).el,
    { id: "start" },
  ),
);
$("start").setAttribute("aria-labelledby", "start-label");
nameInput.addEventListener("input", showSubmit);
if (gitAsked) {
  gitBranch.value = new URLSearchParams(location.search).get("branch") ?? "";
  tidyGit(gitAsked);
}
showStart();

async function choose(list: Chosen[]) {
  chosen = list;
  designs = [];
  projectsIn = [];
  const zips = list.filter((c) => lower(c).endsWith(".zip") && !zipped.has(c.file));
  await Promise.all(zips.map(async (c) => zipped.set(c.file, await zipNames(c.file).catch(() => []))));
  if (chosen !== list) return; // (others were chosen meanwhile)
  const k = kindOfChoice(list);
  const pros = k.kind === "zip" ? (zipped.get(k.zip) ?? []).filter(isProjectFile) : [];
  if (pros.length > 1) askProject(pros);
  showSubmit();
  $("drop").classList.toggle("chosen", k.kind !== "none");
  $("convert-result").hidden = true;
  tell("");
  $("drop").classList.toggle("refused", k.kind === "none");
  $("drop-text").textContent =
    k.kind === "zip"
      ? `Project zip: ${k.zip.name}`
      : k.kind === "project"
        ? `Project ${k.pro.name.replace(/\.kicad_pro$/i, "")}: ${plural(list.length, "file")}`
        : k.kind === "board"
          ? `Board ${k.pcb.name}${k.pro ? ` + ${k.pro.name}` : " (no .kicad_pro: default design rules)"}`
          : k.kind === "convert"
            ? `${k.older ? "From KiCad 5 or earlier" : "To convert"}: ${namesOf(k.files)}`
            : "There's no design here that SharedCopper can read. Choose a KiCad project folder or .zip, a .kicad_pcb, or another tool's files. ";
  if (k.kind === "none") $("drop-text").append(h("a", { href: helpUrl("convert-formats"), target: "_blank", text: "Supported files" }));
}

/** A folder's name with how many files, or the files' names. */
function namesOf(files: DesignFile[]) {
  const folder = files[0].path.includes("/") ? files[0].path.split("/")[0] : "";
  if (folder && files.every((f) => f.path.startsWith(`${folder}/`))) return `${folder} (${plural(files.length, "file")})`;
  return files.length > 3 ? `${files[0].file.name} and ${files.length - 1} more` : files.map((f) => f.file.name).join(", ");
}

// ---- another tool's design: where it is converted (remembered in this browser)

type Where = "browser" | "server";
const WHERE_KEY = "sharedcopper.convert";
const whereButtons = [...$("convert-where").querySelectorAll<HTMLButtonElement>("button")];
let where: Where = "browser";
try {
  if (localStorage.getItem(WHERE_KEY) === "server") where = "server";
} catch {
  // storage blocked: "In this browser"
}

function chooseWhere(next: Where, focus = false) {
  where = next;
  for (const b of whereButtons) {
    const on = b.dataset.where === next;
    b.setAttribute("aria-checked", String(on));
    b.tabIndex = on ? 0 : -1;
    if (on && focus) b.focus();
  }
  $("convert-hint").textContent =
    next === "browser"
      ? "Your original files stay on this device. Only the converted KiCad files are uploaded. The first conversion downloads the converter (about 7 MB) and the fonts your files use."
      : "Your original files are uploaded and converted in memory. Only the converted KiCad files are kept.";
  try {
    localStorage.setItem(WHERE_KEY, next);
  } catch {
    // ignore
  }
}
chooseWhere(where);
for (const b of whereButtons) {
  b.addEventListener("click", () => chooseWhere(b.dataset.where as Where));
  b.addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    chooseWhere(b.dataset.where === "browser" ? "server" : "browser", true);
  });
}
filesInput.accept = `${filesInput.accept},${[...OLDER_KICAD_EXTENSIONS, ...OTHER_TOOL_EXTENSIONS, ...COMPANION_EXTENSIONS].join(",")}`;

// ---- which design, when the files hold several (an EasyEDA Pro project's boards): asked once the converter has looked

/** The designs in the chosen files, and the one to convert; none until the converter says there are several. */
let designs: ImportChoice[] = [];
let design = "";

function askDesign(found: ImportChoice[]) {
  designs = found;
  design = (found.find((d) => d.schematic && d.board) ?? found[0]).id;
  const label = `${found.length} designs found. Choose one to convert.`;
  $("convert-design-label").textContent = label;
  const { el } = segmented(
    label,
    found.map((d) => {
      const what = d.schematic && d.board ? "Schematic and board" : d.schematic ? "Schematic only" : "Board only";
      // (the files say which is which only when each design has its own)
      const own = found.some((x) => x.files.join() !== d.files.join());
      const files = d.files.map((f) => f.slice(f.lastIndexOf("/") + 1)).filter((f) => !/(\.(lib|schlib|pcblib)|-lib-table)$/i.test(f));
      return { value: d.id, label: d.name, detail: own ? `${what}: ${files.join(", ")}` : what };
    }),
    design,
    (v) => (design = v),
  );
  el.classList.add("stacked");
  $("convert-designs").replaceChildren(el);
  tell("Choose a design, then click Convert and open.");
  showSubmit();
  el.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
}

interface Added {
  url?: string;
  error?: string;
  /** On the server: what it converted, or the designs to choose from. */
  converted?: ImportSummary;
  choices?: ImportChoice[];
}

async function post(url: string, form: FormData): Promise<Added> {
  const res = await fetch(url, { method: "POST", body: form });
  const body = (await res.json()) as Added;
  if (!res.ok || !(body.url || body.choices)) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

/** The files with their paths, as POST /api/projects and /api/convert take them. */
function appendFiles(form: FormData, files: DesignFile[]) {
  for (const f of files) form.append("files", f.file, f.file.name);
  form.append("paths", JSON.stringify(files.map((f) => f.path)));
}

/** Convert and add the design; if KiCad had something to say, show it before opening. */
async function convert(files: DesignFile[], form: FormData) {
  const choice = designs.length ? design : undefined;
  let added: Added;
  if (where === "server") {
    appendFiles(form, files);
    if (choice !== undefined) form.append("choice", choice);
    tell("Uploading and converting on the server…");
    added = await post("/api/convert", form);
  } else {
    const reply = await convertHere(files, choice, tell);
    if (reply.choices) return askDesign(reply.choices);
    if (!reply.ok) throw new Error(importFailure(reply));
    const out = convertedDesign(reply);
    if (out.kind === "project") {
      appendFiles(form, out.files);
    } else {
      form.append("pcb", out.pcb, out.pcb.name);
      if (out.pro) form.append("pro", out.pro, out.pro.name);
      if (out.dru) form.append("dru", out.dru, out.dru.name);
    }
    tell(`Uploading the converted ${out.kind}…`);
    const sent = await post(out.kind === "project" ? "/api/projects" : "/api/boards", form).catch((err) => {
      throw new Error(`The design was converted, but its upload failed: ${(err as Error).message}`, { cause: "upload" });
    });
    added = { ...sent, converted: summaryOf(reply) };
  }
  if (added.choices) return askDesign(added.choices);
  const { converted } = added;
  if (!converted || !hasNotes(converted, !!choice)) {
    location.href = added.url!;
    return;
  }
  const open = h("a", { className: "btn primary", href: added.url!, text: converted.schematic?.ok ? "Open the project" : "Open the board" });
  const result = $("convert-result");
  result.replaceChildren(...conversionNotes(converted), open);
  result.hidden = false;
  $("upload-card").classList.add("converted");
  tell("");
  open.focus();
}

$("pick-files").addEventListener("click", () => filesInput.click());
$("pick-folder").addEventListener("click", () => folderInput.click());
filesInput.addEventListener("change", () => filesInput.files && void choose([...filesInput.files].map((file) => ({ file, path: "" }))));
folderInput.addEventListener("change", () => {
  if (folderInput.files) void choose([...folderInput.files].map((file) => ({ file, path: file.webkitRelativePath || file.name })));
});

/** Every file under a dropped folder, with its path. */
async function readEntry(entry: FileSystemEntry, out: Chosen[]) {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    out.push({ file, path: entry.fullPath.replace(/^\//, "") });
  } else if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // readEntries returns the entries in batches until an empty one
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const e of batch) await readEntry(e, out);
    }
  }
}

const drop = $("drop");
drop.addEventListener("click", (e) => {
  if (!(e.target as Element).closest("button, input, a")) filesInput.click();
});
drop.addEventListener("dragover", (e) => {
  e.preventDefault();
  drop.classList.add("over");
});
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  const items = [...(e.dataTransfer?.items ?? [])];
  const entries = items.map((i) => i.webkitGetAsEntry?.()).filter((x): x is FileSystemEntry => !!x);
  if (entries.some((x) => x.isDirectory)) {
    const out: Chosen[] = [];
    void Promise.all(entries.map((x) => readEntry(x, out)))
      .then(() => choose(out))
      .catch((err) => tell(`Couldn't read the folder: ${(err as Error).message}`, true));
  } else if (e.dataTransfer?.files.length) {
    void choose([...e.dataTransfer.files].map((file) => ({ file, path: "" })));
  }
});

/** The title and the name a copy starts with: the original's, but another name when the copy goes beside it. */
function suggestCopyName() {
  if (!copyOf) return;
  if (!titleInput.value.trim()) titleInput.value = copyOf.title;
  if (nameInput.value.trim() && nameInput.value !== suggested) return;
  const { repo, name } = copyOf;
  nameInput.value = suggested = into === [repo.org, repo.folder].filter(Boolean).join("/") ? `${name}-copy` : name;
}

/** GET .../history/<seq>/project: the versions a project's documents had when one of them was made. */
interface ProjectVersions {
  doc: "schematic" | "board";
  seq: number;
  at: number;
  name?: string;
  schematic: number | null;
  board: number | null;
}

/** "on 2026-12-29 at 2:41 PM PST: the schematic at version 12 (Rev A) and the board at version 8" */
function versionText(v: ProjectVersions) {
  const of = (doc: "schematic" | "board") => (v[doc] === null ? [] : [`the ${doc} at version ${v[doc]}${doc === v.doc && v.name ? ` (${v.name})` : ""}`]);
  const time = new Date(v.at);
  const date = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(time);
  const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short" }).format(time);
  return `on ${date} at ${clock}: ${[...of("schematic"), ...of("board")].join(" and ")}`;
}

/** Look up the repo ?copy= names, and say what a copy of it has. */
async function loadCopy(path: string) {
  const about = $("copy-about");
  about.replaceChildren(h("p", { className: "muted", text: "Loading…" }));
  const res = await fetch(`/api/repos/${path.split("/").map(encodeURIComponent).join("/")}`);
  const repo = res.ok ? ((await res.json()) as RepoInfo) : null;
  const of = repo?.projects[0] ?? repo?.boards[0];
  if (!repo || repo.rest || !of) {
    if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
    about.replaceChildren(h("p", { className: "error", role: "alert", text: repo && !of ? "That repository is empty, so there is nothing to copy." : "The repository to copy isn't there, or you can't view it." }));
    return;
  }
  const board = !repo.projects.length;
  let when: string | null = null;
  if (copyAt) {
    const doc = copyAt.doc === "board" ? `boards/${encodeURIComponent(board ? of.id : (repo.projects[0].board ?? ""))}` : `projects/${encodeURIComponent(of.id)}/schematic`;
    const then = await fetch(`/api/${doc}/history/${copyAt.seq}/project`);
    if (!then.ok) {
      if (then.status !== 404) throw new Error(`HTTP ${then.status}`);
      about.replaceChildren(h("p", { className: "error", role: "alert", text: "The version to copy isn't there." }));
      return;
    }
    when = versionText((await then.json()) as ProjectVersions);
  }
  copyOf = { repo, name: of.name, title: of.title ?? "", board };
  const from = h("a", { href: repo.url, text: repo.path });
  about.replaceChildren(
    when
      ? h("p", {}, "Copies ", from, ` as it was ${when}. ${board ? "" : "Any other files in the repository are copied as they are now. "}Its history stays with the original.`)
      : h("p", {}, "Copies ", from, board ? " as it is now. Its history stays with the original." : " as it is now, with its libraries and any other files in the repository. Its history stays with the original."),
    ...(repo.visibility === "private" ? [h("p", { className: "muted small", text: "The original is private, so the copy is private too." })] : []),
  );
  if (start !== "copy") return;
  suggestCopyName();
  showStart();
  nameInput.focus();
  nameInput.select();
}

/** Open what was just made: at the place the person came for (&go=, places/open.ts), if they came for one. */
function openNew(url: string) {
  const to = new URL(url, location.href);
  const place = new URLSearchParams(location.search).get("go");
  if (place) to.searchParams.set("go", place);
  location.href = to.href;
}

/** Make the project named in the form (empty, from the chosen template, or a copy), and open it. */
async function createProject(org: string, folder: string[]) {
  submit.disabled = true;
  const copy = start === "copy" ? copyOf!.repo.path : undefined;
  tell(!copy ? "Creating the project…" : copyOf!.board ? "Copying the board…" : "Copying the project…");
  try {
    const res = await fetch("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: nameInput.value.trim(), title: titleInput.value, org, folder: folder.join("/"), template: start === "template" ? templates.chosen!.id : undefined, copy, at: copy && copyAt ? copyAt : undefined }),
    });
    const body = (await res.json()) as { url?: string; error?: string };
    if (!res.ok || !body.url) throw new Error(body.error ?? `HTTP ${res.status}`);
    openNew(body.url);
  } catch (err) {
    tell(`Couldn't ${copy ? "make the copy" : "create the project"}: ${(err as Error).message}`, true);
    submit.disabled = false;
  }
}

$<HTMLFormElement>("upload").addEventListener("submit", async (e) => {
  e.preventDefault();
  // ("<org>[/<folder path>]": POST /api/projects takes them apart)
  const [org, ...folder] = into.split("/");
  if (start === "git" && !gitGot) {
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      if (!(await fetchGit())) return showSubmit();
    } catch (err) {
      showSubmit();
      tell((err as Error).message, true);
      return;
    }
  }
  if (start !== "upload" && start !== "git") {
    // (Enter in a text box submits the form too)
    if (!submit.disabled) await createProject(org, folder);
    return;
  }
  const k = kindOfChoice(chosen);
  if (k.kind === "none") return;
  const form = new FormData();
  form.append("title", titleInput.value);
  form.append("org", org);
  if (folder.length) form.append("folder", folder.join("/"));
  submit.disabled = true;
  if (k.kind === "convert") {
    try {
      await convert(k.files, form);
    } catch (err) {
      const { message, cause } = err as Error;
      tell(cause === "upload" ? message : `Conversion failed: ${message}`, true);
      submit.disabled = false;
    }
    return;
  }
  let url = "/api/projects";
  if (k.kind === "zip" && projectsIn.length) {
    appendFiles(form, await filesOfProject(k.zip));
  } else if (k.kind === "zip") {
    form.append("zip", k.zip, k.zip.name);
  } else if (k.kind === "project") {
    appendFiles(form, chosen.map((c) => ({ path: c.path || c.file.name, file: c.file })));
  } else {
    url = "/api/boards";
    form.append("pcb", k.pcb, k.pcb.name);
    if (k.pro) form.append("pro", k.pro, k.pro.name);
  }
  tell(start === "git" ? "Creating the project…" : k.kind === "board" ? "Uploading and checking the board…" : "Uploading and checking the project…");
  try {
    const res = await fetch(url, { method: "POST", body: form });
    const body = (await res.json()) as { url?: string; error?: string };
    if (!res.ok || !body.url) throw new Error(body.error ?? `HTTP ${res.status}`);
    openNew(body.url);
  } catch (err) {
    tell(`${start === "git" ? "Couldn't create the project" : "Upload failed"}: ${(err as Error).message}`, true);
    submit.disabled = false;
  }
});

if (!newRepoPage) {
  void refresh().catch(refreshFailed);
  setInterval(() => void refresh().catch(refreshFailed), 10_000);
}
