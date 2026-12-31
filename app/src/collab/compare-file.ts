// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Compare with File…: a board or schematic someone has (a file sent back by mail, an older save, a zip of the project)
// against the live one. Each document's history shows the difference as it shows a version's (history-panel.ts); the
// server reads the files and finds it (server/src/session.ts compareFile()). Nothing is changed or kept.

import type { Views } from "../views";
import type { HistoryDock, HistoryOf } from "./history-dock";

const ENDINGS: Record<HistoryOf, RegExp> = { board: /\.(kicad_pcb|zip)$/i, sch: /\.(kicad_sch|zip)$/i };

export class CompareFile {
  private readonly input = Object.assign(document.createElement("input"), { type: "file", multiple: true });
  private busy = false;

  constructor(private readonly deps: { history: HistoryDock; views: Views; status(text: string): void }) {
    this.input.addEventListener("change", () => {
      const files = [...(this.input.files ?? [])];
      this.input.value = "";
      if (files.length) void this.compare(files);
    });
  }

  /** Ask for the files. */
  choose() {
    const { panels } = this.deps.history;
    this.input.accept = [...(panels.has("board") ? [".kicad_pcb"] : []), ...(panels.has("sch") ? [".kicad_sch"] : []), ".zip"].join(",");
    this.input.click();
  }

  /** Show how the page's documents differ from @a files: those the files have. */
  async compare(files: File[]) {
    const { history, views, status } = this.deps;
    if (this.busy) return;
    const asked = [...history.panels].flatMap(([of, panel]) => {
      const its = files.filter((f) => ENDINGS[of].test(f.name));
      return its.length ? [{ of, panel, its }] : [];
    });
    if (!asked.length) return status(`Choose ${[...(history.panels.has("board") ? ["a .kicad_pcb file"] : []), ...(history.panels.has("sch") ? ["one or more .kicad_sch files"] : [])].join(", ")}, or a .zip of the project.`);
    this.busy = true;
    status("Comparing…");
    try {
      const errors: (Error & { status?: number })[] = [];
      const plans = await Promise.all(asked.map(({ of, panel, its }) => panel.filePlan(its).then((plan) => ({ of, plan }), (e) => void errors.push(e as Error))));
      const found = plans.filter((p) => !!p);
      // (404: a zip with only the other of the two)
      const neither = errors.length > 1 ? new Error("No .kicad_pcb or .kicad_sch file was found. Choose one, or a .zip of the project.") : errors[0];
      const failed = errors.find((e) => e.status !== 404) ?? (found.length ? undefined : neither);
      if (failed) throw failed;
      // What differs is shown; when nothing does, the canvas on screen says so
      const differ = found.filter((f) => f.plan.diff.length);
      const show = differ.length ? differ : [found.find((f) => views.shows(f.of)) ?? found[0]];
      if (show.length === 2) views.set("split", false, "sch");
      else if (!views.shows(show[0].of)) views.set(show[0].of, false);
      await Promise.all(show.map(({ of, plan }) => history.panels.get(of)!.plan({ mode: "compare" }, plan)));
      history.reveal(show.length === 2 ? "sch" : show[0].of, false);
      status("");
    } catch (e) {
      status(e instanceof TypeError ? "Couldn't compare: The server can't be reached. Check your connection and try again." : `Couldn't compare: ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
  }
}
