// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the command search lists (plans/command-search.md). The box (box.ts) knows only entries: each has a name, where it
// is, and what it does when it's chosen, or why it can't be now. They come from sources: the places (places.ts), and here the
// commands (keys/commands.ts), for which choosing one sends its key, so that the editors' key handlers stay the one place that says
// what a command does.

import { fingers } from "../fingers";
import { shownChord } from "../keys/chord";
import type { CommandId, Editor } from "../keys/commands";
import { controlReady } from "../keys/controls";
import { COMMANDS, keys, type Command } from "../keys/keys";
import type { Searchable } from "./match";
import { textsOf } from "./words";

export interface Entry extends Searchable {
  /** The same each time, for those used recently. */
  id: string;
  /** It's of the editor the person is in. */
  here: boolean;
  /** Why it can't be done now. */
  blocked?: string;
  run(): unknown;
}

/** What there is to find now: asked each time the box opens. */
export type Source = () => Entry[];

/** What an editor says of itself. */
export interface EditorState {
  session?: { readonly canUndo: boolean; readonly canRedo: boolean } | null;
  /** Something is selected. */
  selected?: boolean;
  /** Why nothing can be changed here. What only looks still works. */
  viewOnly?: string;
  /** Why hardly anything works here now: an earlier version is shown, or nothing is open. */
  stopped?: string;
}

/** A page's editors, for the command search. */
export interface CommandPage {
  /** Those the page has, the one the keys go to first. */
  editors(): readonly Editor[];
  state(editor: Editor): EditorState;
  /** Is there such a command here? (All of the editors', unless it says otherwise.) */
  offers?(command: Command): boolean;
  /** Is what is selected nothing for @a id? */
  unfit?(id: CommandId): boolean;
  /** Why @a id can't be done now, if only the page knows. */
  blocked?(id: CommandId): string | undefined;
  /** Let the key of @a command count: show its editor, and leave a tool that would take the key for itself. */
  ready?(command: Command): unknown;
  status(text: string): void;
}

/** Why, when someone may only look. */
export const VIEW_ONLY = "View only";
/** Why, with a version from the history shown (its bar has “Back to live”). */
export const EARLIER = "Go back to live first";

const starts = (id: string, ...with_: string[]) => with_.some((w) => id.startsWith(w));

/** What goes on with an earlier version shown, or with nothing open. */
const ALWAYS = new Set<CommandId>(["board.show3d", "sch.show3d", "sch.leaveSheet", "sch.previousSheet", "sch.nextSheet", "sch.back", "sch.forward", "gbr.open"]);
const always = (id: CommandId) => starts(id, "app.", "view.", "3d.") || ALWAYS.has(id);

/** What changes nothing in the document, so whoever can only view has it too. */
const LOOKS = new Set<CommandId>([
  ...(["board.measure", "board.trackSkew", "board.cycleLayerPair", "board.gridLast", "board.find", "board.findNext", "board.findPrevious"] as const),
  ...(["board.highlightNet", "board.highlightLast", "board.nextViolation", "board.previousViolation", "board.localOrigin"] as const),
  ...(["sch.find", "sch.findNext", "sch.nextViolation", "sch.previousViolation", "sch.highlightLast", "sch.gridLast"] as const),
  ...(["sym.copy", "sym.gridNext", "sym.gridPrevious", "sym.gridLast"] as const),
  ...(["fp.measure", "fp.copy", "fp.properties", "fp.gridNext", "fp.gridPrevious", "fp.gridLast"] as const),
  ...(["ds.selectAll", "ds.copy", "ds.properties", "ds.gridNext", "ds.gridPrevious"] as const),
]);
const looks = (id: CommandId) => always(id) || LOOKS.has(id) || starts(id, "gbr.");

/** What is done to what is under the pointer, which is on the box. */
const AT_POINTER = new Set<CommandId>(["board.localOrigin", "board.highlightNet", "board.addCorner"]);

/** What counts with the Select tool but takes no selection: it opens a dialog, or is the router's with nothing selected. */
const NO_SELECTION = new Set<CommandId>([
  ...(["board.addFootprint", "board.getFootprint", "board.widthNext", "board.widthPrevious", "board.viaSizeNext", "board.viaSizePrevious"] as const),
  ...(["board.layerNext", "board.layerPrevious", "board.layerFront", "board.layerBack"] as const),
]);
/** What counts always, and is about the selection (or the item under the pointer) all the same. */
const SELECTION = new Set<CommandId>([
  ...(["sch.copy", "sch.cut", "sch.copyText", "sch.duplicate", "sch.unselectAll", "sch.selectConnection", "sch.openSymbol"] as const),
  ...(["sym.properties", "sym.move", "sym.rotateCcw", "sym.rotateCw", "sym.mirrorH", "sym.mirrorV", "sym.swap", "sym.copy", "sym.cut", "sym.duplicate", "sym.arcEditMode"] as const),
  "fp.cut",
  ...(["ds.properties", "ds.move", "ds.rotateCcw", "ds.rotateCw", "ds.delete", "ds.copy", "ds.cut", "ds.duplicate"] as const),
]);
/** Is @a c about what is selected? */
export const aboutSelection = (c: Command) => SELECTION.has(c.id) || (c.when.includes("select") && !NO_SELECTION.has(c.id)) || c.when.includes("tracks");

