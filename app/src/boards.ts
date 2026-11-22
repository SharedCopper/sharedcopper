// SPDX-License-Identifier: AGPL-3.0-or-later
// The board list page (/): upload a board, open one (/b/<id>), download one.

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
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const NAME_KEY = "sharedcopper.name";

const nameInput = $<HTMLInputElement>("name");
try {
  nameInput.value = localStorage.getItem(NAME_KEY) ?? "";
} catch {
  // storage blocked: the editor will ask
}
nameInput.addEventListener("input", () => {
  try {
    if (nameInput.value.trim()) localStorage.setItem(NAME_KEY, nameInput.value.trim());
    else localStorage.removeItem(NAME_KEY);
  } catch {
    // ignore
  }
});

/** Local time first, UTC on hover. */
function when(ms: number | null | undefined) {
  if (!ms) return { text: "—", title: "" };
  const d = new Date(ms);
  const today = new Date().toDateString() === d.toDateString();
  const text = today
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZoneName: "short" })
    : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  return { text, title: d.toISOString().replace(/\.\d+Z$/, "Z") };
}

function format(b: BoardRow) {
  if (!b.fileVersion) return "";
  const release = b.generatorVersion ? `KiCad ${b.generatorVersion}` : "KiCad";
  return `${release} (${b.fileVersion})`;
}

function cell(text: string, title = "") {
  const td = document.createElement("td");
  td.textContent = text;
  if (title) td.title = title;
  return td;
}

function link(text: string, href: string, title: string, download = false) {
  const a = document.createElement("a");
  a.textContent = text;
  a.href = href;
  a.title = title;
  if (download) a.setAttribute("download", "");
  return a;
}

async function refresh() {
  const res = await fetch("/api/boards");
  const boards = (await res.json()) as BoardRow[];
  const body = $("boards");
  if (!boards.length) {
    body.innerHTML = `<tr><td colspan="6" class="muted">No boards yet. Add one above.</td></tr>`;
    return;
  }
  body.replaceChildren(
    ...boards.map((b) => {
      const tr = document.createElement("tr");
      const nameTd = document.createElement("td");
      nameTd.append(link(b.title || b.name, `/b/${b.id}`, `Open ${b.name}.kicad_pcb`));
      if (b.title) nameTd.append(Object.assign(document.createElement("div"), { className: "muted small", textContent: `${b.name}.kicad_pcb` }));
      const added = when(b.createdAt);
      const changed = when(b.lastChange);
      const now = document.createElement("td");
      for (const c of b.clients ?? []) {
        const dot = Object.assign(document.createElement("span"), { className: "peer", textContent: c.name });
        dot.style.borderColor = c.color;
        now.append(dot);
      }
      const actions = document.createElement("td");
      actions.className = "actions";
      const api = `/api/boards/${b.id}/download`;
      actions.append(
        link("Open", `/b/${b.id}`, "Open the live board"),
        link("KiCad 10", `${api}?format=kicad10`, "Download for KiCad 10.0", true),
        link("Native", `${api}?format=native`, "Download in KiCad nightly's format", true),
      );
      tr.append(
        nameTd,
        cell(`${added.text}${b.uploadedBy ? ` · ${b.uploadedBy}` : ""}`, added.title),
        cell(b.seq === null && !b.lastChange ? "no edits" : changed.text, changed.title),
        cell(format(b)),
        now,
        actions,
      );
      return tr;
    }),
  );
}

// ---- upload

const files = $<HTMLInputElement>("files");
const submit = $<HTMLButtonElement>("submit");
const uploadStatus = $("upload-status");
let chosen: File[] = [];

function choose(list: FileList | File[]) {
  chosen = [...list];
  const pcb = chosen.find((f) => f.name.toLowerCase().endsWith(".kicad_pcb"));
  const pro = chosen.find((f) => f.name.toLowerCase().endsWith(".kicad_pro"));
  submit.disabled = !pcb;
  $("drop-text").textContent = pcb ? `${pcb.name}${pro ? ` + ${pro.name}` : " (no project file: default design rules)"}` : "Pick a .kicad_pcb file";
}
files.addEventListener("change", () => files.files && choose(files.files));
const drop = $("drop");
drop.addEventListener("dragover", (e) => {
  e.preventDefault();
  drop.classList.add("over");
});
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  if (e.dataTransfer?.files.length) choose(e.dataTransfer.files);
});

$<HTMLFormElement>("upload").addEventListener("submit", async (e) => {
  e.preventDefault();
  const pcb = chosen.find((f) => f.name.toLowerCase().endsWith(".kicad_pcb"));
  if (!pcb) return;
  const pro = chosen.find((f) => f.name.toLowerCase().endsWith(".kicad_pro"));
  const form = new FormData();
  form.append("pcb", pcb, pcb.name);
  if (pro) form.append("pro", pro, pro.name);
  form.append("title", $<HTMLInputElement>("title").value);
  form.append("by", nameInput.value.trim());
  submit.disabled = true;
  uploadStatus.textContent = "Uploading and checking the board…";
  try {
    const res = await fetch("/api/boards", { method: "POST", body: form });
    const body = (await res.json()) as { url?: string; error?: string };
    if (!res.ok || !body.url) throw new Error(body.error ?? `HTTP ${res.status}`);
    location.href = body.url;
  } catch (err) {
    uploadStatus.textContent = `Upload failed: ${(err as Error).message}`;
    submit.disabled = false;
  }
});

void refresh().catch((e) => ($("boards").innerHTML = `<tr><td colspan="6">Could not load the list: ${String(e)}</td></tr>`));
setInterval(() => void refresh().catch(() => {}), 10_000);
