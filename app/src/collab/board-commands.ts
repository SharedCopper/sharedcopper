// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's commands on what is selected: the Select, Routing, Shape Modification and Create from Selection menus, Mirror,
// Swap, and a track's layer, for the board and the footprint editor. The core says which ones fit the selection
// (edit.v1.CommandState, by KiCad's own conditions) and what each takes from it (select.v1.ForAction); the work is KiCad's
// (core-harness/src/board_commands.h). The commands that need values ask first, and remember them for the session
// (board-command-dialogs.ts). Each is one commit: one op group, one undo step. The ones that move or ask for points are
// in move-commands.ts.

import type { BoardCommandName, BoardCommandRequest, BoardCommandResult, BoardGenerator, GeneratorType, ItemInfo, SelectionAction, SelectionCommand, ZonesFromItemsRequest } from "../protocol";
import { TextClipboard } from "../clipboard";
import type { CapturedOp } from "./protocol";
import type { MenuEntry, MenuItem } from "./menu";
import type { BoardCommandDialogs } from "./board-command-dialogs";
import type { RepeatLayoutCommands } from "./repeat-layout";
import { plural } from "./history-report";
import { MatchProperties } from "./match-properties";
import { isMoveCommand, MoveCommands, type MoveCommandDeps } from "./move-commands";

type Point = { x: number; y: number };
type Layer = { id: number; name: string };

/** What a request says besides the items, which the command takes from the selection. */
export type CommandValues = Exclude<BoardCommandRequest, { command: "setCorner" }> extends infer R ? (R extends unknown ? Omit<R, "items"> : never) : never;

export interface BoardCommandDeps extends MoveCommandDeps {
  dialogs: BoardCommandDialogs;
  /** The copper layers, front to back. */
  copperLayers(): Layer[];
  /** Where new graphics go. */
  activeLayer(): number;
  /** The router's Route Selected, or from the other end (not in the footprint editor). */
  routeSelected?(otherEnd: boolean): void;
  /** pcbnew's Optimize Selected Track(s) and Spread Tracks. */
  optimizeTracks?(): Promise<void>;
  spreadTracks?(): void;
  /** Track Skew, from the track at the pointer. */
  trackSkew?(): void;
  /** The corners table of the selected polygon or zone. */
  editCorners(): void;
  /** Repeat Layout and the linked layouts (not in the footprint editor). */
  repeat?: RepeatLayoutCommands;
  /** Trim Shape, and Extend Line or Arc: drawing tools, which stay on. */
  startTool(name: "trim" | "extend"): void;
  /** Light all the nets of the selection's net chain (not in the footprint editor). */
  highlightNetChain?(): Promise<void>;
  /** Find by Properties, for the selection (not in the footprint editor). */
  findSimilar?(): Promise<void>;
}

/** Menu entries of the board's commands are "cmd:<name>". */
const PREFIX = "cmd:";
const LAYER = "trackLayer:";

/** What each command takes from the selection (select.v1.ForAction). */
const ACTIONS: Record<Exclude<BoardCommandName, "setCorner">, SelectionAction> = {
  rebuild: "generators",
  swap: "swap",
  increment: "increment",
  filletTracks: "tracks",
  trackLayer: "tracks",
  filletLines: "lines",
  chamferLines: "lines",
  dogboneCorners: "lines",
  extendLines: "lines",
  healShapes: "heal",
  simplifyPolygons: "simplify",
  mergePolygons: "polygons",
  subtractPolygons: "polygons",
  intersectPolygons: "polygons",
  convertToPoly: "convert",
  convertToLines: "toLines",
  convertToTracks: "toLines",
  convertToArc: "toArc",
  outsetItems: "outset",
};

const KINDS: [GeneratorType, string][] = [
  ["tuning_pattern", "tuning pattern"],
  ["via_stitch", "via stitching area"],
  ["via_stack", "microvia stack"],
];