/** What counts only in a tool: the one to start first. */
const WITHIN: Partial<Record<CommandId, CommandId>> = { "board.customSizes": "board.route", "board.tuningSettings": "board.tuneSingle" };

/** What a command wants, for when nothing took it. */
const WANTS: Partial<Record<CommandId, string>> = {
  "board.unrouteSegment": "Select tracks first",
  "board.optimizeTracks": "Select tracks first",
  "board.spreadTracks": "Select tracks first",
  "board.cutout": "Select a zone first",
  "board.openFootprint": "Select a footprint first",
  "board.packAndMove": "Select footprints first",
  "board.grabUnconnected": "Select a footprint first",
  "board.selectUnconnected": "Select a footprint first",
  "sch.arcEditMode": "Select an arc first",
  "sch.properties": "Select a table first",
  "sch.editReference": "Select a symbol first",
  "sch.editValue": "Select a symbol first",
  "sch.editFootprint": "Select a symbol first",
  "sch.datasheet": "Select a symbol first",
  "sch.openSymbol": "Select a symbol first",
  "sym.arcEditMode": "Select an arc first",
  "sym.swap": "Select pins first",
  "sch.variant": "Open the Variants panel first",
  "sch.placementLinks": "Open the Placement Links panel first",
};
const NOT_NOW = "Not available right now";

/** Can it be chosen from a list? Not what is for while something is under way, such as the next arc mode, nor held keys. */
const listable = (c: Command) => !c.fixed && c.id !== "app.commandSearch" && (c.when.some((w) => w === "any" || w === "select" || w === "idle" || w === "tracks") || c.id in WITHIN);

/** Is there a command @a id that the search lists? */
export const listed = (id: string) => COMMANDS.some((c) => c.id === id && listable(c));

function blocked(c: Command, state: EditorState, page: CommandPage): string | undefined {
  const { id } = c;
  if (state.stopped && id.startsWith("gbr.") && !always(id)) return state.stopped;
  // (A side bar's control knows by itself, and works for whoever can only view if it only changes what they see)
  const ready = controlReady(id);
  if (ready) return;
  if (state.stopped && !always(id)) return state.stopped;
  if (state.viewOnly && !looks(id)) return state.viewOnly;
  if (ready === false) return WANTS[id] ?? NOT_NOW;
  if (id === "sch.variant" || id === "sch.placementLinks") return WANTS[id];
  if (AT_POINTER.has(id)) {
    if (fingers.on) return "Needs a mouse and a keyboard";
    const [key] = keys.of(id);
    return key ? `Point at the canvas and press ${shownChord(key, false)}` : "Works at the pointer: set a key for it first";
  }
  if (aboutSelection(c) && (!state.selected || page.unfit?.(id))) return WANTS[id] ?? "Select something first";
  if (id === "edit.undo" && !state.session?.canUndo) return "Nothing to undo";
  if (id === "edit.redo" && !state.session?.canRedo) return "Nothing to redo";
  return page.blocked?.(id);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function run(c: Command, page: CommandPage) {
  const { id } = c;
  await page.ready?.(c);
  let took = keys.send(id);
  const tool = WITHIN[id];
  if (!took && tool) {
    keys.send(tool);
    // (The tool starts once the core has answered)
    for (let i = 0; i < 30 && !took; i++) {
      await wait(100);
      took = keys.send(id);
    }
  }
  if (!took) page.status(`${textsOf(id).name}: ${(WANTS[id] ?? NOT_NOW).replace(/^[A-Z]/, (l) => l.toLowerCase())}.`);
}

/** The commands of @a page's editors, as the person has their keys. */
export function commandSource(page: CommandPage): Source {
  return () => {
    const editors = page.editors();
    const states = new Map(editors.map((e) => [e, page.state(e)]));
    // (What is everywhere is about the editor the keys go to)
    const order: Editor[] = [...editors, "Everywhere"];
    return order.flatMap((editor) =>
      COMMANDS.filter((c) => c.editor === editor && listable(c) && (page.offers?.(c) ?? true)).map((c): Entry => {
        const here = editor === editors[0] || editor === "Everywhere";
        return {
          id: c.id,
          ...textsOf(c.id),
          where: c.group ? `${editor} · ${c.group}` : editor,
          key: keys.of(c.id)[0],
          here,
          blocked: blocked(c, states.get(editor) ?? states.get(editors[0]) ?? {}, page),
          run: () => run(c, page),
        };
      }),
    );
  };
}
