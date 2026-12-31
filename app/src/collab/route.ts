// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The route tool (KiCad's "Route Single Track", X, and "Route Differential Pair", 6: the router's
// diff pair placer lays both nets of a pair at the net class's width and gap) on top of the core's
// interactive router: KiCad's own push-and-shove router (PNS) runs in the core, this file only turns pointer and key events
// into router calls (core-harness/src/router.h). Clicks start and fix the route, the head follows
// the pointer (walkaround, shove or highlight collisions), V places a via, / flips the posture, W / Shift+W
// step the track width (a pair's size in diff pair mode) and ' / \ the via size as pcbnew's keys do, Q opens
// Custom Track/Via Size, +/- switch layers, Backspace removes the last segment, Escape abandons the route, a
// double click or End finishes it.
//
// A route is one commit in the core when it ends, so it reaches collaborators as one op group;
// while it is in progress their edits are held back (as during a drag) and the route's preview goes
// out on the presence channel so they see it being drawn.

import type { CoreClient } from "../client";
import type { EditResult, RequestOf, RouterConfig, RouterInfo, RouterPoint, RouterResult, RouterState, ViaStackHandover } from "../protocol";

/** Router requests that answer with a RouterResult. */
type RouterCall =
  | "sharedcopper.router.v1.Start"
  | "sharedcopper.router.v1.Move"
  | "sharedcopper.router.v1.Click"
  | "sharedcopper.router.v1.Finish"
  | "sharedcopper.router.v1.Cancel"
  | "sharedcopper.router.v1.UndoSegment"
  | "sharedcopper.router.v1.ContinueFromEnd"
  | "sharedcopper.router.v1.AttemptFinish"
  | "sharedcopper.router.v1.RouteSelected"
  | "sharedcopper.router.v1.RouteSelectedNext"
  | "sharedcopper.router.v1.RouteSelectedSkip"
  | "sharedcopper.router.v1.SpreadTracks"
  | "sharedcopper.router.v1.SwitchLayer"
  | "sharedcopper.router.v1.PlaceViaStack"
  | "sharedcopper.router.v1.PlaceVia"
  | "sharedcopper.router.v1.FlipPosture"
  | "sharedcopper.router.v1.Configure";
import { showChange } from "../keys/controls";
import { keys } from "../keys/keys";
import type { ToolHandler } from "../view";
import type { CollabSession } from "./session";

type Point = { x: number; y: number };

export const modsOf = (e: { shiftKey: boolean; ctrlKey: boolean; metaKey?: boolean; altKey: boolean }) =>
  (e.shiftKey ? 1 : 0) | (e.ctrlKey || e.metaKey ? 2 : 0) | (e.altKey ? 4 : 0);

/**
 * Pointer moves for the core, one request in flight at a time: the newest position wins, so a slow
 * router step never builds up a queue of stale moves.
 */
export class MoveQueue {
  private next: RouterPoint | null = null;
  private running: Promise<void> | null = null;
  /** The steps under way that moves wait for. */
  private steps = 0;

  constructor(private readonly send: (p: RouterPoint) => Promise<void>) {}

  push(p: RouterPoint) {
    this.next = p;
    this.start();
  }

  /**
   * A click, or another step at a place of its own: a move not sent yet is dropped, the one under way ends first, and later
   * ones wait until the step is done. (One in the middle of it would be where the tool thinks the click is.)
   */
  async step<T>(fn: () => Promise<T>): Promise<T> {
    this.clear();
    this.steps++;
    try {
      await this.flush();
      return await fn();
    } finally {
      this.steps--;
      this.start();
    }
  }

  /** Resolves once every move pushed so far has been sent and answered. */
  async flush() {
    while (this.running) await this.running;
  }

  /** Drop a move that has not been sent yet. */
  clear() {
    this.next = null;
  }

  private start() {
    if (this.next && !this.steps) this.running ??= this.pump();
  }

  private async pump() {
    try {
      while (this.next && !this.steps) {
        const p = this.next;
        this.next = null;
        await this.send(p);
      }
    } finally {
      this.running = null;
    }
  }
}

