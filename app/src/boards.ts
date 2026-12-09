// SPDX-License-Identifier: AGPL-3.0-or-later
// The home page (/): the account menu, invitations to join orgs, the repos (signed in: the user's orgs'; signed
// out: the public ones), and the board and project lists. Upload a board or a whole KiCad project (a folder, or
// its zip), or another tool's board (converted to KiCad in this browser or on the server), into a new repo of one
// of the user's orgs (chips); open one (its repo's page, /<org>/<repo>: app/src/repo-urls.ts), see a project's
// sheet hierarchy, download a board or a project, delete one (confirmed inline in its row; a project's board goes
// with its project). /new is the upload alone (a new repository; ?org=<slug> picks the org).

import { deletedStatus, deleteDocument, deleteFailure, deletePrompt, type DeleteTarget } from "./collab/delete-doc";
import { convertedBoard, importFailure, isOtherToolBoard, OTHER_TOOL_EXTENSIONS, type ImportReply } from "./convert-formats";
import type { ConvertMessage, ConvertRequest } from "./convert.worker";
import type { InvitationForMe, OrgSummary, RepoList } from "./account-types";
import { accountMenu, loadMe, loginUrl } from "./pages/menu";
import { repoList } from "./pages/repo-list";
import { h, roleArticle, segmented, time } from "./pages/ui";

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

/** /new: the upload alone (a new repository), into ?org=<slug> if given. */
const newRepoPage = location.pathname === "/new";
/** The organization uploads go into (its slug), remembered in this browser. */
const INTO_KEY = "sharedcopper.org";
let into = "";

function readInto() {
  try {
    return localStorage.getItem(INTO_KEY) ?? "";
  } catch {
    return "";
  }
}

/** The orgs the user can make repos in, as chips: ?org=, else the last one used, else their own. */
function intoChips(orgs: OrgSummary[]) {
  const can = orgs.filter((o) => o.role === "owner" || o.role === "editor");
  const asked = new URLSearchParams(location.search).get("org") ?? readInto();
  into = can.find((o) => o.slug === asked)?.slug ?? can.find((o) => o.personal)?.slug ?? can[0]?.slug ?? "";
  const chips = segmented(
    "Organization",
    can.map((o) => ({ value: o.slug, label: o.personal ? `${o.slug} (you)` : o.slug })),
    into,
    (v) => {
      into = v;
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
  return can.length > 0;
}

/** Invitations to join an org: accept or decline here. */
function invitations(list: InvitationForMe[]) {
  const box = $("invitations");
  box.hidden = !list.length;
  box.replaceChildren(
    ...list.map((i) => {
      const status = Object.assign(document.createElement("span"), { className: "row-error" });
      status.setAttribute("role", "alert");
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
      const row = Object.assign(document.createElement("p"), { className: "notice invitation" });
      row.append(
        `${i.inviter} invited you to join ${i.org.name} as ${roleArticle(i.role)}. `,
        Object.assign(document.createElement("button"), { type: "button", textContent: "Accept", onclick: answer(true) }),
        Object.assign(document.createElement("button"), { type: "button", className: "quiet-btn", textContent: "Decline", onclick: answer(false) }),
        status,
      );
      return row;
    }),
  );
}

async function account() {
  const me = await loadMe();
  $("account-slot").replaceWith(accountMenu(me));
  const signedIn = !!me?.user;
  $("sign-in-card").hidden = signedIn;
  if (me?.user) {
    $("upload-card").hidden = false;
    if (!intoChips(me.orgs)) {
      $("upload-card").hidden = true;
      $("sign-in-card").hidden = false;
      $("sign-in-card").querySelector("p")!.textContent = "You're not an editor or owner of any organization, so you can't add repositories yet.";
    }
    invitations(me.invitations);
  }
  if (newRepoPage) {
    document.title = "New repository · SharedCopper";
    $("upload-title").textContent = "New repository";
    for (const id of ["repos-card", "projects-card", "boards-card", "list-status"]) $(id).hidden = true;
    if (!signedIn) location.replace(loginUrl());
    return;
  }
  const list = await (await fetch("/api/repos")).json() as RepoList;
  const mine = list.scope === "mine";
  // (Signed out with nothing public to show, the list is just a way in)
  const nothingPublic = !mine && !list.repos.length;
  $("repos-title").textContent = mine ? "Your repositories" : nothingPublic ? "Repositories" : "Public repositories";
  const empty = mine
    ? $("upload-card").hidden
      ? "No repositories yet."
      : "No repositories yet. Upload a project or board below."
    : h("span", {}, h("a", { href: loginUrl(), text: "Sign in" }), " to see your repositories.");
  $("repos").replaceChildren(repoList(list.repos, empty));
}

void account().catch((e) => ($("repos").textContent = `Couldn't load your account: ${(e as Error).message}`));

/** Local time, short (the board table's cells show it with UTC a tap away: timeCell). */
function when(ms: number | null | undefined) {
  if (!ms) return { text: "—" };
  const d = new Date(ms);
  const today = new Date().toDateString() === d.toDateString();
  const text = today
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZoneName: "short" })
    : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  return { text };
}

