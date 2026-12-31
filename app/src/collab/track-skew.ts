// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Track Skew: how far the signal on one track of a differential pair is ahead of the other, all along the way (pcbnew's
// "Show relative skew of diff pair tracks"; core-harness/src/pcb_skew.h), or on two tracks that aren't a pair. Click a
// pair's track, or one track and then another. The tracks are then tinted by their skew, the value is at the pointer, and
// a card over the canvas has the scale. KiCad shows it while its tool runs. Here it stays until the card is closed and
// follows every edit, so a pair can be tuned by it. It is each person's own, and changes nothing on the board.

import type { CoreClient } from "../client";
import type { Point } from "../coords";
import { icon } from "../icons";
import { h } from "../pages/ui";
import type { PcbSkew, PcbSkewHit, PcbSkewTrack } from "../protocol";
import { panelFrame } from "../schematic/update-panel";
import type { BoardView, ToolHandler } from "../view";
import type { PointPicker, StepHint } from "./point-picker";
import { MoveQueue } from "./route";

type Pick = { net: string; x: number; y: number };

export interface TrackSkewHost {
  client: CoreClient;
  view: BoardView;
  stage: HTMLElement;
  picker: PointPicker;
  hint: StepHint;
  activeLayer(): number;
  /** Draw the overlay again. */
  redraw(): void;
  /** Another tool may have the pointer: back to selecting. */
  select(): void;
}

/** More and less way behind it than the other track, as much, and unknown. (KiCad's: blue, red, white, and gray; the card's scale in
 *  style.css has the same.) */
const MORE = [61, 139, 255], LESS = [255, 82, 71], EVEN = [255, 255, 255], UNKNOWN = "#8b919c";
const EDGE = "rgba(0, 0, 0, 0.6)";
/** The scale is at least this long, nm (or a time, fs / 1000): a skew nobody could see isn't shown in full color. */
const LEAST = 10_000;
/** Colors on each side of the scale. */
const STEPS = 24;
/** How near a track the pointer has its value, CSS pixels. */
const NEAR = 14;

const css = (from: number[], to: number[], t: number) => `rgb(${from.map((v, i) => Math.round(v + (to[i] - v) * t)).join(" ")})`;

/** What is after a net's last slash: its name as a person says it. */
const short = (net: string) => net.slice(net.lastIndexOf("/") + 1) || net;

export class TrackSkew {
  readonly card = h("section", { className: "skew-card sch-panel", id: "track-skew", hidden: true });
  /** What the core answered last (tests read it). */
  result: PcbSkew | null = null;
  /** The value at the pointer: of which track, and where on it. */
  at: { track: PcbSkewTrack; value: number | null; x: number; y: number } | null = null;
  private a: Pick | null = null;
  private b: Pick | null = null;
  private turned = false;
  private asked = 0;
  private late: ReturnType<typeof setTimeout> | undefined;
  private picking = false;
  private readonly body = h("div", { className: "skew-body" });
  private readonly turn = h("button", { type: "button", onclick: () => this.turnAround() }, icon("swap"), "Swap Ends");
  private readonly again = h("button", { type: "button", onclick: () => this.pick() }, "Pick Tracks…");

  constructor(private readonly d: TrackSkewHost) {
    this.card.append(panelFrame(this.card, "track-skew", "Track Skew", () => this.close(), "trackSkew"), this.body, h("div", { className: "skew-actions" }, this.turn, this.again));
    // (The canvas below gets none of it)
    for (const type of ["pointerdown", "pointerup", "click", "dblclick", "contextmenu", "wheel"]) this.card.addEventListener(type, (e) => e.stopPropagation());
    d.stage.append(this.card);
  }

  /** Two tracks are chosen: tinted, and with the card, except while others are being picked. */
  get shown() {
    return !!this.a;
  }