/** The router's preview as presence: what collaborators draw of a route in progress. */
export function routePresence(state: RouterState | undefined) {
  if (!state?.preview || !(state.routing || state.dragging)) return null;
  return { net: state.net, layerName: state.layerName, tracks: state.preview.tracks, vias: state.preview.vias };
}

export interface RouteCallbacks {
  onState?(state: RouterState | null, message?: string): void;
  onContextMenu?(world: Point, css: Point, e: PointerEvent): void;
  /** A Route Selected sequence is over (done, or Esc). */
  onRouteSelectedEnd?(): void;
  /** Spread Tracks is over: done, or Esc. */
  onSpreadEnd?(): void;
  /** The canvas grid's spacing, nm: what the keys change Spread Tracks' gap by. */
  grid?(): number;
  /** Custom Track/Via Size (Q): the page's dialog. */
  onCustomSizes?(): void;
  onMessage?(text: string): void;
  /** A staggered microvia stack at the track's end: the route is over, the drawing tool places the vias from here. */
  onStack?(at: ViaStackHandover): void;
  /** The current sizes changed (the page's width and via choices follow). */
  onSizesChanged?(info: RouterInfo): Promise<void>;
}

export class RouteTool implements ToolHandler {
  routing = false;
  state: RouterState | null = null;
  info: RouterInfo | null = null;
  /** Time spent in the core per router call (ms), for the status line and the tests. */
  readonly timings: { kind: string; ms: number }[] = [];

  private readonly moves: MoveQueue;
  private busy: Promise<unknown> = Promise.resolve();
  /** Router calls queued or running (a start may still be on its way when Escape comes). */
  private inFlight = 0;
  private readonly core: CoreClient;
  private readonly session: CollabSession;
  private readonly callbacks: RouteCallbacks;

  constructor(core: CoreClient, session: CollabSession, callbacks: RouteCallbacks = {}) {
    this.core = core;
    this.session = session;
    this.callbacks = callbacks;
    this.moves = new MoveQueue(async (p) => {
      if (!this.routing) return;
      this.update(await this.call("sharedcopper.router.v1.Move", p));
    });
  }

  /** The active layer: where the next route starts (unless its start item is elsewhere). */
  /** A route in progress: the view auto-pans, as ROUTER_TOOL turns it on while routing. */
  autoPan() {
    return this.routing;
  }

  get activeLayer() {
    return this.info?.activeLayer ?? 0;
  }

  async refreshInfo() {
    this.info = await this.core.request("sharedcopper.router.v1.Info", {});
    if (this.info.ok && this.info.state) this.update(this.info);
    return this.info;
  }

  // ---- ToolHandler: clicks route, drags pan the view

  press(): Promise<boolean> {
    return Promise.resolve(false);
  }

  dragMove() {}

  dragEnd() {}

  hover(world: Point, e: PointerEvent) {
    if (this.routing) this.moves.push({ x: world.x, y: world.y, mods: modsOf(e) });
  }

  click(world: Point, _css: Point, e: PointerEvent) {
    void this.clickAt({ x: world.x, y: world.y, mods: modsOf(e) });
  }

  doubleClick() {
    // (spreading: its first click is only the start)
    if (!this.state?.spread) void this.finish();
  }

  contextMenu(world: Point, css: Point, e: PointerEvent) {
    this.callbacks.onContextMenu?.(world, css, e);
  }

  // ---- Actions (also the test hooks)

  /** Start a route here, or fix the route in progress up to here (finishing it on its target). */
  clickAt(p: RouterPoint): Promise<RouterResult> {
    return this.serial(async () => {
      this.moves.clear();
      await this.moves.flush();
      if (!this.routing) {
        let result: RouterResult = { ok: false };
        await this.session.beginDrag(async () => {
          result = await this.call("sharedcopper.router.v1.Start", { ...p, layer: this.activeLayer });
          return { ok: result.ok, error: result.error };
        });
        this.routing = result.ok && !!result.state?.routing;
        this.update(result);
        // (the tracks to spread may be gone by now: then it is over)
        if (!result.ok && this.state?.spread) await this.refreshInfo();
        return result;
      }
      const r = await this.call("sharedcopper.router.v1.Click", p);
      return this.afterStep(r);
    });
  }