/** "Rebuilt 3 tuning patterns and 1 via stitching area" */
function rebuiltText(items: BoardGenerator[]) {
  const kinds = KINDS.map(([type, noun]) => [items.filter((i) => i.type === type).length, noun] as const).filter(([n]) => n).map(([n, noun]) => plural(n, noun));
  return `Rebuilt ${kinds.length > 2 ? `${kinds.slice(0, -1).join(", ")}, and ${kinds.at(-1)}` : kinds.join(" and ")}`;
}

/** The selection tool's own commands, and what they are called when they find nothing. */
const SELECTS: Partial<Record<SelectionCommand, string>> = {
  selectConnection: "Point at a track, via, or pad to select its connection.",
  selectNet: "Select an item that has a net.",
  selectNetChain: "Select an item whose net is in a net chain.",
  selectUnconnected: "Nothing selected has an unrouted connection.",
  selectSameSheet: "Select one footprint that comes from a schematic.",
};

/** The layer all of @a items are on, if it is one of @a layers. */
export function selectedLayer(items: ItemInfo[], layers: Layer[]) {
  const on = new Set(items.map((i) => i.layer));
  return on.size === 1 ? (layers.find((l) => on.has(l.name))?.id ?? null) : null;
}

const entry = (name: string, label: string, more: Partial<MenuEntry> = {}): MenuEntry => ({ id: PREFIX + name, label, ...more });

/** The menu entries that fit the selection, by where a menu has them. */
export interface CommandMenus {
  /** Move, and the other ways to move. */
  move: MenuItem[];
  /** Copy with Reference, Copy as Text, and Match Properties: beside Copy. */
  copy: MenuItem[];
  /** Mirror and Swap: beside Rotate and Flip. */
  transform: MenuItem[];
  /** Shape Modification and Create from Selection. */
  shape: MenuItem[];
  /** Repeat Layout, and the linked layouts. */
  layout: MenuItem[];
  /** Select and Routing. */
  tracks: MenuItem[];
  /** Net Chain: beside Highlight Net. */
  chain: MenuItem[];
  /** Delete Full Track: beside Delete. */
  remove: MenuItem[];
}

/** Copy with Reference…, for any menu that has Copy. */
export const COPY_WITH_REFERENCE = entry("copyWithReference", "Copy with Reference…", { icon: "copyReference" });

export class BoardCommands {
  readonly moves: MoveCommands;
  private readonly match: MatchProperties;
  private readonly clipboard: TextClipboard;

  constructor(private readonly d: BoardCommandDeps) {
    this.clipboard = new TextClipboard((text) => d.status(text));
    this.moves = new MoveCommands(d);
    this.match = new MatchProperties(d);
  }