  /** Click a pair's track, or one track and then another. @a from: the track there is the first (the menu's). */
  async pick(from?: Point) {
    const { picker, hint, view, client } = this.d;
    this.d.select();
    let first: Pick | null = null;
    let lit = "";
    const light = async (nets: number[]) => {
      if (nets.join() === lit) return;
      lit = nets.join();
      await client.request("sharedcopper.viewer.v1.HighlightNet", { nets });
    };
    let firstNets: number[] = [];
    const hover = new MoveQueue(async (p) => light([...firstNets, ...((await this.under(p, first?.net))?.nets ?? [])]));
    const say = () =>
      hint.show(first ? `Click the track to compare with ${short(first.net)}` : "Click a track of a differential pair, or the first of two tracks", {
        Cancel: { key: "Esc", run: () => picker.cancel() },
      });
    /** False: nothing to pick there. */
    const take = async (at: Point) => {
      const hit = await this.under(at, first?.net);
      if (!hit) return false;
      const picked = { net: hit.net, x: at.x, y: at.y };
      if (!first && !hit.pair) {
        first = picked;
        firstNets = hit.nets;
        await light(firstNets);
        say();
        return true;
      }
      [this.a, this.b] = first ? [first, picked] : [picked, null];
      this.turned = false;
      this.result = this.at = null;
      picker.cancel();
      await this.refresh();
      return true;
    };
    const tool: ToolHandler = {
      press: async () => false,
      dragMove() {},
      dragEnd() {},
      hover: (world) => hover.push(world),
      click: (world) => void hover.step(async () => {
        if (!(await take(world)) && hint.shown) hint.show(first ? `No other track there. Click the track to compare with ${short(first.net)}` : "No track there. Click a track of a differential pair, or the first of two tracks", { Cancel: { key: "Esc", run: () => picker.cancel() } });
      }),
      contextMenu: () => picker.cancel(),
    };
    picker.hold(tool, () => {
      this.picking = false;
      this.card.hidden = !this.result;
      hint.hide();
      hover.clear();
      void hover.flush().then(() => (this.picking ? undefined : view.highlightNet(view.highlightedNet, view.highlightedChain ? {} : undefined)));
    });
    this.picking = true;
    // (It may lie over the tracks to pick)
    this.card.hidden = true;
    say();
    if (from) await take(from);
  }

  /** The board changed: so may have the skew. */
  boardChanged() {
    if (!this.shown) return;
    clearTimeout(this.late);
    this.late = setTimeout(() => void this.refresh(), 120);
  }

  close() {
    clearTimeout(this.late);
    this.asked++;
    this.card.hidden = true;
    this.a = this.b = this.result = this.at = null;
    this.d.redraw();
  }

  /** The pointer moved (null: it left): the value of the track it is at. */
  pointer(world: Point | null) {
    const at = world && this.shown ? this.valueAt(world) : null;
    if (!at && !this.at) return;
    this.at = at;
    this.d.redraw();
  }

