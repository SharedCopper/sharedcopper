// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Board Setup as a panel beside the board (DIALOG_BOARD_SETUP's pages, KiCad's labels): so far its Project pages, Net
// Classes (pcbnew's columns: clearance, track width, via and µvia sizes, diff pair width and gap, PCB colour) and
// Text Variables. Both are pieces of the project file the schematic shares (core-harness/src/project_pieces.h):
// Apply is one edit of the board's collaboration session (setup/panel.ts), then the same change to the
// schematic's session when the board belongs to a project, as KiCad's two editors read one project file.

import type { CoreClient } from "../client";
import type { BoardSetupPage } from "../protocol";
import { SetupPanel, type Json, type NetClassColumn, type SendResult, type SetupData, type State } from "../setup/panel";
import type { CollabSession } from "./session";

export interface BoardSetupDeps {
  core: CoreClient;
  board: CollabSession;
  onMessage(text: string): void;
}

const PAGES: [BoardSetupPage, string][] = [
  ["net-settings", "Net Classes"],
  ["text-variables", "Text Variables"],
];

/** PANEL_SETUP_NETCLASSES' pcbnew columns (sizes in mm, as the project file holds them). */
const BOARD_COLUMNS: NetClassColumn[] = [
  { key: "clearance", label: "Clearance", kind: "length", unit: "mm" },
  { key: "track_width", label: "Track Width", kind: "length", unit: "mm" },
  { key: "via_diameter", label: "Via Size", kind: "length", unit: "mm" },
  { key: "via_drill", label: "Via Hole", kind: "length", unit: "mm" },
  { key: "microvia_diameter", label: "uVia Size", kind: "length", unit: "mm" },
  { key: "microvia_drill", label: "uVia Hole", kind: "length", unit: "mm" },
  { key: "diff_pair_width", label: "DP Width", kind: "length", unit: "mm" },
  { key: "diff_pair_gap", label: "DP Gap", kind: "length", unit: "mm" },
  { key: "pcb_color", label: "PCB Color", kind: "color" },
];

export class BoardSetupPanel extends SetupPanel<BoardSetupPage> {
  /** The project's schematic session, once the project page has opened it (null: a board alone). */
  private schematic: CollabSession | null = null;

  constructor(
    private readonly deps: BoardSetupDeps,
    host: HTMLElement,
    menuHost: HTMLElement,
  ) {
    super(host, menuHost, "board-setup", "Board Setup", PAGES, (t) => deps.onMessage(t));
    // (someone's Board or Schematic Setup change: the open page follows, unapplied changes kept on top)
    let seen = deps.board.serverSeq;
    deps.board.onChange(() => {
      if (deps.board.serverSeq === seen) return;
      seen = deps.board.serverSeq;
      // (hidden, it reads again when opened)
      if (this.shown) void this.refresh();
    });
  }

  /** The board belongs to a project: its Apply updates the schematic's copy of the project file too. */
  setSchematic(session: CollabSession) {
    this.schematic = session;
    if (this.shown) this.render();
  }

  protected async load(): Promise<SetupData<BoardSetupPage> | { error: string }> {
    const r = await this.deps.core.request("kicadweb.boardsetup.v1.Get", {});
    if (!r.ok) return { error: r.error ?? "Could not load Board Setup." };
    return { pages: r.pages as Record<BoardSetupPage, State>, defaults: r.defaults as Partial<Record<BoardSetupPage, State>> };
  }

  protected async send(page: BoardSetupPage, changes: Record<string, Json>): Promise<SendResult> {
    let res: SendResult = { ok: false, ops: [] };
    const r = await this.deps.board.edit(async () => (res = await this.deps.core.request("kicadweb.boardsetup.v1.Set", { kiid: page, changes })));
    if (!r.ok) return { ...r, invalid: res.invalid };
    // The schematic's copy of the project takes the same change (as KiCad's one project file)
    const sch = this.schematic;
    if (sch) {
      const s = await sch.edit(() => this.deps.core.request("kicadweb.schsetup.v1.Set", { kiid: page, changes }));
      if (!s.ok) return { ok: false, ops: [], error: `Applied to the board, but updating the schematic failed: ${s.error ?? "unknown error"}`, applied: true };
    }
    return r;
  }

  protected fill(page: BoardSetupPage): HTMLElement[] {
    const sch = !!this.schematic;
    if (page === "net-settings")
      return this.netClassesPage(
        BOARD_COLUMNS,
        `Sizes are in mm; leave blank on other classes to inherit from Default.${sch ? " Changes here also update the schematic's net classes." : ""}`,
      );
    return this.textVariablesPage(sch ? " Changes here also update the schematic's text variables." : "");
  }
}
