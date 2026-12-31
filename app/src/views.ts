// SPDX-License-Identifier: AGPL-3.0-or-later
// What an editor's page shows: the board, the schematic, the board in 3D, or two of them side by side (the board and
// the one looked at last). The switch in the toolbar (index.html #view-switch), the stages under it, and which of them
// the keys go to.

/** One canvas. */
export type View = "board" | "sch" | "3d";
export type ViewMode = View | "split";
/** What is beside the board in Split. */
export type Beside = "sch" | "3d";

const STAGES: Record<View, string> = { board: "stage", sch: "sch-stage", "3d": "stage-3d" };

export class Views {
  /** The project has no board: its place says so, with what adds one (new-board.ts). */
  boardless = false;
  /** What is asked for: Split on a page too narrow for it shows one of the two. */
  private wanted: ViewMode = "board";
  beside: Beside = "sch";
  /** Which canvas keys go to in Split: the one last pressed in, or whose tool or check was last chosen. */
  private pressed: View = "board";
  private readonly offered = new Set<View>();
  private readonly listeners: ((byUser: boolean) => void)[] = [];
  private readonly stages = document.getElementById("stages")!;
  private readonly root = document.getElementById("view-switch")!;
  private readonly buttons = [...this.root.querySelectorAll<HTMLButtonElement>("[role=radio]")];
  private readonly narrow = matchMedia("(max-width: 900px)");

  constructor() {
    for (const b of this.buttons) {
      b.addEventListener("click", (e) => {
        this.set(b.dataset.mode as ViewMode);
        // (Pressed with the pointer, it gives the keys to the canvas: the arrows pan there)
        if (e.detail) b.blur();
      });
      b.addEventListener("keydown", (e) => {
        const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!step) return;
        const visible = this.buttons.filter((x) => x.offsetParent !== null);
        const next = visible[(visible.indexOf(b) + step + visible.length) % visible.length];
        e.preventDefault();
        this.set(next.dataset.mode as ViewMode);
        next.focus();
      });
    }
    for (const [view, id] of Object.entries(STAGES) as [View, string][]) document.getElementById(id)?.addEventListener("pointerdown", () => (this.pressed = view), true);
    // (the toolbar's tools are the board's: with one chosen there, R turns the part being placed, not a symbol)
    document.querySelector("#collab-tools .tool-group")?.addEventListener("click", () => (this.pressed = "board"), true);
    // (and a check's panel is its editor's: F4 goes to the next of the violations looked at last)
    document.addEventListener("click", (e) => {
      const at = e.target as Element | null;
      if (at?.closest("#drc, #drc-panel")) this.pressed = "board";
      else if (at?.closest(".sch-panel.sch-props")) this.pressed = "sch";
      else if (at?.closest(".sch-panel")) this.pressed = "board";
    }, true);
    this.narrow.addEventListener("change", () => this.apply(false));
  }

  /** The page has a canvas for @a view. */
  offer(view: View) {
    this.offered.add(view);
    if (view === "sch" && this.offered.has("board") === false) this.wanted = "sch";
    this.apply(false);
  }

  /** Offer the board's place in a project that has no board. */
  offerNewBoard() {
    this.boardless = true;
    this.offer("board");
  }

  has(view: View) {
    return this.offered.has(view);
  }

  /** What is shown. */
  get mode(): ViewMode {
    const has = (v: View) => this.offered.has(v);
    if (this.wanted === "split" && this.boardless) return "sch";
    if (this.wanted === "split") {
      const beside = this.partner;
      if (has("board") && beside) return this.narrow.matches ? beside : "split";
      return has("board") ? "board" : "sch";
    }
    return has(this.wanted) ? this.wanted : has("board") ? "board" : "sch";
  }

  /** What goes beside the board. */
  private get partner(): Beside | null {
    if (this.offered.has(this.beside)) return this.beside;
    return this.offered.has("sch") ? "sch" : this.offered.has("3d") ? "3d" : null;
  }

  shows(view: View) {
    const mode = this.mode;
    return mode === view || (mode === "split" && (view === "board" || view === this.partner));
  }

  /** The canvas keys go to. */
  get active(): View {
    const mode = this.mode;
    if (mode !== "split") return mode;
    return this.shows(this.pressed) ? this.pressed : this.partner!;
  }

  /** Show @a mode. @a byUser: they chose it, so it is remembered. */
  set(mode: ViewMode, byUser = true, beside?: Beside) {
    if (beside) this.beside = beside;
    else if (mode === "sch" || mode === "3d") this.beside = mode;
    this.wanted = mode;
    if (mode !== "split") this.pressed = mode;
    else this.pressed = this.partner ?? "board";
    this.apply(byUser);
  }

  /** The keys go to @a view, which is shown if it wasn't. */
  use(view: View) {
    if (!this.shows(view)) this.set(view, false);
    this.pressed = view;
  }

  /** Called when what is shown changed (or was chosen again), and once a canvas is there. */
  onChange(fn: (byUser: boolean) => void) {
    this.listeners.push(fn);
  }

  private apply(byUser: boolean) {
    const mode = this.mode;
    this.root.hidden = this.offered.size < 2;
    for (const b of this.buttons) {
      const m = b.dataset.mode as ViewMode;
      b.hidden = m === "split" ? !this.offered.has("board") || this.boardless : !this.offered.has(m);
      b.setAttribute("aria-checked", String(m === mode));
      b.tabIndex = m === mode ? 0 : -1;
    }
    this.stages.dataset.mode = mode;
    for (const [view, id] of Object.entries(STAGES) as [View, string][]) {
      const stage = document.getElementById(id);
      if (!stage) continue;
      stage.hidden = !this.offered.has(view);
      // (Under the one shown, at its size: switching never resizes a canvas)
      stage.classList.toggle("stage-under", !this.shows(view));
    }
    document.body.classList.toggle("showing-sch", this.shows("sch"));
    // (A part picked in 3D is a part of the board: its properties are beside both)
    document.body.classList.toggle("showing-board", (this.shows("board") && !this.boardless) || this.shows("3d"));
    document.body.classList.toggle("showing-3d", this.shows("3d"));
    document.body.classList.toggle("only-3d", mode === "3d");
    for (const fn of this.listeners) fn(byUser);
  }
}