  /** Move the head to a point (what a pointer move does), waiting for the router. */
  moveTo(p: RouterPoint) {
    return this.serial(async () => {
      this.moves.push(p);
      await this.moves.flush();
      return this.state;
    });
  }

  finish() {
    return this.serial(async () => (this.routing ? this.afterStep(await this.call("sharedcopper.router.v1.Finish", {})) : null));
  }

  cancel() {
    return this.serial(async () => {
      if (!this.routing && !this.state?.spread) return null;
      this.moves.clear();
      await this.moves.flush();
      return this.afterStep(await this.call("sharedcopper.router.v1.Cancel", {}));
    });
  }

  undoSegment() {
    return this.step("sharedcopper.router.v1.UndoSegment", {});
  }

  /** Ctrl+E (pcbnew's Route From Other End): what is placed stays, the route goes on from the other end. */
  continueFromEnd() {
    return this.serial(async () => {
      if (!this.routing) return null;
      await this.moves.flush();
      return this.afterStep(await this.call("sharedcopper.router.v1.ContinueFromEnd", {}));
    });
  }

  /**
   * pcbnew's Route Selected (Shift+X), Route Selected From Other End (Shift+E) and Attempt Finish Selected
   * (Shift+F): the selection's unrouted anchors one after another. Finished routes become changes as they
   * come (Shift+F's in a row as one); a route the router can't finish is the user's, and when it ends
   * the next one starts. Esc ends the sequence, Cancel Current Item skips one.
   */
  routeSelected(kiids: string[], kind: "route" | "otherEnd" | "autoroute") {
    return this.serial(async () => {
      if (this.routing) return null;
      this.selecting = true;
      return this.runSelected(() => this.call("sharedcopper.router.v1.RouteSelected", { kiids, kind }));
    });
  }

  /** pcbnew's Cancel Current Item (Route Selected): this route ends as Esc would, the next one starts. */
  skipCurrent() {
    return this.serial(async () => {
      if (!this.routing || !this.state?.routeSelected) return null;
      this.moves.clear();
      await this.moves.flush();
      return this.afterStep(await this.call("sharedcopper.router.v1.RouteSelectedSkip", {}));
    });
  }

  /** pcbnew's Optimize Selected Track(s): the tracks' lines made simpler, where that breaks no rule. One change. */
  optimizeSelected(kiids: string[]) {
    return this.serial(async () => (this.routing ? null : this.session.edit(() => this.core.request("sharedcopper.router.v1.OptimizeSelected", { kiids }))));
  }

  /**
   * pcbnew's Spread Tracks: the next click is on the track these move away from, the pointer goes along it, and a second
   * click ends it, as one change.
   */
  spreadTracks(kiids: string[]) {
    return this.serial(async () => {
      if (this.routing) return null;
      const r = await this.call("sharedcopper.router.v1.SpreadTracks", { kiids });
      this.update(r);
      return r;
    });
  }

  /** ] and [ while spreading: the gap between the tracks, a step of the grid up or down. */
  stepSpread(increase: boolean) {
    const grid = this.callbacks.grid?.() ?? 100_000;
    const now = this.info?.spreadDistance ?? 0;
    const next = increase ? (Math.floor(now / grid) + 1) * grid : (Math.ceil(now / grid) - 1) * grid;
    return this.configure({ spreadDistance: Math.max(0, next) });
  }

  /** A Route Selected sequence is on (this page's). */
  private selecting = false;

  private endSelected() {
    if (!this.selecting) return;
    this.selecting = false;
    this.callbacks.onRouteSelectedEnd?.();
  }