function format(b: { fileVersion?: number | null; generatorVersion?: string | null }) {
  if (!b.fileVersion) return "";
  const release = b.generatorVersion ? `KiCad ${b.generatorVersion}` : "KiCad";
  return `${release} (${b.fileVersion})`;
}

function cell(text: string) {
  const td = document.createElement("td");
  td.textContent = text;
  return td;
}

/** A time cell: local, a tap shows UTC (pages/ui.ts time); @a fallback when there's none. */
function timeCell(ms: number | null | undefined, fallback: string, suffix = "") {
  const td = document.createElement("td");
  if (ms) td.append(time(ms), suffix);
  else td.textContent = fallback;
  return td;
}

/** A link whose text is short ("Open", "KiCad 10"): @a label says what it does. */
function link(text: string, href: string, label: string, download = false) {
  const a = document.createElement("a");
  a.textContent = text;
  a.href = href;
  a.setAttribute("aria-label", label);
  if (download) a.setAttribute("download", "");
  return a;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A link without a tooltip (the page's newer parts carry their meaning in the text). */
function plainLink(text: string, href: string, download = false) {
  const a = Object.assign(document.createElement("a"), { textContent: text, href });
  if (download) a.setAttribute("download", "");
  return a;
}

/** The project's mirror: when it last synced, or what keeps it from syncing. */
function mirrorLine(m: MirrorInfo) {
  const line = Object.assign(document.createElement("div"), { className: "mirror small" });
  const repo = Object.assign(plainLink(m.label, m.webUrl), { target: "_blank", rel: "noopener" });
  const s = m.status;
  const span = (text: string) => document.createTextNode(text);
  if (!s) line.append(span("Not yet synced with "), repo);
  else if (s.result === "diverged") {
    line.classList.add("mirror-problem");
    line.append(repo, span(`: both sides changed. SharedCopper's changes are on ${s.branch}. Merge them into ${m.branch}.`));
  } else if (s.result === "blocked") {
    line.classList.add("mirror-problem");
    const why = (s.lines ?? []).find((l) => l.startsWith("  "))?.trim() ?? s.lines?.[0] ?? "";
    line.append(span("Can't import from "), repo, span(`.${why ? ` ${why}` : ""} Fix it on ${m.branch}.`));
  } else if (s.result === "error") {
    line.classList.add("mirror-problem");
    line.append(span("Couldn't sync with "), repo, span(` · ${when(s.at).text}: ${s.message}`));
  } else line.append(span("Synced with "), repo, span(` · ${when(m.lastOk ?? s.at).text}`));
  return line;
}

function peers(clients: { name: string; color: string }[]) {
  const now = document.createElement("td");
  for (const c of clients ?? []) {
    const dot = Object.assign(document.createElement("span"), { className: "peer", textContent: c.name });
    dot.style.borderColor = c.color;
    now.append(dot);
  }
  return now;
}

// ---- delete: the row's Delete turns its actions into "Delete <name>? This removes it for everyone."

const listStatus = $("list-status");
/** Rows with a confirm open or a delete under way ("board:<id>"): the periodic refresh waits for them. */
const busyRows = new Set<string>();
/** Why the server refused a row's delete, shown in the row (until it goes, or the next try). */
const rowErrors = new Map<string, string>();

/** The actions' Delete for a board or project @a row, and the error of its last try. */
function addDelete(target: DeleteTarget, row: HTMLElement, actions: HTMLElement) {
  const { kind, id, name } = target;
  const key = `${kind}:${id}`;
  const button = Object.assign(document.createElement("button"), { type: "button", className: "link-btn danger", textContent: "Delete" });
  button.setAttribute("aria-label", `Delete ${name}`);
  actions.append(button);
  const error = Object.assign(document.createElement("div"), { className: "row-error", textContent: rowErrors.get(key) ?? "" });
  error.setAttribute("role", "alert");
  actions.after(error);

  button.addEventListener("click", () => {
    busyRows.add(key);
    error.textContent = "";
    rowErrors.delete(key);
    const before = [...actions.childNodes];
    const confirm = Object.assign(document.createElement("div"), { className: "confirm" });
    confirm.setAttribute("role", "group");
    confirm.setAttribute("aria-label", `Delete ${name}`);
    const text = Object.assign(document.createElement("span"), { className: "confirm-text", textContent: deletePrompt(target) });
    const yes = Object.assign(document.createElement("button"), { type: "button", className: "danger-btn", textContent: "Delete" });
    const no = Object.assign(document.createElement("button"), { type: "button", className: "quiet-btn", textContent: "Cancel" });
    const buttons = Object.assign(document.createElement("span"), { className: "confirm-buttons" });
    buttons.append(yes, no);
    confirm.append(text, buttons);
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
      const list = row.parentElement;
      row.remove();
      listStatus.textContent = deletedStatus(name);
      // The list's "nothing here" line, once the last row went
      if (list && !list.children.length && !busyRows.size) void refresh().catch((e) => (listStatus.textContent = `Could not reload the list: ${e}`));
    });
  });
}