  /** What the selection's menu has of these commands. */
  async menus(): Promise<CommandMenus> {
    const [r, repeat] = await Promise.all([this.d.client.request("sharedcopper.edit.v1.CommandState", {}), this.d.repeat?.menu(this.d.tool.selectedItems)]);
    const fits = new Set(r.commands ?? []);
    if (this.d.tool.selectedItems.some((i) => i.class === "PCB_SHAPE")) fits.add("trim").add("extend");
    const [only, ...others] = this.d.tool.selectedItems;
    if (this.d.trackSkew && !others.length && (only?.class === "PCB_TRACK" || only?.class === "PCB_ARC")) fits.add("trackSkew");
    if (!this.d.routeSelected) fits.delete("routeSelected");
    else if (fits.has("routeSelected")) fits.add("routeOtherEnd");
    const some = (...groups: MenuEntry[][]) => {
      const out: MenuItem[] = [];
      for (const group of groups) {
        const shown = group.filter((e) => fits.has(e.id.slice(PREFIX.length)));
        if (shown.length) out.push(...(out.length ? ["separator" as const] : []), ...shown);
      }
      return out;
    };
    const menu = (name: string, label: string, icon: MenuEntry["icon"], items: MenuItem[]): MenuItem[] =>
      items.length ? [{ id: `${PREFIX}${name}-menu`, label, icon, submenu: items }] : [];

    const mirror: MenuItem[] = fits.has("mirror")
      ? [
          entry("mirror:h", "Mirror Horizontally", { icon: "mirrorH" }),
          entry("mirror:v", "Mirror Vertically", { icon: "mirrorV" }),
          entry("mirrorLine", "Mirror About a Line…", { icon: "line" }),
        ]
      : [];
    const moves = this.moves.menu(this.d.tool.selectedItems, fits.has("selectUnconnected")).map((e) => ({ ...e, id: PREFIX + e.id }));
    const layers = this.trackLayers();
    return {
      move: menu("move", "Move", "position", moves),
      copy: this.d.tool.selection.length ? [COPY_WITH_REFERENCE, ...some([entry("copyAsText", "Copy as Text", { icon: "text" }), entry("matchProperties", "Match Properties…", { icon: "matchProperties" })])] : [],
      transform: [
        ...some([entry("rebuild", "Rebuild", { icon: "refresh" })]),
        ...mirror,
        ...some([entry("swap", "Swap Positions", { cmd: `${this.d.editor}.swap`, icon: "swap" })]),
        ...some([entry("increment", "Increase Number", { icon: "plus" }), entry("decrement", "Decrease Number", { icon: "minus" })]),
      ],
      shape: [
        ...menu(
          "shape",
          "Modify Shapes",
          "fillet",
          some(
            [entry("filletLines", "Fillet Lines…"), entry("chamferLines", "Chamfer Lines…"), entry("dogboneCorners", "Dogbone Corners…"), entry("extendLines", "Extend Lines to Meet")],
            [entry("trim", "Trim Shape", { icon: "trim" }), entry("extend", "Extend Line or Arc", { icon: "extend" })],
            [entry("editCorners", "Edit Corners"), entry("healShapes", "Heal Shapes…"), entry("simplifyPolygons", "Simplify Polygons…")],
            [entry("mergePolygons", "Merge Polygons"), entry("subtractPolygons", "Subtract Polygons"), entry("intersectPolygons", "Intersect Polygons")],
          ),
        ),
        ...menu(
          "create",
          "Create from Selection",
          "changeTo",
          some(
            [
              entry("convertToPoly", "Polygon…"),
              entry("convertToZone", "Zone…"),
              entry("convertToRuleArea", "Rule Area…"),
              entry("convertToLines", "Lines…"),
              entry("convertToTracks", "Tracks…"),
              entry("convertToArc", "Arc"),
            ],
            [entry("outsetItems", "Outsets…")],
          ),
        ),
      ],
      layout: repeat?.layout ?? [],
      tracks: [
        ...menu("select", "Select", "select", [
          ...some(
            [
              entry("selectConnection", "Connection", { cmd: "board.selectConnection" }),
              entry("selectNet", "All Tracks in Net"),
              entry("selectNetChain", "All Tracks in Net Chain"),
            ],
            [entry("selectUnconnected", "Unconnected Footprints", { cmd: "board.selectUnconnected" }), entry("selectSameSheet", "Items on the Same Schematic Sheet")],
          ),
          ...(repeat?.select ?? []),
          ...(this.d.findSimilar ? [entry("selectSimilar", "Items with the Same Properties…", { icon: "equal" })] : []),
        ]),
        ...menu(
          "routing",
          "Routing",
          "route",
          some(
            [entry("routeSelected", "Route Selected", { cmd: "board.routeSelected" }), entry("routeOtherEnd", "Route Selected From Other End", { cmd: "board.routeSelectedOtherEnd" })],
            [
              entry("breakTrack", "Break Track"),
              entry("filletTracks", "Fillet Tracks…"),
              ...(layers.length > 1 ? [entry("trackLayer", "Move to Layer", { submenu: layers })] : []),
            ],
            [entry("optimizeTracks", "Optimize Tracks", { cmd: "board.optimizeTracks" }), entry("spreadTracks", "Spread Tracks", { cmd: "board.spreadTracks" })],
            [entry("trackSkew", "Show Skew")],
            [entry("rebuildTuning", "Update All Tuning Patterns", { icon: "refresh" })],
            [entry("unrouteSegment", "Unroute Segment", { cmd: "board.unrouteSegment" }), entry("unrouteSelected", "Unroute Selected")],
          ),
        ),
      ],
      chain: menu(
        "net-chain",
        "Net Chain",
        "netChain",
        some([entry("highlightNetChain", "Highlight Net Chain")], [entry("netChainStart", "Start at This Pad"), entry("netChainEnd", "End at This Pad")]),
      ),
      remove: some([entry("deleteFull", "Delete Full Track", { cmd: "board.deleteFull", icon: "trash", danger: true })]),
    };
  }

