// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The select tool. What a click, a drag, a long press or a box selects is KiCad's PCB_SELECTION_TOOL
// in the core (core-harness/src/selection.h), asked once per UI event the way pcbnew's selection tool
// handles each mouse event; this file turns pointer and keyboard input into those requests, shows the
// clarification menu when KiCad would, and carries out what the selection is for: drag-move with a
// live preview (R and F turn and flip what it carries, as in pcbnew's move), the router's drag for
// tracks and vias, and rotate, flip, delete, copy and paste on
// the items KiCad's edit tool would take from the selection (RequestSelection with its filters).
// Every change is a commit in the core, which is what makes it an op for the collaboration session.

import type { CoreClient } from "../client";
import type {
  BoardTableKind,
  ActionItems,
  ConstraintRow,
  DragAim,
  DesignBlockPlacement,
  DesignBlockRef,
  EnteredGroup,
  FilterCategory,
  GroupAction,
  HitItem,
  ItemInfo,
  PasteMode,
  RouterState,
  SelectionAction,
  SelectionChoice,
  SelectionCommand,
  SelectionResult,
} from "../protocol";
import { BOARD_TABLE_NAMES } from "./board-table-dialogs";
import { selectMore } from "../touch";
import type { Nudged } from "../arrows";
import type { BoardView, DragMode, ToolHandler } from "../view";
import { TextClipboard } from "../clipboard";
import type { CapturedOp } from "./protocol";
import type { ToolSession } from "./session";
import { PopupMenu, type MenuItem } from "./menu";
import { MoveQueue, routePresence } from "./route";
import type { PointEditor } from "./point-edit";

type Point = { x: number; y: number };
type Box = [number, number, number, number];

/** A drag-move in progress. The core has the items where KiCad's move would for the pointer: on the grid, at other items'
 *  points, as far as geometric constraints let them (DragAt says where). */
interface MoveDrag {
  /** The pointer. */
  at: Point;
  kiids: string[];
  /** Where the items began, for the presence preview. */
  box: Box;
  began: Promise<boolean>;
  hover: boolean;
  /** It may go on (nobody else keeps the items): the others see it from here. */
  granted?: boolean;
  /** How far the items are from where they began. */
  moved?: [dx: number, dy: number];
  /** They go exactly where they are taken, off the grid too: the arrow keys do (arrows.ts). */
  exact: boolean;
}

/** The modifier that keeps a move off the grid, for the core. */
const OFF_GRID = 2;

/** What of the items jumps to the pointer when they are picked up (nothing: they keep their distance), and whether
 *  footprints are put side by side first. */
export type PickUp = Pick<DragAim, "origin" | "pack">;

/** How a move that follow() began ended. */
export type MoveEnd = "dropped" | "cancelled" | "skipped";

/** pcbnew's long click (ADVANCED_CFG::m_DisambiguationMenuDelay, 500 ms by default). */
export const DISAMBIGUATION_DELAY_MS = 500;

/**
 * pcbnew's long click (its disambiguation timer: a press held DISAMBIGUATION_DELAY_MS without a drag),
 * judged by the pointer events' own times. The browser hands pointer moves to the page at its next
 * frame, which on a busy machine comes well after the timer, so the timer's long click waits for that
 * frame: a drag that began in time reaches the tool there first and stops it, as pcbnew's drag stops
 * its timer. A release or a drag start that came after the long click's time takes it at once (due()).
 * A drag goes on after it, as pcbnew's does, unless the clarification menu came up.
 */
export class LongClick {
  private armed: { time: number; fire: () => Promise<void> } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private frame = 0;

  /** Arm for the press @a e; @a fire is the long click. */
  start(e: PointerEvent, fire: () => Promise<void>) {
    this.stop();
    this.armed = { time: e.timeStamp, fire };
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.frame = requestAnimationFrame(() => void this.take()?.());
      },
      Math.max(0, DISAMBIGUATION_DELAY_MS - (performance.now() - e.timeStamp)),
    );
  }

  /**
   * @a e (the release, or the drag's start) came after the long click's time: the long click, to run now
   * in its place (and it is no longer armed); else null.
   */
  due(e: PointerEvent): (() => Promise<void>) | null {
    if (!this.armed || e.timeStamp - this.armed.time < DISAMBIGUATION_DELAY_MS) return null;
    return this.take();
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    if (this.frame) cancelAnimationFrame(this.frame);
    this.timer = null;
    this.frame = 0;
    this.armed = null;
  }

  private take() {
    const fire = this.armed?.fire ?? null;
    this.stop();
    return fire;
  }
}

/** Whether a drag goes on after its press's long click, if there was one: not once that asked which item is meant. */
export async function dragsOn(long?: Promise<{ pending?: unknown } | null>) {
  if (!long) return true;
  const r = await long;
  return !!r && !r.pending;
}

/** The platform KiCad would run on here: Alt disambiguates except on Windows, Ctrl is Cmd on macOS. */
export function platformName(): "windows" | "mac" | "linux" {
  const p = `${(navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? ""} ${navigator.platform} ${navigator.userAgent}`;
  if (/Mac|iPhone|iPad|iPod/i.test(p)) return "mac";
  if (/Win/i.test(p)) return "windows";
  return "linux";
}

const IS_MAC = platformName() === "mac";

/** Modifier bits for the core (1 Shift, 2 Ctrl, 4 Alt); KiCad's Ctrl is the Cmd key on macOS. */
export function modsOf(e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }) {
  return (e.shiftKey ? 1 : 0) | ((IS_MAC ? e.metaKey : e.ctrlKey) ? 2 : 0) | (e.altKey ? 4 : 0);
}

/** ... of a drag's start, for the core: what a finger's does isn't up to the Left drag setting (drag_mods.h, ../touch.ts). */
export function dragModsOf(e: PointerEvent, held = false) {
  return e.pointerType !== "touch" ? modsOf(e) : held ? boxModsOf(e) | 0x200 : modsOf(e) | 0x100;
}

/** ... of a click that selects: with Select More on, a tap's are Ctrl's, and a box's Shift's. */
export const clickModsOf = (e: PointerEvent) => modsOf(e) | (e.pointerType === "touch" && selectMore.on ? 2 : 0);
export const boxModsOf = (e: PointerEvent) => modsOf(e) | (e.pointerType === "touch" && selectMore.on ? 1 : 0);

/** The modifiers held once @a e is over: some browsers report a modifier's own press or release without it. */
export function modsAfterKey(e: KeyboardEvent) {
  const own = e.key === "Shift" ? 1 : e.key === (IS_MAC ? "Meta" : "Control") ? 2 : e.key === "Alt" ? 4 : 0;
  return e.type === "keyup" ? modsOf(e) & ~own : modsOf(e) | own;
}