function renderProjects(projects: ProjectRow[]) {
  const host = $("projects");
  // The list refreshes every few seconds: keep the sheet lists the user opened open
  const open = new Set([...host.querySelectorAll<HTMLElement>("details[open]")].map((d) => d.dataset.project));
  if (!projects.length) {
    host.innerHTML = `<p class="muted">No projects yet. Drop a project folder or .zip above.</p>`;
    return;
  }
  host.replaceChildren(
    ...projects.map((p) => {
      const card = Object.assign(document.createElement("article"), { className: "project" });
      card.setAttribute("aria-label", p.title || p.name);
      card.dataset.projectCard = p.id;
      const head = Object.assign(document.createElement("div"), { className: "project-head" });
      const title = Object.assign(document.createElement("h2"), { className: "project-title" });
      title.append(plainLink(p.title || p.name, p.url));
      const added = when(p.createdAt);
      const changed = when(p.lastChange);
      const meta = Object.assign(document.createElement("div"), {
        className: "muted small",
        textContent: [
          `${p.name}.kicad_pro`,
          format(p),
          `added ${added.text}${p.uploadedBy ? ` by ${p.uploadedBy}` : ""}`,
          p.board ? (p.seq === null && !p.lastChange ? "board: no edits" : `board changed ${changed.text}`) : "no board",
        ]
          .filter(Boolean)
          .join(" · "),
      });
      const actions = Object.assign(document.createElement("div"), { className: "actions" });
      const api = `/api/projects/${p.id}/download`;
      actions.append(plainLink("Open", p.url));
      if (p.boardUrl) actions.append(plainLink("Board Only", p.boardUrl));
      actions.append(
        plainLink("Zip (KiCad 10)", `${api}?format=kicad10`, true),
        plainLink("Zip (Nightly)", `${api}?format=native`, true),
      );
      head.append(title, actions);
      addDelete({ kind: "project", id: p.id, name: p.title || p.name, hasBoard: !!p.board }, card, actions);
      const now = peers(p.clients);
      now.className = "project-peers";

      // The sheet hierarchy, each sheet a link into the project
      const sheets = Object.assign(document.createElement("details"), { className: "sheets", open: open.has(p.id) });
      sheets.dataset.project = p.id;
      const summary = Object.assign(document.createElement("summary"), {
        textContent: `${plural(p.sheets.length, "sheet")}, ${plural(p.sheets.reduce((n, s) => n + s.symbols, 0), "symbol")}`,
      });
      const list = Object.assign(document.createElement("ul"), { className: "sheet-list" });
      for (const s of p.sheets) {
        const li = document.createElement("li");
        li.style.paddingLeft = `${s.depth * 16}px`;
        const name = s.depth === 0 ? `${p.name} (root)` : s.name;
        li.append(
          Object.assign(document.createElement("span"), { className: "page-no", textContent: s.page }),
          plainLink(name, `${p.url}?sheet=${encodeURIComponent(s.path)}`),
          Object.assign(document.createElement("span"), { className: "muted small", textContent: ` ${s.file} · ${plural(s.symbols, "symbol")}` }),
        );
        list.append(li);
      }
      sheets.append(summary, list);
      card.append(head, meta, ...(p.mirror ? [mirrorLine(p.mirror)] : []), now, sheets);
      return card;
    }),
  );
}

