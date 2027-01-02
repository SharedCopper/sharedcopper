// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a kind of library brings to the library editor's page (main.ts): how its documents open in the core, its parts
// (editor.ts PartKind), and its canvas's tools. symbol-page.ts and footprint-page.ts are the two.

import type { CoreClient } from "../client";
import type { ChooseFootprint } from "../collab/footprint-chooser";
import type { CollabSession } from "../collab/session";
import type { CommandId } from "../keys/commands";
import type { LibraryAt, LibraryPages } from "../libraries";
import type { LibraryPageKind } from "../repo-urls";
import type { Editor } from "../shortcuts-overlay";
import type { CanvasKind, ThemeController } from "../theme";
import type { BoardView } from "../view";
import type { LibraryEditor, PartKind, PartRow } from "./editor";

export interface PageDeps {
  client: CoreClient;
  status(text: string): void;
}

/** The page once its canvas and editor are there. */
export interface PageParts<Row extends PartRow> extends PageDeps {
  editor: LibraryEditor<Row>;
  view: BoardView;
  session: CollabSession | null;
  /** The library browser: parts to look at, drawn as a schematic or a board shows them. */
  browsing: boolean;
  /** The project the library is in, or whose libraries are browsed. */
  project: string | null;
  /** Where the library of the part shown is. */
  at(): LibraryAt | null;
  /** The symbol editor's pages, for the libraries used here. */
  symbolPages: LibraryPages;
  stage: HTMLElement;
  themes: ThemeController;
  /** Picks a symbol's footprint, from the libraries the library's project and user have. */
  chooseFootprint: ChooseFootprint;
  /** What is drawn over the canvas (other people's pointers and selections, and the painters), drawn again. */
  redraw(): void;
  /** What the canvas's tools draw over it, besides. */
  painters: ((ctx: CanvasRenderingContext2D) => void)[];
}

/** The canvas's tools. */
export interface PageTools {
  /** The part shown changed, or whether it can be edited did. */
  refresh(): Promise<unknown>;
  /** A key pressed on the page; true: it was the tools'. */
  key(e: KeyboardEvent): boolean;
  /** Paste text onto the canvas; false: it isn't something the canvas takes, so it's for the list. */
  paste(text: string): Promise<boolean>;
  /** Is something on the canvas selected? */
  selected(): boolean;
  /** Back to the Select tool, for a command about the selection. */
  select(): unknown;
  /** Is what is selected nothing for command @a id? */
  unfit?(id: CommandId): boolean;
  /** Why the part shown can't have command @a id, if it can't. */
  blocked?(id: CommandId): string | undefined;
  /** What the browser tests reach (window.sharedcopperLibrary). */
  test?: Record<string, unknown>;
}

export interface LibraryPage<Row extends PartRow> {
  /** As its page's address says it. */
  readonly pages: LibraryPageKind;
  /** The address's query that names the part shown. */
  readonly param: string;
  /** Its tab in the shortcuts dialog. */
  readonly editor: Editor;
  readonly session: "symbols" | "footprints";
  readonly kind: PartKind<Row>;
  canvas: CanvasKind;
  /** Open the library in the core: the document's save, or one of KiCad's libraries, which @a kicad fetches (its
   *  message says which there isn't). Its parts, and the board that draws them (0: none, it has a canvas of its own). */
  open(from: { save: string } | { kicad: unknown }): Promise<{ rows: Row[]; board: number }>;
  kicad(name: string): Promise<unknown>;
  tools(page: PageParts<Row>): Promise<PageTools> | PageTools;
}

/** One of KiCad's libraries, as the server has it (scripts/symlib/, scripts/fplib/). */
export async function kicadLibrary<T>(root: string, noun: string, name: string): Promise<T> {
  const res = await fetch(`/${root}/libs/${encodeURIComponent(name)}.json`);
  if (res.status === 404) throw new Error(`KiCad has no ${noun} library named ${name}.`);
  if (!res.ok) throw new Error(`KiCad's library ${name} didn't load (HTTP ${res.status}).`);
  return (await res.json()) as T;
}