export interface ToolCallbacks {
  onSelection?(kiids: string[], info: ItemInfo | null, items: ItemInfo[]): void;
  /** KiCad's description of what a click took (one item), for the status line. */
  onDescribe?(text: string): void;
  onMessage?(text: string): void;
  /** The selection box changed (redraw the overlay). */
  onBox?(): void;
  /** A move or router drag of items began or ended (`holding`). */
  onHold?(): void;
  /** The selection filter took everything under a click: flash those boxes, as pcbnew does. */
  onRejected?(categories: FilterCategory[]): void;
  /** A group was entered or left. */
  onGroup?(group: EnteredGroup | null): void;
  /** A double click asks for the selection's properties. */
  onProperties?(): void;
  /** A geometric constraint's badge is selected, or no longer (constraints.ts). */
  onConstraint?(row: ConstraintRow | null): void;
  /** A double click on a badge, or E with one selected: its value. */
  onConstraintValue?(row: ConstraintRow): void;
  /** Delete with a badge selected. */
  onConstraintDelete?(): Promise<unknown>;
  /** The pointer moved over the board with nothing held. */
  onHover?(world: Point): void;
  /** Right click (without dragging) on the board canvas. */
  onContextMenu?(world: Point, css: Point, e: PointerEvent): void;
}

/** What the lasso does, for its hint. */
export const LASSO_HINT = "Lasso Select: Drag clockwise to select what is inside, or counterclockwise to select everything it touches";

/** The lasso's @a outline (x, y, ...) goes on to @a to, if that is at least 2 pixels away. */
export function extendOutline(view: Pick<BoardView, "worldToCss">, outline: number[], to: Point) {
  const last = view.worldToCss(outline.at(-2)!, outline.at(-1)!);
  const next = view.worldToCss(to.x, to.y);
  if (last && next && Math.hypot(next.x - last.x, next.y - last.y) < 2) return false;
  outline.push(to.x, to.y);
  return true;
}

/** The selection box as pcbnew's SELECTION_AREA draws it. */
export interface SelectionBox {
  from: Point;
  to: Point;
  /** A lasso's outline so far (x, y, ...), instead of the box. */
  outline?: number[];
  mode: "inside" | "touching";
  additive: boolean;
  subtractive: boolean;
}