async function refresh() {
  const [boards, projects] = await Promise.all([
    fetch("/api/boards").then((r) => r.json() as Promise<BoardRow[]>),
    fetch("/api/projects").then((r) => (r.ok ? (r.json() as Promise<ProjectRow[]>) : [])),
  ]);
  // Not while a row asks to confirm a delete, or is deleting: this would rebuild it
  if (busyRows.size) return;
  const ids = new Set([...boards.map((b) => `board:${b.id}`), ...projects.map((p) => `project:${p.id}`)]);
  for (const key of rowErrors.keys()) if (!ids.has(key)) rowErrors.delete(key);
  renderProjects(projects);
  const body = $("boards");
  const alone = boards.filter((b) => !b.project);
  if (!alone.length) {
    body.innerHTML = `<tr><td colspan="6" class="muted">No standalone boards yet. Add one above.</td></tr>`;
    return;
  }
  body.replaceChildren(
    ...alone.map((b) => {
      const tr = document.createElement("tr");
      const nameTd = document.createElement("td");
      nameTd.append(link(b.title || b.name, b.url, `Open ${b.name}.kicad_pcb`));
      if (b.title) nameTd.append(Object.assign(document.createElement("div"), { className: "muted small", textContent: `${b.name}.kicad_pcb` }));
      const actionsTd = Object.assign(document.createElement("td"), { className: "actions-cell" });
      const actions = Object.assign(document.createElement("span"), { className: "actions" });
      actionsTd.append(actions);
      const api = `/api/boards/${b.id}/download`;
      actions.append(
        link("Open", b.url, "Open the live board"),
        link("KiCad 10", `${api}?format=kicad10`, "Download for KiCad 10.0", true),
        link("Native", `${api}?format=native`, "Download in KiCad nightly's format", true),
      );
      addDelete({ kind: "board", id: b.id, name: b.title || b.name }, tr, actions);
      tr.dataset.board = b.id;
      tr.append(
        nameTd,
        timeCell(b.createdAt, "—", b.uploadedBy ? ` · ${b.uploadedBy}` : ""),
        b.seq === null && !b.lastChange ? cell("no edits") : timeCell(b.lastChange, "—"),
        cell(format(b)),
        peers(b.clients),
        actionsTd,
      );
      return tr;
    }),
  );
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
let chosen: Chosen[] = [];

const lower = (c: Chosen) => c.file.name.toLowerCase();

/** What the chosen files are: a project (zip or folder), a board, or nothing usable. */
function kindOfChoice(list: Chosen[]) {
  const zip = list.find((c) => lower(c).endsWith(".zip"));
  if (zip) return { kind: "zip" as const, zip: zip.file };
  const pro = list.find((c) => lower(c).endsWith(".kicad_pro"));
  const sch = list.some((c) => lower(c).endsWith(".kicad_sch"));
  const pcb = list.find((c) => lower(c).endsWith(".kicad_pcb"));
  if (pro && sch) return { kind: "project" as const, pro: pro.file };
  if (pcb) return { kind: "board" as const, pcb: pcb.file, pro: pro?.file };
  if (list.length === 1 && isOtherToolBoard(list[0].file.name)) return { kind: "convert" as const, file: list[0].file };
  return { kind: "none" as const };
}

function choose(list: Chosen[]) {
  chosen = list;
  const k = kindOfChoice(list);
  submit.disabled = k.kind === "none";
  submit.textContent = k.kind === "convert" ? "Convert and open" : "Upload and open";
  $("convert").hidden = k.kind !== "convert";
  $("convert-result").hidden = true;
  uploadStatus.textContent = "";
  $("drop-text").textContent =
    k.kind === "zip"
      ? `Project zip: ${k.zip.name}`
      : k.kind === "project"
        ? `Project ${k.pro.name.replace(/\.kicad_pro$/i, "")}: ${plural(list.length, "file")}`
        : k.kind === "board"
          ? `${k.pcb.name}${k.pro ? ` + ${k.pro.name}` : " (no .kicad_pro; default design rules)"}`
          : k.kind === "convert"
            ? `${k.file.name}: board to convert`
            : "Choose a KiCad project (folder or .zip), a .kicad_pcb, or another tool's board file";
}

// ---- another tool's board: where it is converted (remembered in this browser)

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
      ? "Converted in this browser: the original file is not uploaded, only the converted KiCad board. First use downloads the converter and KiCad's fonts (about 12 MB)."
      : "The original file is uploaded and converted in memory; only the converted KiCad board is kept.";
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
filesInput.accept = `${filesInput.accept},${OTHER_TOOL_EXTENSIONS.join(",")}`;

/** Convert @a file in a worker of this page (the importer module), which ends with the file. */
function convertHere(file: File, progress: (text: string) => void): Promise<ImportReply> {
  const worker = new Worker(new URL("./convert.worker.ts", import.meta.url), { type: "module" });
  return new Promise<ImportReply>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<ConvertMessage>) => {
      const m = e.data;
      if ("progress" in m) progress(m.progress === "loading" ? "Downloading KiCad's importers…" : "Converting in this browser…");
      else if ("reply" in m) resolve(m.reply);
      else reject(new Error(m.error));
    };
    worker.onerror = (e) => reject(new Error(e.message || "the converter stopped"));
    void file.arrayBuffer().then((buffer) => {
      const data = new Uint8Array(buffer);
      const base = new URL(import.meta.env.BASE_URL, location.href).href;
      worker.postMessage({ name: file.name, data, base } satisfies ConvertRequest, [buffer]);
    }, reject);
  }).finally(() => worker.terminate());
}

