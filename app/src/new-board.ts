// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The half a design is missing: a project without a board gets one (its Board view says so, with Create Board and a place
// to drop a .kicad_pcb), and a board uploaded alone gets a schematic, which makes it a project (the ⋯ menu's Add a
// Schematic). The server tells every open page (server/src/projects.ts), which reloads with both.

import { DialogShell } from "./collab/dialog-shell";
import { readDrop, type Chosen } from "./collab/import-plan";

/** The marker in the URL of the page that made the board, for after its reload. */
const NEW_BOARD = "#new-board";

/** Is this the page Create Board reloaded? (Once.) */
export function boardAdded() {
  if (location.hash !== NEW_BOARD) return false;
  history.replaceState(history.state, "", location.pathname + location.search);
  return true;
}

async function post(url: string) {
  const res = await fetch(url, { method: "POST" });
  if (res.ok) return;
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  throw new Error(body.error ?? `HTTP ${res.status}`);
}

const failure = (what: string, e: unknown) => (e instanceof TypeError ? "Couldn't reach the server. Check your connection and try again." : `${what}: ${(e as Error).message}`);

/** Where @a project's board would be, on @a stage. @a update: Update Files with files dropped there. */
export function newBoardPane(stage: HTMLElement, project: { id: string; name: string }, update: (files: Chosen[]) => void) {
  const pane = document.createElement("div");
  pane.className = "placeholder no-board";
  const text = document.createElement("p");
  text.textContent = "This project doesn't have a board yet.";
  const create = document.createElement("button");
  create.type = "button";
  create.className = "primary-btn";
  create.textContent = "Create Board";
  const drop = document.createElement("p");
  drop.className = "dlg-note";
  const pick = document.createElement("button");
  pick.type = "button";
  pick.textContent = "Choose Board File…";
  const input = Object.assign(document.createElement("input"), { type: "file", accept: ".kicad_pcb", hidden: true });
  drop.append("Already have one? Drop its .kicad_pcb file here, or ", pick, input);
  const error = document.createElement("div");
  error.className = "dlg-error";
  error.setAttribute("role", "alert");
  pane.append(text, create, drop, error);
  stage.replaceChildren(pane);

  create.addEventListener("click", async () => {
    create.disabled = true;
    create.textContent = "Creating…";
    error.textContent = "";
    // (The page reloads once the server says the board is there, which can be before its answer)
    history.replaceState(history.state, "", NEW_BOARD);
    try {
      await post(`/api/projects/${encodeURIComponent(project.id)}/board`);
    } catch (e) {
      history.replaceState(history.state, "", location.pathname + location.search);
      create.disabled = false;
      create.textContent = "Create Board";
      error.textContent = failure("Couldn't create the board", e);
    }
  });

  pick.addEventListener("click", () => input.click());
  input.addEventListener("change", () => {
    const files = [...(input.files ?? [])].map((file) => ({ file, path: "" }));
    // (The same file can be chosen again)
    input.value = "";
    if (files.length) update(asBoardOf(project.name, files));
  });

  // (Not the page's own drop, which opens a board to look at)
  pane.addEventListener("dragover", (e) => {
    e.preventDefault();
    e.stopPropagation();
    pane.classList.add("over");
  });
  pane.addEventListener("dragleave", (e) => {
    if (!pane.contains(e.relatedTarget as Node | null)) pane.classList.remove("over");
  });
  pane.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    pane.classList.remove("over");
    if (!e.dataTransfer) return;
    readDrop(e.dataTransfer)
      .then((files) => files.length && update(asBoardOf(project.name, files)))
      .catch((err) => (error.textContent = `Couldn't read the dropped files: ${(err as Error).message}`));
  });
}

/** One board dropped by itself is the project's, whatever its name: KiCad wants the project's name on it. */
export function asBoardOf(project: string, files: Chosen[]): Chosen[] {
  const boards = files.filter((f) => /\.kicad_pcb$/i.test(f.file.name));
  if (boards.length !== 1 || boards[0].path) return files;
  return files.map((f) => (f === boards[0] ? { ...f, path: `${project}.kicad_pcb` } : f));
}

/** The ⋯ menu's Add a Schematic, for a board alone. */
export class AddSchematicDialog {
  private readonly shell: DialogShell;

  constructor(private readonly board: string, private readonly status: (text: string) => void) {
    this.shell = new DialogShell("add-schematic", "Add a Schematic", "Add Schematic", () => this.add(), "add-schematic");
    for (const text of [
      "This board becomes a project with an empty schematic beside it, and reloads for everyone who has it open. Its link, its history, and everything on it stay as they are.",
      "KiCad can't draw a schematic from a board, so you add the symbols yourself.",
    ]) {
      const p = document.createElement("p");
      p.className = "dlg-question";
      p.textContent = text;
      this.shell.body.append(p);
    }
  }

  open() {
    this.adding(false);
    this.shell.open();
  }

  private adding(on: boolean) {
    this.shell.ok.disabled = on;
    this.shell.ok.textContent = on ? "Adding…" : "Add Schematic";
  }

  private async add() {
    this.adding(true);
    try {
      await post(`/api/boards/${encodeURIComponent(this.board)}/schematic`);
      this.status("Schematic added: reloading…");
      return true;
    } catch (e) {
      this.adding(false);
      this.shell.error.textContent = failure("Couldn't add a schematic", e);
      return false;
    }
  }
}
