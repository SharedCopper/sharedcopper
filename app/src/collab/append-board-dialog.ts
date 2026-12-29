// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Append Board (File menu; here the Draw menu, beside Design Block): everything on another board, one of the
// user's own here or a file, follows the pointer until a click places it (core-harness/src/pcb_design_blocks.h
// EditAppendDrag()). The dialog shows the board first, and says what it brings: copper layers this board lacks, and
// references both use.

import type { CoreClient } from "../client";
import { h } from "../pages/ui";
import type { AppendPreview } from "../protocol";
import { BoardSource, type OtherBoard } from "./board-source";
import { Segmented } from "./controls";
import { DialogShell } from "./dialog-shell";
import { drawPreview } from "./footprints";

export interface AppendBoardDeps {
  client: CoreClient;
  /** This board's document. */
  self: string;
  /** Why nothing can be placed now, or "". */
  locked(): string;
  /** Put it on the pointer. */
  place(board: { text: string; name: string; group: boolean }): Promise<unknown>;
}

const count = (n: number, noun: string) => `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;

/** "R1, R2, and R3", or the first few of many. */
function some(refs: string[]) {
  const shown = refs.slice(0, 4);
  if (refs.length > 4) return `${shown.join(", ")}, and ${refs.length - 4} more`;
  return shown.length > 2 ? `${shown.slice(0, -1).join(", ")}, and ${shown.at(-1)}` : shown.join(" and ");
}

export class AppendBoardDialog {
  private readonly shell: DialogShell;
  readonly source: BoardSource;
  private readonly canvas = h("canvas", { role: "img", "aria-label": "No preview" });
  private readonly empty = h("span", { className: "ab-empty", text: "Choose a board to preview" });
  private readonly info = h("div", { className: "ab-info", role: "status" });
  private readonly as: Segmented<"group" | "loose">;
  private board: OtherBoard | null = null;
  private seq = 0;
  /** The board shown (tests read it). */
  last: AppendPreview | null = null;

  constructor(private readonly deps: AppendBoardDeps) {
    this.shell = new DialogShell("append-board", "Append Board", "Place", () => this.submit(), "append-board");
    this.shell.dialog.classList.add("append-board-dialog");
    this.source = new BoardSource({
      id: "append-board",
      self: deps.self,
      onChange: (board, error, busy) => void this.show(board, error, busy),
      onChoose: () => {
        if (!this.shell.ok.disabled) this.shell.form.requestSubmit();
      },
    });
    this.source.takeDrops(this.shell.dialog);
    this.as = new Segmented<"group" | "loose">("Place as", [["group", "Group"], ["loose", "Separate Items"]], "group");
    this.as.el.classList.add("compact");
    this.shell.body.append(
      h("div", { className: "ab-cols" }, this.source.el, h("div", { className: "ab-side" }, h("div", { className: "ab-preview" }, this.canvas, this.empty), this.info)),
      h("div", { className: "block-place" }, h("span", { className: "dlg-note", text: "Place as" }), this.as.el),
    );
  }

  get shown() {
    return this.shell.dialog.open;
  }

  async open() {
    this.shell.ok.disabled = true;
    this.shell.open();
    await this.source.open();
    this.source.focus();
  }

  private async show(board: OtherBoard | null, error: string, busy: string) {
    const mine = ++this.seq;
    this.board = null;
    this.last = null;
    this.shell.ok.disabled = true;
    this.shell.error.textContent = error;
    this.info.textContent = busy;
    if (!board) return this.draw(null);
    this.info.textContent = "Loading preview…";
    const p = await this.deps.client.request("sharedcopper.board.v1.AppendPreview", { text: board.pcb }).catch((e: unknown): AppendPreview => ({ ok: false, error: String(e) }) as AppendPreview);
    if (mine !== this.seq || !this.shown) return;
    this.last = p;
    this.draw(p.ok ? p : null, board.name);
    this.info.textContent = "";
    if (!p.ok) {
      this.shell.error.textContent = p.error ?? "The selected board can't be read.";
      return;
    }
    if (!p.items) {
      this.shell.error.textContent = "The selected board is empty.";
      return;
    }
    const locked = this.deps.locked();
    const more = p.copperLayers - p.copperLayersHere;
    const lines = [
      `${count(p.footprints, "part")}, ${count(p.copperLayers, "copper layer")}`,
      more > 0 ? `The open board has ${count(p.copperLayersHere, "copper layer")}; ${more} more will be added.` : "",
      p.sameReferences.length ? `Both boards use ${some(p.sameReferences)}. To renumber parts afterward, choose Reannotate by Position… in the ⋯ menu.` : "",
    ];
    this.info.replaceChildren(...lines.filter(Boolean).map((text) => h("p", { text })));
    this.shell.error.textContent = locked;
    this.board = board;
    this.shell.ok.disabled = !!locked;
  }

  private draw(p: AppendPreview | null, label = "No preview") {
    // (As sharp as the screen)
    this.canvas.width = Math.round(this.canvas.clientWidth * devicePixelRatio);
    this.canvas.height = Math.round(this.canvas.clientHeight * devicePixelRatio);
    drawPreview(this.canvas, p);
    this.empty.hidden = !!p || !!this.info.textContent || !!this.shell.error.textContent;
    this.canvas.setAttribute("aria-label", label);
  }

  private async submit() {
    const { board } = this;
    if (!board) return false;
    const group = this.as.get() === "group";
    // (the pointer is free once the dialog is gone)
    void this.shell.closed().then(() => this.deps.place({ text: board.pcb, name: board.name, group }));
    return true;
  }
}