async function post(url: string, form: FormData) {
  const res = await fetch(url, { method: "POST", body: form });
  const body = (await res.json()) as { url?: string; error?: string; report?: ImportReply["report"] };
  if (!res.ok || !body.url) throw new Error(body.error ?? `HTTP ${res.status}`);
  return { url: body.url, report: body.report ?? null };
}

/** Convert and add the board; if KiCad had something to say, show it before opening. */
async function convert(file: File, form: FormData) {
  let added: { url: string; report: ImportReply["report"] };
  if (where === "server") {
    form.append("file", file, file.name);
    uploadStatus.textContent = "Uploading and converting on the server…";
    added = await post("/api/convert", form);
  } else {
    const reply = await convertHere(file, (text) => (uploadStatus.textContent = text));
    if (!reply.ok) throw new Error(importFailure(reply));
    const board = convertedBoard(reply);
    form.append("pcb", board.pcb, board.pcb.name);
    if (board.pro) form.append("pro", board.pro, board.pro.name);
    if (board.dru) form.append("dru", board.dru, board.dru.name);
    uploadStatus.textContent = "Uploading the converted board…";
    added = { ...(await post("/api/boards", form)), report: reply.report };
  }
  const notes = [...(added.report?.errors ?? []), ...(added.report?.warnings ?? [])];
  if (!notes.length) {
    location.href = added.url;
    return;
  }
  const box = $("convert-result");
  const head = document.createElement("p");
  const s = added.report!.statistics;
  const count = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
  head.textContent = `Converted from ${added.report!.source_format}: ${count(s.footprints ?? 0, "footprint")}, ${count(s.tracks ?? 0, "track")}. KiCad reported:`;
  const list = document.createElement("ul");
  for (const n of notes) {
    const li = document.createElement("li");
    li.textContent = n;
    list.append(li);
  }
  const open = document.createElement("a");
  open.href = added.url;
  open.textContent = "Open Board";
  box.replaceChildren(head, list, open);
  box.hidden = false;
  uploadStatus.textContent = "";
}