  /** Steps a Route Selected sequence until a route is the user's, or it is over. */
  private async runSelected(first: () => Promise<RouterResult>): Promise<RouterResult> {
    let next = first;
    for (;;) {
      let r: RouterResult = { ok: false };
      await this.session.beginDrag(async () => {
        r = await next();
        return { ok: r.ok, error: r.error };
      });
      if (!r.ok) {
        this.update(r);
        this.endSelected();
        return r;
      }
      if (r.state?.routing) {
        this.routing = true;
        this.update(r);
        return r;
      }
      const ops = r.ops ?? [];
      await this.session.endDrag(async (): Promise<EditResult | Record<string, never>> => (ops.length ? { ok: true, ops } : {}));
      this.update(r);
      if (!r.state?.routeSelected) {
        this.endSelected();
        return r;
      }
      next = () => this.call("sharedcopper.router.v1.RouteSelectedNext", {});
    }
  }

  /** F (pcbnew's Attempt Finish): the route goes on to the nearest unrouted end and finishes there. */
  attemptFinish() {
    return this.serial(async () => {
      if (!this.routing) return null;
      await this.moves.flush();
      return this.afterStep(await this.call("sharedcopper.router.v1.AttemptFinish", {}));
    });
  }

  placeVia(type = 0) {
    return this.step("sharedcopper.router.v1.PlaceVia", { type });
  }

  /**
   * pcbnew's Place Microvia Stack at Track End (Ctrl+Shift+V), with the current preset or @a preset. Stacked: the next
   * click places the vias, and the route goes on at the other end. Staggered: the drawing tool takes over (onStack), and
   * resumeAt() goes on with the track.
   */
  placeViaStack(preset?: number) {
    return this.serial(async () => {
      if (!this.routing) return null;
      await this.moves.flush();
      const r = await this.afterStep(await this.call("sharedcopper.router.v1.PlaceViaStack", { preset }));
      if (r.ok && this.info && preset !== undefined) this.info.viaStacks.preset = preset;
      if (!r.ok && r.error) this.callbacks.onMessage?.(r.error);
      if (r.ok && r.stack) this.callbacks.onStack?.(r.stack);
      return r;
    });
  }

  /** A new track from here, on @a at's layer (the last via of a microvia stack). */
  resumeAt(at: { x: number; y: number; layer: number }) {
    if (this.info) this.info.activeLayer = at.layer;
    return this.clickAt({ x: at.x, y: at.y, mods: 0 });
  }

  flipPosture() {
    return this.step("sharedcopper.router.v1.FlipPosture", {});
  }

  /** layer: a board layer id, -2 next or -3 previous copper layer. */
  async switchLayer(layer: number) {
    const r = await this.step("sharedcopper.router.v1.SwitchLayer", { layer });
    if (this.info && r.state) this.info.activeLayer = r.state.layer;
    return r;
  }

  async configure(cfg: RouterConfig) {
    const r = await this.step("sharedcopper.router.v1.Configure", cfg);
    const info = await this.refreshInfo();
    if (info.ok) await this.callbacks.onSizesChanged?.(info);
    return r;
  }

  /**
   * pcbnew's Switch Track Width to Next / Previous (W / Shift+W; a pair's size in diff pair mode) and Increase /
   * Decrease Via Size (' / \): the next or previous size of the board's list (the net class's left out).
   */
  stepSize(what: "trackWidth" | "viaSize", increase: boolean) {
    return this.configure({ step: { what, increase } });
  }

  /** Custom Track/Via Size (Q). */
  customSizes() {
    this.callbacks.onCustomSizes?.();
  }