  /** The tinted tracks, and the value at the pointer. */
  paint(ctx: CanvasRenderingContext2D) {
    const r = this.result;
    if (!this.shown || !r?.ok) return;
    const { view } = this.d;
    const k = view.cssPerNm();
    ctx.save();
    // (The rest a little darker, or lighter: red and blue are the colors of the copper layers too)
    ctx.globalAlpha = 0.45;
    ctx.fillStyle = getComputedStyle(this.d.stage).backgroundColor;
    ctx.fillRect(0, 0, this.d.stage.clientWidth, this.d.stage.clientHeight);
    ctx.globalAlpha = 1;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const edge of [true, false]) {
      for (const t of r.tracks) {
        for (const run of this.runs(t)) {
          ctx.beginPath();
          for (const [i, [x, y]] of run.points.entries()) {
            const p = view.worldToCss(x, y);
            if (p) i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y);
          }
          ctx.lineWidth = Math.max(run.width * k, 2) + (edge ? 2 : 0);
          ctx.strokeStyle = edge ? EDGE : run.color;
          ctx.stroke();
        }
      }
    }
    const { at } = this;
    const p = at && view.worldToCss(at.x, at.y);
    if (at && p) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5, 0, 2 * Math.PI);
      ctx.fillStyle = "#fff";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#111";
      ctx.stroke();
      const text = at.value === null ? "Skew unknown here" : `${short(at.track.net)} ${this.signed(at.value)}`;
      ctx.font = "600 12px system-ui, sans-serif";
      ctx.textBaseline = "middle";
      const w = ctx.measureText(text).width + 14;
      // (beside the pointer, on the side with room)
      const x = p.x + 14 + w > this.d.stage.clientWidth ? p.x - 14 - w : p.x + 14;
      const y = Math.max(p.y - 30, 6);
      ctx.beginPath();
      ctx.roundRect(x, y, w, 22, 6);
      ctx.fillStyle = "rgba(17, 20, 26, 0.92)";
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.fillText(text, x + 7, y + 11.5);
    }
    ctx.restore();
  }

  private async under(p: Point, after?: string): Promise<PcbSkewHit | null> {
    const k = this.d.view.cssPerNm();
    const r = await this.d.client.request("sharedcopper.pcbskew.v1.At", { x: p.x, y: p.y, reach: k ? 5 / k : 0, layer: this.d.activeLayer(), ...(after ? { after } : {}) });
    return r.hit ?? null;
  }

  private turnAround() {
    this.turned = !this.turned;
    void this.refresh();
  }

  private async refresh() {
    const { a, b, turned } = this;
    if (!a) return;
    const n = ++this.asked;
    const r = await this.d.client.request("sharedcopper.pcbskew.v1.Get", { a, ...(b ? { b } : {}), turned });
    if (n !== this.asked) return;
    this.result = r;
    this.at = null;
    this.card.hidden = this.picking;
    this.render();
    this.d.redraw();
  }

  private render() {
    const r = this.result!;
    this.turn.hidden = !r.ok;
    if (!r.ok) {
      this.body.replaceChildren(
        ...(this.b ? [h("p", { className: "skew-nets", text: `${short(this.a!.net)} and ${short(this.b.net)}` })] : []),
        h("p", { className: "skew-error", role: "status", text: r.error ?? "Couldn't calculate the skew of these tracks." }),
      );
      return;
    }
    const [one, two] = r.tracks;
    const most = this.scale();
    const end = (e: PcbSkewTrack["from"]) => e.ref || `pad ${e.pad}`;
    const longer = one.total >= two.total ? one : two;
    const by = Math.abs(one.total - two.total);
    this.body.replaceChildren(
      h("p", { className: "skew-nets", text: `${short(one.net)} and ${short(two.net)}` }),
      h("p", { className: "skew-way", text: `From ${end(one.from)} to ${end(one.to)}` }),
      h(
        "div",
        { className: "skew-scale" },
        h("div", { className: "skew-bar", "aria-hidden": "true" }),
        h("span", { text: this.signed(-most) }),
        h("span", { text: "Even" }),
        h("span", { text: this.signed(most) }),
        h("span", { className: "skew-side", text: r.delay ? "Ahead" : "Shorter so far" }),
        h("span", { className: "skew-side", text: r.delay ? "Behind" : "Longer so far" }),
      ),
      h("p", {
        className: "skew-end",
        role: "status",
        // (as the figures say it: less than a micrometer is even)
        text: by < 1000 ? `Even at ${end(one.to)}` : `At ${end(one.to)}, ${short(longer.net)} is ${this.figure(by)} ${r.delay ? "behind" : "longer"}`,
      }),
      ...(r.tracks.some((t) => t.segments.some((v, i) => i % 6 === 5 && v === null)) ? [h("p", { className: "skew-unknown" }, h("i"), "Not side by side: skew unknown")] : []),
    );
  }

  /** The value at the full color. */
  private scale() {
    return Math.max(this.result?.ok ? this.result.max : 0, LEAST);
  }

  private figure(value: number) {
    return `${(value / 1e6).toFixed(3)} ${this.result?.ok && this.result.delay ? "ps" : "mm"}`;
  }

  private signed(value: number) {
    const text = this.figure(Math.abs(value));
    return Number.parseFloat(text) ? `${value < 0 ? "−" : "+"}${text}` : text;
  }

  /** A track's pieces, those next to each other with one color as one line. */
  private runs(t: PcbSkewTrack) {
    const most = this.scale();
    const runs: { color: string; width: number; points: [number, number][] }[] = [];
    for (let i = 0; i < t.segments.length; i += 6) {
      const [x0, y0, x1, y1, width, value] = t.segments.slice(i, i + 6) as number[];
      const step = value === null ? null : Math.round(Math.min(Math.abs(value) / most, 1) * STEPS);
      const color = step === null ? UNKNOWN : css(EVEN, value < 0 ? LESS : MORE, step / STEPS);
      const last = runs[runs.length - 1];
      const end = last?.points[last.points.length - 1];
      if (last && last.color === color && last.width === width && end![0] === x0 && end![1] === y0) last.points.push([x1, y1]);
      else runs.push({ color, width, points: [[x0, y0], [x1, y1]] });
    }
    return runs;
  }

  /** The piece of a track nearest to a point, if it is near enough to be meant. */
  private valueAt(p: Point): TrackSkew["at"] {
    const r = this.result, k = this.d.view.cssPerNm();
    if (!r?.ok || !k) return null;
    let best: TrackSkew["at"] = null, nearest = NEAR / k;
    for (const track of r.tracks) {
      for (let i = 0; i < track.segments.length; i += 6) {
        const [x0, y0, x1, y1, width, value] = track.segments.slice(i, i + 6) as number[];
        const dx = x1 - x0, dy = y1 - y0;
        const t = Math.min(Math.max(((p.x - x0) * dx + (p.y - y0) * dy) / (dx * dx + dy * dy || 1), 0), 1);
        const x = x0 + t * dx, y = y0 + t * dy;
        const far = Math.max(Math.hypot(p.x - x, p.y - y) - width / 2, 0);
        // (on two tracks closer than their width, the one whose middle is nearer)
        if (far > nearest || (far === nearest && best && Math.hypot(p.x - best.x, p.y - best.y) <= Math.hypot(p.x - x, p.y - y))) continue;
        nearest = far;
        best = { track, value, x, y };
      }
    }
    return best;
  }
}