$("pick-files").addEventListener("click", () => filesInput.click());
$("pick-folder").addEventListener("click", () => folderInput.click());
filesInput.addEventListener("change", () => filesInput.files && choose([...filesInput.files].map((file) => ({ file, path: "" }))));
folderInput.addEventListener("change", () => {
  if (folderInput.files) choose([...folderInput.files].map((file) => ({ file, path: file.webkitRelativePath || file.name })));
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
      .catch((err) => (uploadStatus.textContent = `Couldn't read the folder: ${err}`));
  } else if (e.dataTransfer?.files.length) {
    choose([...e.dataTransfer.files].map((file) => ({ file, path: "" })));
  }
});

$<HTMLFormElement>("upload").addEventListener("submit", async (e) => {
  e.preventDefault();
  const k = kindOfChoice(chosen);
  if (k.kind === "none") return;
  const form = new FormData();
  form.append("title", $<HTMLInputElement>("title").value);
  form.append("org", into);
  submit.disabled = true;
  if (k.kind === "convert") {
    try {
      await convert(k.file, form);
    } catch (err) {
      uploadStatus.textContent = `Conversion failed: ${(err as Error).message}`;
      submit.disabled = false;
    }
    return;
  }
  let url = "/api/projects";
  if (k.kind === "zip") {
    form.append("zip", k.zip, k.zip.name);
  } else if (k.kind === "project") {
    for (const c of chosen) form.append("files", c.file, c.file.name);
    form.append("paths", JSON.stringify(chosen.map((c) => c.path || c.file.name)));
  } else {
    url = "/api/boards";
    form.append("pcb", k.pcb, k.pcb.name);
    if (k.pro) form.append("pro", k.pro, k.pro.name);
  }
  uploadStatus.textContent = k.kind === "board" ? "Uploading and checking the board…" : "Uploading and checking the project…";
  try {
    const res = await fetch(url, { method: "POST", body: form });
    const body = (await res.json()) as { url?: string; error?: string };
    if (!res.ok || !body.url) throw new Error(body.error ?? `HTTP ${res.status}`);
    location.href = body.url;
  } catch (err) {
    uploadStatus.textContent = `Upload failed: ${(err as Error).message}`;
    submit.disabled = false;
  }
});

if (!newRepoPage) {
  void refresh().catch((e) => ($("boards").innerHTML = `<tr><td colspan="6">Could not load the list: ${String(e)}</td></tr>`));
  setInterval(() => void refresh().catch(() => {}), 10_000);
}