  /** The copper layers a selected track can go to; the one they are all on is checked. */
  private trackLayers(): MenuItem[] {
    const on = new Set(this.d.tool.selectedItems.filter((i) => i.class === "PCB_TRACK" || i.class === "PCB_ARC").map((i) => i.layer));
    return this.d.copperLayers().map((l) => ({ id: `${PREFIX}${LAYER}${l.id}`, label: l.name, checked: on.size === 1 && on.has(l.name) }));
  }

  /** Run a menu entry's command, with the pointer at @a at. False: the entry isn't one of these. */
  async run(id: string, at?: Point): Promise<boolean> {
    if (await this.d.repeat?.run(id)) return true;
    if (!id.startsWith(PREFIX)) return false;
    const name = id.slice(PREFIX.length);
    const { tool } = this.d;
    if (at) tool.pointer = at;
    if (isMoveCommand(name)) await this.moves.run(name);
    else if (name.startsWith(LAYER)) await this.apply({ command: "trackLayer", layer: Number(name.slice(LAYER.length)) });
    else if (name === "mirror:h" || name === "mirror:v") await this.mirror(name === "mirror:v");
    else if (name === "routeSelected" || name === "routeOtherEnd") this.d.routeSelected?.(name === "routeOtherEnd");
    else if (name === "optimizeTracks") await this.d.optimizeTracks?.();
    else if (name === "spreadTracks") this.d.spreadTracks?.();
    else if (name === "trackSkew") this.d.trackSkew?.();
    else if (name === "deleteFull") await tool.deleteFullTrack();
    else if (name === "breakTrack") await this.breakTrack();
    else if (name === "editCorners") this.d.editCorners();
    else if (name === "copyAsText") await this.copyAsText();
    else if (name === "selectSimilar") await this.d.findSimilar?.();
    else if (name === "matchProperties") await this.match.start();
    else if (name === "increment" || name === "decrement") await this.apply({ command: "increment", delta: name === "increment" ? 1 : -1 });
    else if (name === "trim" || name === "extend") this.d.startTool(name);
    else if (name === "rebuild") await this.rebuildSelected();
    else if (name === "rebuildTuning") await this.rebuildAll("tuning_pattern");
    else if (name === "highlightNetChain") await this.d.highlightNetChain?.();
    else if (name === "netChainStart" || name === "netChainEnd") await this.chainEnd(name === "netChainStart" ? 0 : 1);
    else if (name === "convertToZone" || name === "convertToRuleArea") await this.zones(name === "convertToRuleArea");
    else if (name === "unrouteSegment" || name === "unrouteSelected") await this.unroute(name);
    else if (name in SELECTS) await this.select(name as SelectionCommand);
    else await this.command(name as keyof typeof ACTIONS);
    return true;
  }

  /** U, O, and the Select menu. */
  async select(command: SelectionCommand) {
    const { tool, status } = this.d;
    const before = tool.selection.join();
    const r = await tool.command(command);
    if (!r || r.pending) return;
    if (!r.selection.length || (command === "selectUnconnected" && r.selection.join() === before)) status(SELECTS[command] ?? "Nothing to select.");
    else status(`Selected ${r.selection.length} item${r.selection.length === 1 ? "" : "s"}`);
  }

