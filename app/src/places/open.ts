// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Opens a place (places.ts) on an editor's page: the editor it's in comes up, the tool, panel, or dialog opens, and the
// control that does it lights up for a moment, so that the person finds it there the next time. Someone who can only view
// the project is told so, with a way to a copy of their own.

import { keys } from "../keys/keys";
import { h } from "../pages/ui";
import { reveal } from "../phone-panes";
import type { ViewMode, Views } from "../views";
import { placeOf, type MenuPlaceId, type Place } from "./places";

export interface PlacePage {
  views: Views;
  /** The ⋯ menu's entries as they are now; null: not for this page. */
  menu(): Record<MenuPlaceId, (() => void) | null>;
  board(): { readOnly: boolean; chooseDraw(id: string): void; chooseArrange(id: string): void; showSetup(page: string): void } | null;
  schematic(): { readOnly: boolean; openFromBar(id: string): void; setTool(id: string): Promise<unknown>; showSetup(page: string): void } | null;
  plugin(identifier: string, action: string): boolean;
  /** Is the plugin there, and on? */
  hasPlugin(identifier: string): boolean;
  /** Where a copy of the project is made (signed out: after signing in), to come back to @a place; null: it can't be. */
  copyUrl(place: string): string | null;
  /** Where to sign in, to come back to @a place; null: they are, or there are no accounts. */
  signInUrl(place: string): string | null;
}

/** What came of it. */
export type Opened = "opened" | "view-only" | "signed-out" | "no-board" | "no-schematic" | "missing";

const LIT_MS = 2400;

/** Point @a el out for a moment. */
function lightUp(el: HTMLElement) {
  el.classList.remove("place-lit");
  void el.offsetWidth; // restart the animation
  el.classList.add("place-lit");
  setTimeout(() => el.classList.remove("place-lit"), LIT_MS);
}

/** Open what folds @a el away, and bring it into view. */
function uncover(el: HTMLElement) {
  const settings = document.getElementById("settings-popover");
  if (settings?.hidden && settings.contains(el)) document.getElementById("settings-btn")!.click();
  for (let up: HTMLElement | null = el; up; up = up.parentElement) {
    if (up.classList.contains("collapsed")) up.querySelector<HTMLElement>(".panel-toggle")?.click();
    if (up instanceof HTMLDetailsElement && up !== el) up.open = true;
  }
  reveal(el, el.offsetHeight > innerHeight / 2 ? "start" : "center");
}

/** The element @a selector names, once it's there: some panels are made when their view first opens. */
async function present(selector: string, ms = 15000): Promise<HTMLElement | null> {
  for (const until = performance.now() + ms; performance.now() < until; await new Promise((ok) => setTimeout(ok, 60))) {
    const el = document.querySelector<HTMLElement>(selector);
    if (el && !el.closest("[hidden]:not(#settings-popover)")) return el;
  }
  return null;
}

/** What the page shows for a place; null: whatever it shows. */
const modeFor = (place: Place): ViewMode | null => (place.id === "split" ? "split" : place.view === "any" ? null : place.view);

/** What a page opened by a link to the place @a id shows from the start, so that its canvas fits it. */
export function modeOf(id: string | null): ViewMode | null {
  const place = id && placeOf(id);
  return place && !("page" in place) ? modeFor(place) : null;
}

export async function openPlace(place: Place, page: PlacePage): Promise<Opened> {
  const { views } = page;
  const board = page.board();
  const schematic = page.schematic();
  if ((place.view === "board" || place.view === "3d") && !board) return "no-board";
  if (place.view === "sch" && !schematic) return "no-schematic";
  if (place.account && page.signInUrl(place.id)) return "signed-out";
  if (place.edit && (place.view === "sch" ? schematic : (board ?? schematic))?.readOnly) return "view-only";
  // (This time only: what they chose to see last stays theirs)
  const mode = modeFor(place);
  if (mode === "split") {
    if (views.mode !== mode) views.set(mode, false);
  } else if (mode) views.use(mode); // (Split stays, if it's there)

  const { open } = place;
  if ("press" in open || "show" in open) {
    const el = await present("press" in open ? open.press : open.show);
    if (!el) return "missing";
    uncover(el);
    if ("press" in open) el.click();
    lightUp(el);
    return "opened";
  }
  /** The button that leads there. */
  let way: string;
  if ("menu" in open) {
    const run = page.menu()[open.menu];
    if (!run) return "missing";
    run();
    way = "#doc-menu-btn";
  } else if ("draw" in open) {
    board!.chooseDraw(open.draw);
    way = "#tool-draw";
  } else if ("arrange" in open) {
    board!.chooseArrange(open.arrange);
    way = "#arrange-btn";
  } else if ("bar" in open) {
    schematic!.openFromBar(open.bar);
    way = `#sch-draw [data-action="${open.bar}"]`;
  } else if ("schTool" in open) {
    await schematic!.setTool(open.schTool);
    way = "#sch-draw [aria-pressed=true]";
  } else if ("setup" in open) {
    (open.setup === "board" ? board : schematic)!.showSetup(open.page);
    way = open.setup === "board" ? "#doc-menu-btn" : '#sch-draw [data-action="setup"]';
  } else if ("plugin" in open) {
    if (!page.plugin(open.plugin, open.action)) return "missing";
    way = "#doc-menu-btn";
  } else {
    keys.send(open.cmd);
    // (A drawing tool has no button of its own: it's in the Draw menu)
    const own = `[data-cmd="${open.cmd}"]`;
    way = document.querySelector(own) ? own : "#tool-draw[aria-pressed=true]";
  }
  const button = document.querySelector<HTMLElement>(way);
  if (button?.checkVisibility()) {
    button.scrollIntoView({ block: "nearest", inline: "nearest" }); // (the schematic's bar scrolls)
    lightUp(button);
  }
  return "opened";
}

/** Say over the canvas why @a place didn't open, until it's closed. */
export function sayNotOpened(place: Place, why: Exclude<Opened, "opened">, page: PlacePage) {
  const name = place.label.replace(/…$/, "");
  const copy = why === "view-only" ? page.copyUrl(place.id) : null;
  const signIn = why === "signed-out" ? page.signInUrl(place.id) : null;
  const text = {
    "view-only": `${name} is for editing, and you can only view this project.${copy ? " Make a copy to try it." : ""}`,
    "signed-out": `${name} needs an account. Sign in to open it.`,
    "no-board": `${name} needs a board, and this project doesn't have one yet.`,
    "no-schematic": `${name} needs a schematic, and this board doesn't have one.`,
    missing: `${name} isn't available here.`,
  }[why];
  const note: HTMLElement = h(
    "div",
    { className: "place-note", role: "status" },
    h("span", { text }),
    copy ? h("a", { className: "primary-btn", href: copy, text: "Make a Copy" }) : null,
    signIn ? h("a", { className: "primary-btn", href: signIn, text: "Sign In" }) : null,
    h("button", { type: "button", className: "btn small", text: "Close", onclick: () => note.remove() }),
  );
  document.querySelector(".place-note")?.remove();
  document.getElementById("stages")!.append(note);
}