  /** Keys while this tool is active; true if handled. */
  key(e: KeyboardEvent): boolean {
    if (e.key === "Escape") {
      if (!this.routing && !this.inFlight && !this.state?.spread) return false;
      void this.cancel();
    } else if (this.state?.spread) {
      // (nothing else of the router's applies while tracks are spread)
      if (keys.is(e, "board.spreadMore")) void this.stepSpread(true);
      else if (keys.is(e, "board.spreadLess")) void this.stepSpread(false);
      else if (this.routing && keys.is(e, "board.finishRoute")) void this.finish();
      else return false;
    } else if (this.routing && keys.is(e, "board.undoSegment")) {
      void this.undoSegment();
    } else if (this.routing && keys.is(e, "board.finishRoute")) {
      void this.finish();
    } else if (this.routing && keys.is(e, "board.otherEnd")) {
      void this.continueFromEnd();
    } else if (this.routing && keys.is(e, "board.attemptFinish")) {
      void this.attemptFinish();
    } else if (keys.is(e, "board.blindVia")) {
      void this.placeVia(1);
    } else if (keys.is(e, "board.microvia")) {
      void this.placeVia(2);
    } else if (this.routing && keys.is(e, "board.viaStack")) {
      void this.placeViaStack();
    } else if (keys.is(e, "board.throughVia")) {
      void this.placeVia(0);
    } else if (keys.is(e, "board.posture")) {
      void this.flipPosture();
    } else if (keys.is(e, "board.widthNext") || keys.is(e, "board.widthPrevious")) {
      void this.stepSize("trackWidth", keys.is(e, "board.widthNext")).then(() => showChange("board.widthNext"));
    } else if (keys.is(e, "board.viaSizeNext") || keys.is(e, "board.viaSizePrevious")) {
      void this.stepSize("viaSize", keys.is(e, "board.viaSizeNext")).then(() => showChange("board.viaSizeNext"));
    } else if (keys.is(e, "board.customSizes")) {
      this.customSizes();
    } else if (!this.layerKey(e)) {
      return false;
    }
    e.preventDefault();
    return true;
  }

  /** The keys that change the active layer, which the Select tool has too; true if it was one of them. */
  layerKey(e: KeyboardEvent): boolean {
    const go = (layer: number) => void this.switchLayer(layer).then(() => showChange("board.layerNext"));
    if (keys.is(e, "board.layerNext")) go(-2);
    else if (keys.is(e, "board.layerPrevious")) go(-3);
    else if (keys.is(e, "board.layerFront")) go(0); // F.Cu
    else if (keys.is(e, "board.layerBack")) go(2); // B.Cu
    else return false;
    return true;
  }

  // ---- internals

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    this.inFlight++;
    const run = () => fn().finally(() => this.inFlight--);
    const p = this.busy.then(run, run);
    this.busy = p.catch(() => undefined);
    return p;
  }

  private step<T extends RouterCall>(type: T, payload: RequestOf<T>): Promise<RouterResult> {
    return this.serial(async () => {
      await this.moves.flush();
      const r = await this.call(type, payload);
      this.update(r);
      return r;
    });
  }

  private async call<T extends RouterCall>(type: T, payload: RequestOf<T>): Promise<RouterResult> {
    const t = performance.now();
    const r = (await this.core.request(type, payload)) as RouterResult;
    this.timings.push({ kind: type.split(".").pop()!, ms: performance.now() - t });
    if (this.timings.length > 2000) this.timings.splice(0, 1000);
    return r;
  }

  /** After a click, finish or cancel: if the route ended, its ops become one op group. */
  private async afterStep(r: RouterResult): Promise<RouterResult> {
    const ended = r.ok && (r.ops !== undefined || !r.state?.routing);
    if (ended && this.routing) {
      this.routing = false;
      const ops = r.ops ?? [];
      await this.session.endDrag(async (): Promise<EditResult | Record<string, never>> =>
        ops.length ? { ok: true, ops } : {},
      );
      this.session.presence({ route: null });
      this.update(r);
      // Route Selected: the next anchor
      if (r.state?.routeSelected) return this.runSelected(() => this.call("sharedcopper.router.v1.RouteSelectedNext", {}));
      this.endSelected();
      return r;
    }
    this.update(r);
    return r;
  }

  private update(r: RouterResult) {
    const spread = this.state?.spread;
    if (r.state) this.state = r.state;
    if (spread && !this.state?.spread) this.callbacks.onSpreadEnd?.();
    if (r.state && this.info) this.info.activeLayer = r.state.layer;
    this.callbacks.onState?.(this.state, r.ok ? r.state?.failure : r.error);
    if (this.routing) this.session.presence({ route: routePresence(r.state) });
  }
}