/** @a box over the canvas, in pcbnew's colors; @a light: on a light canvas. */
export function paintSelectionBox(ctx: CanvasRenderingContext2D, view: Pick<BoardView, "worldToCss">, box: SelectionBox, light: boolean) {
  const p = view.worldToCss(box.from.x, box.from.y), q = view.worldToCss(box.to.x, box.to.y);
  if (!p || !q) return;
  ctx.save();
  ctx.fillStyle = box.additive ? "rgba(77, 179, 77, 0.3)" : box.subtractive ? "rgba(179, 77, 77, 0.3)" : "rgba(77, 77, 179, 0.3)";
  ctx.strokeStyle = box.mode === "inside" ? (light ? "rgb(176, 126, 0)" : "rgb(255, 255, 102)") : "rgb(102, 102, 255)";
  ctx.lineWidth = 1;
  if (box.outline) {
    ctx.beginPath();
    for (let i = 0; i < box.outline.length; i += 2) {
      const c = view.worldToCss(box.outline[i], box.outline[i + 1]);
      if (c) ctx.lineTo(c.x, c.y);
    }
    ctx.lineTo(q.x, q.y);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
    ctx.restore();
    return;
  }
  const x = Math.round(Math.min(p.x, q.x)) + 0.5, y = Math.round(Math.min(p.y, q.y)) + 0.5;
  const w = Math.round(Math.abs(q.x - p.x)), h = Math.round(Math.abs(q.y - p.y));
  ctx.strokeRect(x, y, w, h);
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

/** A drag of tracks, vias or a footprint with KiCad's router. */
interface RouterDrag {
  began: Promise<boolean>;
  moves: MoveQueue;
  hover: boolean;
}

/** The pcbnew message for an edit held back by locked items. */
const TRACK_CLASSES = new Set(["PCB_TRACK", "PCB_ARC", "PCB_VIA"]);
/** The items KiCad shows handles on, besides dimensions. */
const WITH_HANDLES = new Set(["PCB_SHAPE", "PCB_TEXTBOX", "PAD", "ZONE", "PCB_GENERATOR", "PCB_REFERENCE_IMAGE", "BARCODE", "PCB_GRIDITEM"]);

/** The edits with a key to press again once a clarification menu has said what they are for; the others are menu commands. */
const KEY_ACTIONS = new Set<string>(["move", "drag", "rotate", "flip", "delete", "duplicate", "copy", "lock", "swap"]);

const LOCKED = "Selection contains locked items: unlock them to change them";

export class SelectMoveTool implements ToolHandler {
  /** The core's selection (KIIDs, in selection order). */
  selection: string[] = [];
  /** Latest ItemInfo for every selected item. */
  selectedItems: ItemInfo[] = [];
  /** The geometric constraint whose badge is selected; then no item is. */
  constraint: ConstraintRow | null = null;
  /** The group entered: clicks take its members one by one until it is left (Esc, or a click outside it). */
  group: EnteredGroup | null = null;
  /** Something selected is in a group. */
  grouped = false;
  /** pcbnew's point editor on selected graphic shapes and zones (set by the page). */
  pointEditor: PointEditor | null = null;
  /** The selection box being dragged (world nm), for the overlay. */
  box: SelectionBox | null = null;
  /** A drag from an empty place draws an outline around what to select, not a box. */
  lasso = false;
  /** The modifiers it began with (modsOf): what it does until it ends. */
  boxMods = 0;
  /**
   * The last box selection's area [x, y, w, h] (world nm), until the next press, Esc or a selection made
   * another way: what "Restore Area to Version…" restores (history, B1b).
   */
  lastArea: Box | null = null;
  /** Last pointer position (world), where Ctrl+V pastes and keyboard actions find a hover item. */
  pointer: Point = { x: 0, y: 0 };
  /** The clarification menu (tests read its labels). */
  readonly menu: PopupMenu;
  /** The router's state after the last move of a track drag (its preview), null outside one. */
  routerDragState: RouterState | null = null;

  private pressAt: { world: Point; css: Point; long?: Promise<SelectionResult | null>; second: boolean } | null = null;
  private readonly longPress = new LongClick();
  /** Modifiers held now (the long click reads them when it fires, as pcbnew's wxGetMouseState). */
  private heldMods = 0;
  /** A press on a shape's or zone's handle: the point editor drags it. */
  private pointDrag = false;
  private held: { drag: MoveDrag | null; rdrag: RouterDrag | null } = { drag: null, rdrag: null };
  /**
   * A move or drag started from the keyboard (pcbnew's M and D): the items follow the pointer with
   * no button held, a click drops them, Esc puts them back.
   */
  private kbd: "move" | "drag" | null = null;
  /** The click that dropped a keyboard move is not a selection click. */
  private swallowClick = false;
  /** When that click was: a second one right after it isn't a double click on the board. */
  private droppedAt = -Infinity;
  /** follow() waits for the end of its move. */
  private ended: ((how: MoveEnd) => void) | null = null;
  private areaMoves: MoveQueue | null = null;
  /** The page's panels have the latest selection (setSelection() publishes asynchronously). */
  private published: Promise<void> = Promise.resolve();
  /** The click (or command) the core is still answering, with a busy one after an edit. */
  private stepping: Promise<unknown> = Promise.resolve();
  private readonly clipboard = new TextClipboard((text) => this.callbacks.onMessage?.(text));
  private readonly core: CoreClient;
  private readonly view: BoardView;
  private readonly session: ToolSession;
  private readonly callbacks: ToolCallbacks;

  constructor(core: CoreClient, view: BoardView, session: ToolSession, host: HTMLElement, callbacks: ToolCallbacks = {}) {
    this.core = core;
    this.view = view;
    this.session = session;
    this.callbacks = callbacks;
    this.menu = new PopupMenu(host);
    const track = (e: KeyboardEvent) => {
      const mods = modsAfterKey(e);
      if (mods === this.heldMods) return;
      this.heldMods = mods;
      // (Shift and Ctrl change what a move snaps to, wherever the pointer rests)
      if (this.drag) this.dragTo(this.drag);
    };
    window.addEventListener("keydown", track, true);
    window.addEventListener("keyup", track, true);
    core.on("sharedcopper.edit.v1.DragAt", ({ dx, dy, bbox }) => {
      if (!this.drag) return;
      if (bbox) this.drag.box = bbox;
      this.drag.moved = [dx, dy];
      this.showDrag(this.drag);
    });
  }

  // ---- Pointer input (view.ts ToolHandler)

  press(world: Point, css: Point, e: PointerEvent): Promise<boolean> {
    this.heldMods = modsOf(e);
    this.lastArea = null;
    this.longPress.stop();
    if (this.kbd) {
      // pcbnew: the click that ends an interactive move drops the items there
      this.swallowClick = true;
      this.droppedAt = e.timeStamp;
      void this.dropKeyboardDrag(world);
      return Promise.resolve(false);
    }
    // The second press of a double click is not a click of its own (wx reports a double click)
    this.pressAt = { world, css, second: e.detail >= 2 };
    // pcbnew's point editor takes a press on the handle under the pointer
    // (For a finger dragStart() asks: nothing hovers before it)
    if (this.pointEditor?.hovered && !this.pressAt.second && e.pointerType !== "touch") {
      this.pointDrag = true;
      void this.pointEditor.down(world, modsOf(e));
      return Promise.resolve(true);
    }
    if (!this.pressAt.second) {
      const at = this.pressAt;
      this.longPress.start(e, () => this.longClick(at));
    }
    return Promise.resolve(false);
  }

  hover(world: Point, e: PointerEvent) {
    this.pointer = world;
    this.heldMods = modsOf(e);
    if (this.kbd) {
      this.dragMove(world);
      return;
    }
    this.callbacks.onHover?.(world);
    this.pointEditor?.hover(world, this.heldMods);
  }

  click(world: Point, css: Point, e: PointerEvent) {
    // Released after the long click's time: it is the long click, not a click
    const long = this.longPress.due(e);
    if (long) {
      const done = long();
      this.pressAt = null;
      return done;
    }
    this.longPress.stop();
    const at = this.pressAt;
    this.pressAt = null;
    if (this.swallowClick) {
      this.swallowClick = false;
      return;
    }
    if (this.pointDrag) {
      // Pressed and released on a handle without moving: nothing moved
      this.pointDrag = false;
      void this.pointEditor?.up(world, modsOf(e));
      return;
    }
    if (!at || at.long || at.second) return;
    const mods = clickModsOf(e);
    return this.step({ kind: "click", x: world.x, y: world.y, mods }, css, () =>
      this.core.request("sharedcopper.select.v1.Click", { x: world.x, y: world.y, mods }),
    );
  }

  pressEnded() {
    this.longPress.stop();
    this.pressAt = null;
    this.swallowClick = false;
  }

  doubleClick(world: Point, e: MouseEvent) {
    this.longPress.stop();
    if (this.kbd || e.timeStamp - this.droppedAt < DISAMBIGUATION_DELAY_MS) return;
    const mods = modsOf(e);
    const css = this.cssOf(world);
    void this.step({ kind: "double", x: world.x, y: world.y, mods }, css, () =>
      this.core.request("sharedcopper.select.v1.DoubleClick", { x: world.x, y: world.y, mods }),
    ).then(async (r) => {
      // The properties panel shows the item once the selection is published
      await this.published;
      if (r?.constraint) this.callbacks.onConstraintValue?.(r.constraint);
      else if (r?.properties) this.callbacks.onProperties?.();
    });
  }

  contextMenu(world: Point, css: Point, e: PointerEvent) {
    this.longPress.stop();
    this.pointer = world;
    this.callbacks.onContextMenu?.(world, css, e);
  }

  /** Wait for the current selection's ItemInfo to finish publishing to panels. */
  async settledSelection() {
    await this.stepping;
    await this.published;
  }

  /** Open KiCad's selection clarification menu at a point (e.g. "Select Other…" from context menu). */
  async openClarificationAt(world: Point, css: Point) {
    await this.step({ kind: "disambiguate", x: world.x, y: world.y, mods: 0 }, css, () =>
      this.core.request("sharedcopper.select.v1.Disambiguate", { x: world.x, y: world.y, mods: 0 }),
    );
  }

  /** The left drag passed the threshold: KiCad's selection tool decides what it does. */
  async dragStart(_world: Point, e: PointerEvent, held = false): Promise<DragMode> {
    // The drag began after the long click's time: the long click comes first
    void this.longPress.due(e)?.();
    this.longPress.stop();
    const at = this.pressAt;
    this.pressAt = null;
    if (this.pointDrag) return "item";
    if (!at || !(await dragsOn(at.long))) return "none";
    const start = at.world;
    const mods = dragModsOf(e, held);
    const finger = e.pointerType === "touch" && !held;
    if (finger && this.pointEditor?.state.active) {
      await this.pointEditor.probe(start);
      if (this.pointEditor.hovered) {
        this.pointDrag = true;
        void this.pointEditor.down(start, modsOf(e));
        return "item";
      }
    }
    const r = await this.step({ kind: "drag", x: start.x, y: start.y, mods }, at.css, () =>
      this.core.request("sharedcopper.select.v1.DragStart", { x: start.x, y: start.y, mods }),
    );
    // Several candidates under a drag-any start: the clarification menu is up, the gesture ends here
    if (!r || !r.action || r.pending) return "none";
    if (r.action === "area" && finger) return "pan";
    if (r.action === "area") {
      const outline = this.lasso ? [start.x, start.y] : undefined;
      this.box = { from: start, to: start, outline, mode: "inside", additive: false, subtractive: false };
      this.boxMods = boxModsOf(e);
      this.callbacks.onBox?.();
      this.areaMoves = new MoveQueue(async (p) => {
        const a = outline
          ? await this.core.request("sharedcopper.select.v1.Lasso", { points: outline, end: false })
          : await this.core.request("sharedcopper.select.v1.AreaMove", { x: p.x, y: p.y });
        if (this.box) Object.assign(this.box, { mode: a.mode, additive: a.additive, subtractive: a.subtractive });
        this.setSelection(a);
        this.callbacks.onBox?.();
      });
      return "box";
    }
    if (r.lockedFiltered) this.callbacks.onMessage?.(LOCKED);
    if (r.action === "move") {
      const kiids = r.items ?? [];
      if (!kiids.length) return "none";
      this.startMove(start, kiids, !!r.hover);
      return "item";
    }
    this.startRouterDrag(start, r.action === "dragFree", !!r.hover);
    return "item";
  }

  touchDrag() {
    if (this.kbd) return "aim";
    return this.selection.length ? "start" : "pan";
  }

  async dragCancel() {
    if (!this.pointDrag) return this.cancelKeyboardDrag();
    this.pointDrag = false;
    await this.pointEditor?.cancel();
  }

  dragMove(world: Point) {
    if (this.pointDrag) {
      this.pointEditor?.drag(world, this.heldMods);
      return;
    }
    if (this.rdrag) {
      this.rdrag.moves.push({ x: world.x, y: world.y });
      return;
    }
    if (!this.drag) return;
    this.drag.at = world;
    this.dragTo(this.drag);
  }

  private dragTo({ at, exact }: MoveDrag) {
    this.core.notify("sharedcopper.edit.v1.DragTo", { x: at.x, y: at.y, mods: exact ? OFF_GRID : this.heldMods });
  }

  /** Where a move's items are, to the other clients: not before it is granted, as nobody would take back what they saw. */
  private showDrag(d: MoveDrag) {
    if (!d.granted || !d.moved || this.drag !== d) return;
    this.session.presence({ drag: { kiids: d.kiids, bbox: d.box, dx: d.moved[0], dy: d.moved[1] } });
  }

  async dragEnd(world: Point) {
    if (this.pointDrag) {
      this.pointDrag = false;
      await this.pointEditor?.up(world, this.heldMods);
      return;
    }
    if (this.rdrag) {
      const rd = this.rdrag;
      // Ctrl at the drop commits a drag that breaks the rules: read now, the key may be up by the time it lands
      const mods = this.heldMods;
      this.rdrag = null;
      rd.moves.clear();
      await rd.moves.flush();
      this.routerDragState = null;
      if (await rd.began) {
        await this.session.endDrag(async () => {
          const r = await this.core.request("sharedcopper.router.v1.DragEnd", { x: world.x, y: world.y, mods });
          if (r.error) this.callbacks.onMessage?.(r.error);
          return { ok: r.ok, error: r.error, ops: r.ops ?? [] };
        });
        this.session.presence({ route: null, drag: null });
      }
      await this.endAction(rd.hover);
      return;
    }
    const d = this.drag;
    if (!d) return;
    d.at = world;
    // (the keys may be up by the time it lands)
    const to = { x: world.x, y: world.y, mods: d.exact ? OFF_GRID : this.heldMods };
    this.drag = null;
    this.session.presence({ drag: null });
    if (await d.began) {
      await this.session.endDrag(() => {
        this.core.notify("sharedcopper.edit.v1.DragTo", to);
        return this.core.request("sharedcopper.edit.v1.DragEnd", {});
      });
    }
    await this.endAction(d.hover);
  }

  /** Another tool's box, drawn as the selection's. */
  showBox(box: SelectionBox | null) {
    this.box = box;
    this.callbacks.onBox?.();
  }

  boxMove(_from: Point, to: Point) {
    if (!this.box || !this.areaMoves) return;
    this.box.to = to;
    this.callbacks.onBox?.();
    if (this.box.outline && !extendOutline(this.view, this.box.outline, to)) return;
    this.areaMoves.push({ x: to.x, y: to.y });
  }

  async boxEnd(_from: Point, to: Point) {
    const moves = this.areaMoves;
    this.areaMoves = null;
    if (moves) {
      moves.clear();
      await moves.flush();
    }
    const from = this.box?.from ?? _from;
    const outline = this.box?.outline;
    this.box = null;
    this.callbacks.onBox?.();
    if (outline) {
      this.setSelection(await this.core.request("sharedcopper.select.v1.Lasso", { points: [...outline, to.x, to.y], end: true }));
      return;
    }
    this.setSelection(await this.core.request("sharedcopper.select.v1.AreaEnd", { x: to.x, y: to.y }));
    this.lastArea = [Math.min(from.x, to.x), Math.min(from.y, to.y), Math.abs(to.x - from.x), Math.abs(to.y - from.y)];
  }

  // ---- Keyboard and panel actions

  /** Esc: a keyboard move or drag goes back, else the selection, else the net highlight (pcbnew's default). */
  async cancel() {
    this.menu.cancel();
    if (this.kbd) return this.cancelKeyboardDrag();
    // Esc during a handle drag: the handle goes back (pcbnew reverts the drag)
    if (this.pointDrag) {
      this.pointDrag = false;
      await this.pointEditor?.cancel();
      return;
    }
    this.lastArea = null;
    const r = await this.core.request("sharedcopper.select.v1.Cancel", {});
    if (r.cleared === "highlight" && this.view.highlightedNet) await this.view.highlightNet(0);
    this.setSelection(r);
  }

  /** Replace the selection (a paste, a placed footprint, test hooks). */
  async select(kiids: string[]) {
    this.lastArea = null;
    this.setSelection(await this.core.request("sharedcopper.select.v1.Set", { kiids }));
  }

  /** A selection the core made (Find's hit, the net inspector's Select All Items on Net). */
  adopt(r: SelectionResult) {
    this.lastArea = null;
    this.setSelection(r);
  }

  /**
   * Tab (Altium's): the selection grows along its copper, first on its own layers, then across vias and
   * layers, up to pads. False when nothing more is connected.
   */
  async expandConnection(): Promise<boolean> {
    this.lastArea = null;
    const r = await this.core.request("sharedcopper.select.v1.ExpandConnection", {});
    this.setSelection(r);
    return r.grew;
  }

  /** ` (pcbnew's Highlight Net): the net of the item under the pointer; again, its net chain if it has one; then nothing. */
  async highlightNetAtPointer() {
    const { items } = await this.core.request("sharedcopper.select.v1.Candidates", { x: this.pointer.x, y: this.pointer.y });
    const net = items.find((i: HitItem) => i.net > 0)?.net ?? 0;
    const again = net > 0 && net === this.view.highlightedNet;
    if (again && !this.view.highlightedChain) {
      await this.view.highlightNet(net, {});
      if (this.view.highlightedChain) return;
    }
    await this.view.highlightNet(again ? 0 : net);
  }

  private get drag() {
    return this.held.drag;
  }

  private set drag(d: MoveDrag | null) {
    this.held.drag = d;
    this.callbacks.onHold?.();
  }

  private get rdrag() {
    return this.held.rdrag;
  }

  private set rdrag(d: RouterDrag | null) {
    this.held.rdrag = d;
    this.callbacks.onHold?.();
  }

  /** After what follows the pointer is dropped: place another one (placeBlock()). */
  private again: ((at: Point) => Promise<unknown>) | null = null;

  /** The design block that follows the pointer, as the status names it. */
  private placed: string | null = null;

  /** Items follow the pointer. */
  get holding() {
    return !!(this.drag || this.rdrag);
  }

  /** A keyboard move or drag in progress (M, D, a paste that follows the pointer). */
  get keyboardDragging() {
    return this.kbd;
  }

  /** A move, a router drag, a selection box or an edit point being dragged: the view auto-pans. */
  autoPan() {
    return !!(
      (this.drag && !this.drag.exact) ||
      this.rdrag ||
      this.kbd ||
      this.box ||
      this.pointEditor?.dragging
    );
  }

  /**
   * M: pcbnew's interactive Move. What EDIT_TOOL's move takes (the selection, or the item under the
   * pointer) follows the pointer from here; a click drops it, R / F turn and flip it on the way, Esc
   * puts it back. One change, as a mouse drag.
   */
  async moveFromKeyboard() {
    if (this.drag || this.rdrag || this.kbd) return null;
    const a = await this.forAction("move");
    if (!a?.items?.length) return null;
    this.kbd = "move";
    this.startMove(this.pointer, a.items, !!a.hover);
    return a;
  }

  /** The selection, for the arrow keys to move (arrows.ts). */
  readonly nudged: Nudged = {
    take: async (at) => {
      if (this.drag || this.rdrag || this.kbd) return false;
      const a = await this.forAction("move");
      if (!a?.items?.length || this.drag || this.rdrag || this.kbd) return false;
      this.startMove(at, a.items, !!a.hover, {}, true);
      return this.drag!.began;
    },
    to: (at) => {
      if (this.drag) this.dragTo(Object.assign(this.drag, { at }));
    },
    drop: async () => this.drag && this.dragEnd(this.drag.at),
    cancel: () => this.dragCancel(),
  };

  /**
   * D: pcbnew's Drag (EDIT_TOOL::Drag): tracks and vias with the router's drag 45°, a footprint with
   * its tracks following (the router's component drag); anything else moves as with M.
   */
  async dragFromKeyboard() {
    if (this.drag || this.rdrag || this.kbd) return null;
    const a = await this.forAction("drag");
    if (!a?.items?.length) return null;
    const infos = await Promise.all(a.items.map((kiid) => this.core.request("sharedcopper.edit.v1.ItemInfo", { kiid }).then((x) => x.info)));
    const classes = infos.map((i) => i?.class);
    const routable = classes.every((c) => c === "PCB_TRACK" || c === "PCB_ARC" || c === "PCB_VIA");
    const footprint = classes.length === 1 && classes[0] === "FOOTPRINT";
    if (!routable && !footprint) {
      this.kbd = "move";
      this.startMove(this.pointer, a.items, !!a.hover);
      return a;
    }
    this.kbd = "drag";
    this.startRouterDrag(this.pointer, false, !!a.hover, a.items);
    return a;
  }

  /**
   * The items follow the pointer as with M, until a click drops them, Esc puts them back, or skip() does. @a how: what
   * they are picked up by.
   */
  async follow(kiids: string[], hover: boolean, how: PickUp = {}): Promise<MoveEnd> {
    if (this.drag || this.rdrag || this.kbd) return "cancelled";
    this.kbd = "move";
    const end = new Promise<MoveEnd>((resolve) => (this.ended = resolve));
    this.startMove(this.pointer, kiids, hover, how);
    return end;
  }

  /** The items that follow the pointer go back; how it ended is for the one who had them follow it. */
  async skip() {
    if (this.kbd && this.ended) await this.cancelKeyboardDrag("skipped");
  }

  private end(how: MoveEnd) {
    const { ended } = this;
    this.ended = null;
    ended?.(how);
  }

  private async dropKeyboardDrag(world: Point) {
    this.kbd = null;
    const { again } = this;
    this.again = null;
    await this.dragEnd(world);
    this.end("dropped");
    if (again) await again(this.pointer);
    else this.placingOver((block) => `Placed ${block}`);
  }

  /** Nothing of a design block follows the pointer any more: the status says so instead of what to do with it. */
  private placingOver(say: (block: string) => string) {
    if (this.placed) this.callbacks.onMessage?.(say(this.placed));
    this.placed = null;
  }

  private async cancelKeyboardDrag(how: MoveEnd = "cancelled") {
    this.kbd = null;
    this.again = null;
    this.placingOver(() => "");
    const d = this.drag;
    if (d) {
      this.drag = null;
      this.session.presence({ drag: null });
      if (await d.began) {
        await this.session.endDrag(async () => {
          await this.core.request("sharedcopper.edit.v1.DragCancel", {});
          return {};
        });
      }
      await this.endAction(d.hover);
    }
    const rd = this.rdrag;
    if (rd) {
      this.rdrag = null;
      rd.moves.clear();
      await rd.moves.flush();
      this.routerDragState = null;
      if (await rd.began) {
        await this.session.endDrag(async () => {
          await this.core.request("sharedcopper.router.v1.DragCancel", {});
          return {};
        });
        this.session.presence({ route: null, drag: null });
      }
      await this.endAction(rd.hover);
    }
    this.end(how);
  }

  /** What the core's EDIT_TOOL action takes (the selection, or the item under the pointer). */
  async forAction(action: SelectionAction): Promise<(SelectionResult & ActionItems) | null> {
    const at = this.pointer;
    const r = await this.step({ kind: "action", action, x: at.x, y: at.y, mods: 0 }, this.cssOf(at), () =>
      this.core.request("sharedcopper.select.v1.ForAction", { action, x: at.x, y: at.y }),
    );
    if (!r || r.pending) return null;
    if (r.lockedFiltered) this.callbacks.onMessage?.(LOCKED);
    return r;
  }

  /** After an edit: a hover selection goes (the edit tools' selectionClear). */
  async endAction(hover: boolean) {
    if (hover) this.setSelection(await this.core.request("sharedcopper.select.v1.EndAction", {}));
    else await this.refresh();
  }

  /**
   * One of the core's selection commands, on the selection or the item under the pointer. What the Unroute commands
   * delete is an edit, and the core selects what comes next.
   */
  async command(command: SelectionCommand) {
    if (this.holding || this.kbd) return null;
    const at = this.pointer;
    return this.step({ kind: "command", action: command, x: at.x, y: at.y, mods: 0 }, this.cssOf(at), () =>
      this.commanded(command, () => this.core.request("sharedcopper.select.v1.Command", { command, x: at.x, y: at.y })),
    );
  }

  private commanded<R extends SelectionResult & { ops?: CapturedOp[] }>(command: SelectionCommand, request: () => Promise<R>): Promise<R> {
    if (command !== "unrouteSelected" && command !== "unrouteSegment") return request();
    return this.session.edit(async () => {
      const r = await request();
      return { ...r, ops: r.ops ?? [] };
    });
  }

  /** Shift+Delete: pcbnew's Delete Full Track, the selected tracks' whole connections; anything else as Delete. */
  async deleteFullTrack() {
    const a = await this.forAction("delete");
    if (!a || a.promoted) return this.removeTaken(a);
    const infos = await Promise.all((a.items ?? []).map((kiid) => this.core.request("sharedcopper.edit.v1.ItemInfo", { kiid })));
    if (!infos.some(({ info }) => info && TRACK_CLASSES.has(info.class))) return this.removeTaken(a);
    const grown = await this.command("selectConnection");
    if (!grown || grown.pending) return null;
    const all = await this.forAction("delete");
    return this.removeTaken(all && { ...all, hover: a.hover });
  }

  /** The board is seen from the back. */
  get flippedView() {
    return this.view.mirrored;
  }

  /** R / Shift+R: rotate @a degrees counterclockwise, as seen (EDIT_TOOL::Rotate() turns it round in a flipped view). */
  async rotateSelection(degrees: number) {
    degrees = this.view.asSeen(degrees);
    if (this.drag) return this.transformDrag(this.drag, "rotate", degrees);
    if (this.rdrag) return null; // pcbnew: no rotation while the router drags
    const a = await this.forAction("rotate");
    if (!a?.items?.length) return null;
    const kiids = a.items;
    const r = await this.session.edit(() => this.core.request("sharedcopper.edit.v1.Rotate", { kiids, degrees }));
    if (!r.ok) this.callbacks.onMessage?.(`Can't rotate: ${r.error}`);
    await this.endAction(!!a.hover);
    return r;
  }

  /** F: flip to the other side. */
  async flipSelection() {
    if (this.drag) return this.transformDrag(this.drag, "flip");
    if (this.rdrag) return null;
    const a = await this.forAction("flip");
    if (!a?.items?.length) return null;
    const kiids = a.items;
    const r = await this.session.edit(() => this.core.request("sharedcopper.edit.v1.Flip", { kiids }));
    if (!r.ok) this.callbacks.onMessage?.(`Can't flip: ${r.error}`);
    await this.endAction(!!a.hover);
    return r;
  }

  /** Ctrl+C: KiCad's clipboard format (pastes into pcbnew too). */
  async copySelection(action: SelectionAction = "copy") {
    const copied = (async () => {
      const a = await this.forAction(action);
      if (!a?.items?.length) return null;
      const r = await this.textOf(a.items);
      if (a.hover) await this.endAction(true);
      return r;
    })();
    if (action === "copy") await this.toClipboard(copied);
    const r = await copied;
    if (r?.ok && action === "copy") this.sayCopied(r.count);
    return r;
  }

  /** @a from: the point a paste puts at the pointer (else the middle of the items). */
  async copyItems(kiids: string[], from?: Point) {
    const copied = this.textOf(kiids, from);
    await this.toClipboard(copied);
    return copied;
  }

  private textOf(kiids: string[], from?: Point) {
    return this.core.request("sharedcopper.edit.v1.Copy", { kiids, from: from && [from.x, from.y] });
  }

  /** (Started before the text is there: a browser only allows it as the key is pressed) */
  private async toClipboard(copied: Promise<{ ok: boolean; text?: string } | null>) {
    await this.clipboard.write(copied.then((r) => (r?.ok && r.text) || null)).catch(() => undefined);
  }

  sayCopied(count: number) {
    this.callbacks.onMessage?.(`Copied ${count} item${count === 1 ? "" : "s"}`);
  }

  /** Ctrl+X: the copy, then Delete. */
  async cutSelection() {
    const r = await this.copySelection();
    return r?.ok ? this.deleteSelection() : null;
  }

  /** Ctrl+D: duplicate at the pointer. @a mode "increment": in the footprint editor, pads take the next numbers. */
  async duplicateSelection(mode: PasteMode = "duplicate") {
    const r = await this.copySelection("duplicate");
    return r?.ok ? this.paste(this.pointer, r.text, mode) : null;
  }

  /**
   * Ctrl+V: paste @a text (the browser's paste event's; else what is on the clipboard) at the pointer,
   * as pcbnew does: the copy then follows the pointer until a click drops it (R / F turn and flip
   * it on the way), Esc takes it away again. The paste and its move are one change, sent at the drop.
   */
  async paste(at: Point = this.pointer, text?: string, mode: PasteMode = ""): Promise<{ ok: boolean; error?: string } | null> {
    if (this.drag || this.rdrag || this.kbd) return null;
    const t = await this.clipboard.read(text);
    if (!/^\s*\((kicad_pcb|footprint)/.test(t)) {
      this.callbacks.onMessage?.("Nothing to paste here. Copy items from a board or footprint first.");
      return null;
    }
    // (while the clipboard was read)
    if (this.drag || this.rdrag || this.kbd) return null;
    return this.placing(at, "paste", (p) => this.core.request("sharedcopper.edit.v1.PasteDrag", { text: t, x: p.x, y: p.y, mode }));
  }

  /** Place a design block's layout as a paste is placed; @a keep: another one after each, until Esc. */
  async placeBlock(block: DesignBlockPlacement, keep: boolean, at: Point = this.pointer) {
    if (this.drag || this.rdrag || this.kbd) return null;
    // (set first: a click can drop it before the core has it)
    const again = keep ? (to: Point) => this.placeBlock(block, keep, to) : null;
    this.again = again;
    const r = await this.placing(at, `place ${block.name}`, (p) => this.core.request("sharedcopper.edit.v1.BlockDrag", { ...block, x: p.x, y: p.y }));
    if (!r.ok && this.again === again) this.again = null;
    if (!r.ok || !this.drag) return r;
    this.placed = `${block.lib}:${block.name}`;
    this.callbacks.onMessage?.(`Placing ${this.placed}: click to place [ ({board.rotateCcw} rotate, {board.flip} flip, Esc ${keep ? "when done" : "cancel"})]`);
    return r;
  }

  /** pcbnew's Append Board: everything on another board (@a board.text: its file) follows the pointer. */
  async placeBoard(board: { text: string; name: string; group: boolean }, at: Point = this.pointer) {
    if (this.drag || this.rdrag || this.kbd) return null;
    const r = await this.placing(at, `append ${board.name}`, (p) => this.core.request("sharedcopper.edit.v1.AppendDrag", { ...board, x: p.x, y: p.y }));
    if (!r.ok || !this.drag) return r;
    this.placed = board.name;
    this.callbacks.onMessage?.(`Appending ${board.name}: click to place[ ({board.rotateCcw} rotate, {board.flip} flip, Esc cancel)]`);
    return r;
  }

  /** A table KiCad makes of the board (board-table-dialogs.ts), placed as a paste is. @a shown: the layer it is on. */
  async placeBoardTable(kind: BoardTableKind, layer: number, shown: (layer: number) => Promise<void>, at: Point = this.pointer) {
    if (this.drag || this.rdrag || this.kbd) return;
    const name = BOARD_TABLE_NAMES[kind];
    const r = await this.placing(at, `add the ${name}`, async (p) => {
      const r = await this.core.request("sharedcopper.edit.v1.PlaceBoardTable", { kind, layer, units: "mm", x: p.x, y: p.y });
      if (r.layer !== undefined) await shown(r.layer);
      return r;
    });
    if (!r.ok || !this.drag) return;
    this.placed = `the ${name}`;
    this.callbacks.onMessage?.(`Placing ${this.placed}: click to place[ ({board.rotateCcw} rotate, Esc cancel)]`);
  }

  /** What @a begin places at @a at follows the pointer from there. @a what: "paste", for "Can't paste". */
  private async placing(at: Point, what: string, begin: (p: Point) => Promise<{ ok: boolean; error?: string; kiids?: string[]; notice?: string }>) {
    // Set up now so pointer moves while the paste lands are kept
    const d: MoveDrag = { at, kiids: [], box: [0, 0, 0, 0], began: Promise.resolve(false), hover: false, exact: false };
    this.drag = d;
    this.kbd = "move";
    let result: { ok: boolean; error?: string } = { ok: false };
    d.began = (async () => {
      let kiids: string[] = [];
      const r = await this.session.beginDrag(async () => {
        const r = await begin(at);
        kiids = r.kiids ?? [];
        if (r.notice) this.callbacks.onMessage?.(r.notice);
        return r;
      });
      result = r;
      if (!r.ok) {
        this.callbacks.onMessage?.(`Can't ${what}: ${r.error}`);
        if (this.drag === d) this.drag = null;
        this.kbd = null;
        return false;
      }
      d.kiids = kiids;
      d.box = await this.boxOf(d.kiids);
      await this.select(d.kiids);
      d.granted = true;
      this.dragTo(d);
      return true;
    })();
    await d.began;
    return result;
  }

  /** Delete: the zone corner under the pointer, else what EDIT_TOOL::Remove takes. */
  async deleteAtPointer() {
    const zone = this.selectedItems.length === 1 && this.selectedItems[0].class === "ZONE";
    if (zone && this.pointEditor?.hovered && (await this.pointEditor.probe(this.pointer))?.remove) {
      return this.pointEditor.corner("remove", this.pointer);
    }
    return this.deleteSelection();
  }

  async deleteSelection() {
    // (EDIT_TOOL::Remove: a selected relation goes first)
    if (this.constraint) {
      await this.callbacks.onConstraintDelete?.();
      await this.refresh();
      return null;
    }
    return this.removeTaken(await this.forAction("delete"));
  }

  /** EDIT_TOOL::Remove, once it has what it takes. */
  private async removeTaken(a: (SelectionResult & ActionItems) | null) {
    if (!a) return null;
    if (a.promoted) {
      // pcbnew: pads become their footprints and nothing is deleted; a second Delete deletes them
      this.callbacks.onMessage?.("Pads selected their footprints: Delete again to delete the footprints");
      return null;
    }
    if (!a.items?.length) return null;
    const kiids = a.items;
    const r = await this.session.edit(() => this.core.request("sharedcopper.edit.v1.Delete", { kiids }));
    if (!r.ok) this.callbacks.onMessage?.(`Can't delete: ${r.error}`);
    await this.endAction(!!a.hover);
    return r;
  }

  async setProps(kiid: string, values: Record<string, string | number | boolean>) {
    const r = await this.session.edit(() => this.core.request("sharedcopper.edit.v1.SetProps", { kiid, values }));
    await this.refresh();
    return r;
  }

  /** L: pcbnew's Toggle Lock on the selection, or the item under the pointer (any locked: unlock; else lock). */
  async toggleLock() {
    const a = await this.forAction("lock");
    if (!a?.items?.length) return null;
    const kiids = a.items;
    const r = await this.session.edit(() => this.core.request("sharedcopper.edit.v1.Lock", { kiids, mode: "toggle" }));
    if (!r.ok) this.callbacks.onMessage?.(`Can't toggle the lock: ${r.error}`);
    else if (r.count) this.callbacks.onMessage?.(`${r.locked ? "Locked" : "Unlocked"} ${r.count} item${r.count === 1 ? "" : "s"}`);
    await this.endAction(!!a.hover);
    return r;
  }

  /** pcbnew's Group Items, Ungroup Items, Add to Group and Remove from Group, on the selection. */
  async editGroup(action: GroupAction) {
    if (this.holding) return null;
    const kiids = [...this.selection];
    const r = await this.session.edit(() => this.core.request("sharedcopper.edit.v1.Group", { action, kiids }));
    if (!r.ok) {
      this.callbacks.onMessage?.(r.error ?? "Could not change the group.");
      return r;
    }
    if (r.notice) this.callbacks.onMessage?.(r.notice);
    await this.select(r.kiids ?? []);
    return r;
  }

  /** The items @a kiids were saved as @a block: their group is linked to it. */
  async linkBlock(kiids: string[], block: DesignBlockRef) {
    const r = await this.session.edit(() => this.core.request("sharedcopper.edit.v1.Group", { action: "block", kiids, name: `${block.lib}:${block.name}` }));
    if (!r.ok) this.callbacks.onMessage?.(r.error ?? "The group could not be linked to the design block.");
    else await this.select(r.kiids ?? kiids);
  }

  /** Give the selected groups the layouts of the design blocks they are linked to. */
  async applyBlockLayout() {
    if (this.holding) return null;
    const kiids = [...this.selection];
    const r = await this.session.edit(() => this.core.request("sharedcopper.edit.v1.ApplyBlockLayout", { kiids }));
    if (!r.ok) this.callbacks.onMessage?.(r.error ?? "The design block's layout could not be applied.");
    else {
      if (r.notice) this.callbacks.onMessage?.(r.notice);
      await this.select(r.kiids ?? kiids);
    }
    return r;
  }

  /** Enter the selected group, as a double click on it does. */
  async enterGroup() {
    this.setSelection(await this.core.request("sharedcopper.select.v1.EnterGroup", {}));
  }

  /** Leave the group entered; it is selected then. */
  async leaveGroup() {
    this.setSelection(await this.core.request("sharedcopper.select.v1.LeaveGroup", {}));
  }

  /** Rotate specific KIIDs directly by a given angle (degrees), e.g. from the inspector. */
  async rotateItems(kiids: string[], degrees: number) {
    if (!kiids.length || Math.abs(degrees) < 1e-6) return null;
    const r = await this.session.edit(() => this.core.request("sharedcopper.edit.v1.Rotate", { kiids, degrees }));
    if (!r.ok) this.callbacks.onMessage?.(`Can't rotate: ${r.error}`);
    await this.refresh();
    return r;
  }

  /** Flip specific KIIDs directly, e.g. from the inspector. */
  async flipItems(kiids: string[]) {
    if (!kiids.length) return null;
    const r = await this.session.edit(() => this.core.request("sharedcopper.edit.v1.Flip", { kiids }));
    if (!r.ok) this.callbacks.onMessage?.(`Can't flip: ${r.error}`);
    await this.refresh();
    return r;
  }

  /** Re-read the selection after a change (an item may have moved, changed or gone). */
  async refresh() {
    this.setSelection(await this.core.request("sharedcopper.select.v1.Get", {}));
  }

  // ---- Internals

  /** One selection step; a clarification menu replays it with the user's choice. */
  private async step<R extends SelectionResult>(
    replay: Omit<SelectionChoice, "choice" | "more">,
    css: Point | null,
    request: () => Promise<R>,
  ): Promise<R | null> {
    const answer = request();
    this.stepping = answer.catch(() => undefined);
    const r = await answer;
    if (!r.ok) {
      this.callbacks.onMessage?.(r.error ?? "selection failed");
      return null;
    }
    if (r.rejected?.length) this.callbacks.onRejected?.(r.rejected);
    if (r.pending) {
      this.showMenu(r.pending, replay, css ?? { x: 0, y: 0 }, false);
      return r;
    }
    this.setSelection(r);
    if (r.description) this.callbacks.onDescribe?.(r.description);
    return r;
  }

  /** pcbnew's clarification menu: the candidates (1–9), Select All (A), Show More Choices (M). */
  private showMenu(
    pending: NonNullable<SelectionResult["pending"]>,
    replay: Omit<SelectionChoice, "choice" | "more">,
    at: Point,
    more: boolean,
  ) {
    const items: MenuItem[] = pending.candidates.map((c, i) => ({
      id: c.kiid,
      label: c.text,
      key: i < 9 ? String(i + 1) : undefined,
    }));
    items.push("separator", { id: "all", label: "Select All", key: "A" });
    if (pending.more && !more) items.push({ id: "more", label: "Show More Choices…", key: "M" });
    const all = pending.candidates.map((c) => c.kiid);
    const brighten = (kiids: string[]) => void this.core.request("sharedcopper.select.v1.Brighten", { kiids });
    this.menu.open({
      at,
      label: "Clarify selection",
      items,
      onHover: (id) => brighten(id === "all" ? all : id && id !== "more" ? [id] : []),
      onCancel: () => brighten([]),
      onChoose: (id) => {
        brighten([]);
        const choice: SelectionChoice = { ...replay, choice: id === "more" ? "" : id, more: more || id === "more" };
        const choose = () => this.core.request("sharedcopper.select.v1.Choose", choice);
        void (replay.kind === "command" ? this.commanded(replay.action as SelectionCommand, choose) : choose()).then((r) => {
          if (r.pending) {
            this.showMenu(r.pending, replay, at, true);
            return;
          }
          this.setSelection(r);
          if (r.description) this.callbacks.onDescribe?.(r.description);
          if (replay.kind === "double" && r.properties) void this.published.then(() => this.callbacks.onProperties?.());
          if (replay.kind === "action")
            this.callbacks.onMessage?.(KEY_ACTIONS.has(replay.action ?? "") ? `Selected: press the key again to ${replay.action} it` : "Selected: choose the command again");
        });
      },
    });
  }

  private async longClick(at: NonNullable<typeof this.pressAt>) {
    if (this.pressAt !== at) return;
    // pcbnew: once the timer has fired, the release is not a click
    const mods = this.heldMods;
    at.long = this.step({ kind: "disambiguate", x: at.world.x, y: at.world.y, mods }, at.css, () =>
      this.core.request("sharedcopper.select.v1.Disambiguate", { x: at.world.x, y: at.world.y, mods }),
    );
    await at.long;
  }

  private startMove(start: Point, kiids: string[], hover: boolean, how: PickUp = {}, exact = false) {
    // Set up synchronously so later moves don't start a second drag; the core drag begins once the
    // box for the presence preview is read.
    const d: MoveDrag = { at: start, kiids, box: [0, 0, 0, 0], began: Promise.resolve(false), hover, exact };
    this.drag = d;
    d.began = (async () => {
      d.box = await this.boxOf(kiids);
      const r = await this.session.beginDrag(async () => {
        const begun = await this.core.request("sharedcopper.edit.v1.DragBegin", { kiids, aim: { x: start.x, y: start.y, ...how } });
        if (begun.bbox) d.box = begun.bbox;
        return begun;
      }, () => this.core.request("sharedcopper.edit.v1.DragCancel", {}));
      if (r.ok) {
        d.granted = true;
        this.showDrag(d);
        this.dragTo(d);
        return true;
      }
      this.callbacks.onMessage?.(`Can't move: ${r.error}`);
      // (nothing follows the pointer, and nothing waits for a click to drop it)
      if (this.drag === d) {
        this.drag = null;
        this.kbd = null;
        this.end("cancelled");
      }
      return false;
    })();
  }

  /**
   * R / F while dragging, as pcbnew's move: the dragged items turn or flip about the point they are held by within the
   * drag, which commits them with the move as one change; the core recomputes their ratsnest.
   */
  private async transformDrag(d: MoveDrag, kind: "rotate" | "flip", degrees = 0) {
    if (!(await d.began) || this.drag !== d) return null;
    const r =
      kind === "rotate"
        ? await this.core.request("sharedcopper.edit.v1.DragRotate", { degrees })
        : await this.core.request("sharedcopper.edit.v1.DragFlip", {});
    if (!r.ok) this.callbacks.onMessage?.(`Can't ${kind}: ${r.error}`);
    else if (r.bbox) d.box = r.bbox;
    return r;
  }

  /**
   * Drag tracks and vias with KiCad's router: their neighbours follow (drag 45° or free angle). @a
   * kiids: the items to drag (a footprint: the router's component drag); else what is under @a start.
   */
  private startRouterDrag(start: Point, freeAngle: boolean, hover: boolean, kiids?: string[]) {
    let began: Promise<boolean> = Promise.resolve(false);
    // A footprint the router drags shows to collaborators as a move does (its box at the offset)
    let box: Promise<Box> | null = null;
    const moves = new MoveQueue(async (p) => {
      if (!(await began)) return;
      const r = await this.core.request("sharedcopper.router.v1.DragMove", p);
      this.routerDragState = r.state ?? null;
      const fp = r.state?.footprint;
      if (fp) box ??= this.boxOf([fp.kiid]);
      const drag = fp && box ? { kiids: [fp.kiid], bbox: await box, dx: fp.dx, dy: fp.dy } : null;
      this.session.presence({ route: routePresence(r.state), drag });
    });
    began = this.session
      .beginDrag(async () => {
        const r = await this.core.request("sharedcopper.router.v1.DragBegin", { x: start.x, y: start.y, freeAngle, kiids });
        if (!r.ok) this.callbacks.onMessage?.(`Can't drag: ${r.error}`);
        return { ok: r.ok, error: r.error };
      })
      .then((r) => r.ok);
    this.rdrag = { began, moves, hover };
  }

  /** What is selected, once its boxes are known. */
  async targets(): Promise<ItemInfo[]> {
    await this.settledSelection();
    return this.selectedItems;
  }

  /** Mirror the core's selection: presence (boxes for collaborators) and the page's panels. */
  private setSelection(r: SelectionResult) {
    this.selection = r.selection;
    this.constraint = r.constraint ?? null;
    this.callbacks.onConstraint?.(this.constraint);
    this.group = r.group ?? null;
    this.grouped = !!r.grouped;
    this.callbacks.onGroup?.(this.group);
    this.published = this.publish(r.selection);
  }

  private async publish(kiids: string[]) {
    const infos = await Promise.all(kiids.map((kiid) => this.core.request("sharedcopper.edit.v1.ItemInfo", { kiid }).then((x) => x.info)));
    if (kiids !== this.selection) return; // a newer selection is on its way
    const alive = infos.filter((i): i is ItemInfo => !!i);
    this.selectedItems = alive;
    this.session.presence({ selection: this.selection, boxes: alive.map((i) => i.bbox) });
    this.callbacks.onSelection?.(this.selection, alive.length === 1 ? alive[0] : null, alive);
    // The selected items' handles (the core shows a pad's in the footprint editor only). Not awaited: the page's
    // listeners (the schematic's cross-probe) take the selection as it is published
    void this.pointEditor?.selectionChanged(alive.some((i) => WITH_HANDLES.has(i.class) || i.class.startsWith("PCB_DIM_")));
  }

  private cssOf(world: Point): Point {
    return this.view.worldToCss(world.x, world.y) ?? { x: 0, y: 0 };
  }

  /** The box around @a kiids. */
  async boxOf(kiids: string[]): Promise<Box> {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const kiid of kiids) {
      const { info } = await this.core.request("sharedcopper.edit.v1.ItemInfo", { kiid });
      if (!info) continue;
      const [x, y, w, h] = info.bbox;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + w);
      y1 = Math.max(y1, y + h);
    }
    return Number.isFinite(x0) ? [x0, y0, x1 - x0, y1 - y0] : [0, 0, 0, 0];
  }
}