  /** The selected pad is where its net chain starts or ends. */
  private async chainEnd(end: 0 | 1) {
    const { session, tool, client, status } = this.d;
    const r = await session.edit(() => client.request("sharedcopper.edit.v1.NetChainEnd", { kiid: tool.selection[0], end }));
    status(r.ok ? `The net chain ${end ? "ends" : "starts"} at this pad now` : (r.error ?? "Could not change the net chain."));
  }

  /** Unroute Segment (Backspace on tracks): it goes, and the next one is selected. Unroute Selected: up to the pads. */
  async unroute(command: "unrouteSegment" | "unrouteSelected") {
    const r = await this.d.tool.command(command);
    if (r && !r.pending && !r.ops?.length) this.d.status("No tracks to unroute here.");
  }

  /** EDIT_TOOL::copyToClipboardAsText: what the texts say, a line for each. */
  private async copyAsText() {
    const { tool, client, status } = this.d;
    const text = await this.clipboard.write(
      tool.forAction("copyAsText").then(async (a) => {
        if (!a?.items?.length) return null;
        const r = await client.request("sharedcopper.edit.v1.ItemsText", { kiids: a.items });
        await tool.endAction(!!a.hover);
        return (r.ok && r.text) || null;
      }),
    );
    status(text ? "Text copied" : "The selection has no text to copy.");
  }

  /** A command by its name: with its dialog, if it has one. */
  async command(name: keyof typeof ACTIONS) {
    switch (name) {
      case "filletTracks":
      case "filletLines":
      case "chamferLines":
      case "dogboneCorners":
      case "healShapes":
      case "simplifyPolygons":
      case "outsetItems":
      case "convertToPoly":
      case "convertToLines":
      case "convertToTracks":
        await this.asked(name);
        return;
      case "swap":
        await this.apply({ command: "swap", layer: this.d.activeLayer() });
        return;
      case "trackLayer":
      case "increment":
        return;
      default:
        await this.apply({ command: name });
    }
  }

  /** What the command @a name takes, or null (the status says why nothing). */
  private async take(name: keyof typeof ACTIONS) {
    const a = await this.d.tool.forAction(ACTIONS[name]);
    if (!a || a.items?.length) return a;
    if (!a.lockedFiltered) this.d.status("Nothing in the selection can be used for this.");
    await this.d.tool.endAction(!!a.hover);
    return null;
  }

  /** Run a command whose values are known. */
  private async apply(values: CommandValues) {
    const a = await this.take(values.command);
    if (!a) return;
    const r = await this.edit({ ...values, items: a.items! } as BoardCommandRequest);
    if (r.ok) await this.finish(r, !!a.hover);
    else {
      this.d.status(r.error ?? "This could not be done.");
      await this.d.tool.endAction(!!a.hover);
    }
  }

  /** Tuning patterns, via stitching, and microvia stacks, made anew on the board as it is now: all, or one kind. */
  async rebuildAll(type?: GeneratorType) {
    const { items } = await this.d.client.request("sharedcopper.edit.v1.Generators", {});
    const these = items.filter((i) => !type || i.type === type);
    if (these.length) await this.rebuild(these);
    else this.d.status("There are no tuning patterns, via stitching areas, or microvia stacks to rebuild.");
  }

  private async rebuildSelected() {
    const a = await this.take("rebuild");
    if (!a) return;
    const { items } = await this.d.client.request("sharedcopper.edit.v1.Generators", {});
    await this.rebuild(items.filter((i) => a.items!.includes(i.kiid)));
    await this.d.tool.endAction(!!a.hover);
  }

