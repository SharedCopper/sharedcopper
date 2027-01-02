// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The places (places/places.ts) in the command search: what the ⋯ menu, the setup panels, the schematic's bar, and the
// panels beside the canvas have that is no command. Choosing one does what a link to it does (places/open.ts).

import type { CommandId } from "../keys/commands";
import type { PlacePage } from "../places/open";
import { PAGES, PLACES, type Place, type PlaceView } from "../places/places";
import { listed, type CommandPage, type Entry, type Source } from "./entries";
import { PLACE_WORDS } from "./place-words";

/** The places that do what a command with another id does. */
const SAME: Record<string, CommandId> = {
  "3d": "board.show3d",
  find: "board.find",
  "zone-manager": "board.zoneManager",
  "track-skew": "board.trackSkew",
  measure: "board.measure",
  "sch/update-pcb": "sch.updatePcb",
};

/** The places the search has: not those that are in it as commands. */
export const OWN_PLACES = PLACES.filter((p) => !listed(SAME[p.id] ?? p.id));

/** The editors themselves: one is shown alone, as its button in the toolbar does. */
const EDITORS: Record<string, "board" | "sch" | "split"> = { board: "board", schematic: "sch", split: "split" };

const EDITOR_OF = { board: "Board editor", sch: "Schematic editor", "3d": "3D view" } as const satisfies Record<Exclude<PlaceView, "any">, string>;

/** Where it is; the drawing tools are with those that are commands. */
function whereOf({ id, view, open }: Place): string {
  if (view === "any" || id in EDITORS) return "Everywhere";
  const group =
    id === "board-setup" || "setup" in open
      ? "Setup"
      : id === "lasso" || "draw" in open
        ? "Tools"
        : id === "sch/design-block" || "schTool" in open
          ? "Drawing and placement"
          : "Dialogs and panels";
  return `${EDITOR_OF[view]} · ${group}`;
}

/** Names with the letters that people know them by, and of the buttons that open a menu. */
const NAMES: Record<string, string> = {
  drc: "DRC (Design Rule Check)",
  "sch/erc": "ERC (Electrical Rules Checker)",
  simulator: "Simulator (SPICE)",
  arrange: "Arrange menu",
  "sch/view": "View menu",
};

/** What the search calls the place @a p, where it is, and what else finds it. */
export const placeTexts = (p: Place) => ({ name: NAMES[p.id] ?? p.label.replace(/…$/, ""), where: whereOf(p), words: PLACE_WORDS[p.id] });

/** Is @a place on this page now? */
function there(place: Place, page: PlacePage): boolean {
  const { id, view, open } = place;
  if ((view === "board" || view === "3d") && !page.board()) return false;
  if (view === "sch" && !page.schematic()) return false;
  // (Where they are already)
  if (id in EDITORS && page.views.mode === EDITORS[id]) return false;
  if (place.account && page.signInUrl(id)) return true;
  if ("menu" in open) return !!page.menu()[open.menu];
  if ("plugin" in open) return page.hasPlugin(open.plugin);
  if (!("press" in open || "show" in open)) return true;
  const el = document.querySelector<HTMLElement>("press" in open ? open.press : open.show);
  // (A narrow screen has no Split)
  return !!el && !el.closest("[hidden]:not(#settings-popover)") && (id !== "split" || getComputedStyle(el).display !== "none");
}

const SIGN_IN = "Sign in first";

/**
 * The places on a project's page. @a page: as links open them; @a state: what an editor says of itself, as for the
 * commands; @a signedIn: with an account; @a open: opens one, or says why not.
 */
export function placeSource(page: () => PlacePage, state: CommandPage["state"], signedIn: () => boolean, open: (place: Place) => unknown): Source {
  return () => {
    const on = page();
    const places = OWN_PLACES.filter((p) => there(p, on)).map((p): Entry => {
      const of = state(p.view === "sch" || !on.board() ? "Schematic editor" : "Board editor");
      return {
        id: p.id,
        ...placeTexts(p),
        here: p.view === "any" || p.view === on.views.active,
        blocked: p.account && on.signInUrl(p.id) ? SIGN_IN : p.edit ? (of.stopped ?? of.viewOnly) : undefined,
        async run() {
          // (Once the press that chose it is over: it would close what this opens)
          await new Promise((r) => setTimeout(r));
          const alone = EDITORS[p.id];
          if (alone) on.views.set(alone);
          await open(p);
        },
      };
    });
    const pages = PAGES.filter((p) => p.id !== "account" || signedIn() || on.signInUrl(p.id)).map((p): Entry => ({
      id: p.id,
      name: p.label,
      words: PLACE_WORDS[p.id],
      where: "Other pages",
      here: false,
      blocked: (p.id === "account" || p.id === "new") && on.signInUrl(p.id) ? SIGN_IN : undefined,
      run: () => location.assign(p.page),
    }));
    return [...places, ...pages];
  };
}