  /** One after the other, as one change. A request each: on a large board each takes a while, and the view stays alive. */
  private async rebuild(items: BoardGenerator[]) {
    const { client, session, status } = this.d;
    const r = await session.edit(async () => {
      const groups: CapturedOp[][] = [];
      let error: string | undefined;
      for (const [i, { kiid }] of items.entries()) {
        if (items.length > 1) status(`Rebuilding ${i + 1} of ${items.length}…`);
        const one = await client.request("sharedcopper.edit.v1.Command", { command: "rebuild", items: [kiid] });
        if (one.ok) groups.push(one.ops);
        else error = one.error;
      }
      return groups.length ? await client.request("sharedcopper.edit.v1.MergeOps", { groups }) : { ok: false, ops: [], error };
    });
    status(r.ok ? rebuiltText(items) : (r.error ?? "This could not be done."));
  }

  /** Ask for the command's values; the dialog stays open while the core refuses them. */
  private async asked(name: keyof typeof ACTIONS) {
    const a = await this.take(name);
    if (!a) return;
    let done: BoardCommandResult | null = null;
    await this.d.dialogs.ask(name, a.items!.length, async (values) => {
      const r = await this.edit({ ...values, items: a.items! } as BoardCommandRequest);
      if (r.ok) done = r;
      return r.ok ? "" : (r.error ?? "This could not be done.");
    });
    if (done) await this.finish(done, !!a.hover);
    else await this.d.tool.endAction(!!a.hover);
  }

  private edit(request: BoardCommandRequest) {
    return this.d.session.edit(() => this.d.client.request("sharedcopper.edit.v1.Command", request));
  }

  /** What was made is selected, and the status says what was left out. */
  private async finish(r: BoardCommandResult, hover: boolean) {
    if (r.message) this.d.status(r.message);
    else if (!r.ops.length) this.d.status("No changes were needed.");
    if (r.select?.length) await this.d.tool.select(r.select);
    else await this.d.tool.endAction(hover);
  }

  /** EDIT_TOOL::Mirror. Footprints aren't mirrored: the status says so. */
  private async mirror(vertical: boolean) {
    const { tool, session, client, status } = this.d;
    const a = await tool.forAction("mirror");
    if (!a?.items?.length) return;
    const kiids = a.items;
    const r = await session.edit(() => client.request("sharedcopper.edit.v1.Mirror", { kiids, vertical }));
    if (!r.ok) status(`Can't mirror: ${r.error}`);
    else if (r.message) status(r.message);
    await tool.endAction(!!a.hover);
  }

  /** ROUTER_TOOL::InlineBreakTrack: in two where the pointer is. */
  private async breakTrack() {
    const { tool, session, client, status } = this.d;
    const at = tool.pointer;
    const a = await tool.forAction("breakTrack");
    if (!a?.items?.length) return;
    const [kiid] = a.items;
    const r = await session.edit(async () => {
      const broken = await client.request("sharedcopper.router.v1.BreakTrack", { kiid, x: at.x, y: at.y });
      return { ok: broken.ok, error: broken.error, ops: broken.ops ?? [] };
    });
    if (!r.ok) status(r.error ?? "The track could not be broken.");
    else status(r.ops.length ? "Track broken in two" : "Point along the track, away from its ends, to break it.");
    await tool.endAction(true);
  }

  /** Zone…, Rule Area…: the zone dialog, with how to make the outline at its top. */
  private async zones(ruleArea: boolean) {
    const { tool, session, client, dialogs } = this.d;
    const a = await tool.forAction("convert");
    if (!a?.items?.length) return;
    let made: BoardCommandResult | null = null;
    await dialogs.askZone(ruleArea, a.items.length, async (request: Omit<ZonesFromItemsRequest, "items">) => {
      // (just filled: the refill after an edit leaves them)
      const refill: string[] = [];
      const r = await session.edit(
        async () => {
          const z = await client.request("sharedcopper.zone.v1.FromItems", { ...request, items: a.items! });
          refill.push(...(z.filled ?? []));
          return z;
        },
        { refill },
      );
      if (r.ok) made = r;
      return r.ok ? "" : (r.error ?? (ruleArea ? "The rule area could not be created." : "The zone could not be created."));
    });
    if (made) await this.finish(made, false);
    else await tool.endAction(!!a.hover);
  }
}
