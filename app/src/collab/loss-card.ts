// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a page tells its user about lost work (edits made offline that couldn't be saved): a card over the canvas that
// stays until it's closed, since the status bar's next message would take its place.

import { icon } from "../icons";

/** Show @a text over the page's canvas. */
export function showLoss(text: string) {
  const host = document.getElementById("stages") ?? document.getElementById("canvas");
  if (!host) return;
  let list = host.querySelector<HTMLElement>(":scope > .loss-cards");
  if (!list) {
    list = document.createElement("div");
    list.className = "loss-cards";
    // (The canvas below gets none of it)
    for (const type of ["pointerdown", "pointerup", "click", "dblclick", "contextmenu", "wheel"]) list.addEventListener(type, (e) => e.stopPropagation());
    host.append(list);
  }
  const card = document.createElement("div");
  card.className = "loss-card";
  card.setAttribute("role", "alert");
  const says = document.createElement("span");
  says.textContent = text;
  const close = document.createElement("button");
  close.type = "button";
  close.setAttribute("aria-label", "Close this message");
  close.append(icon("close"));
  close.addEventListener("click", () => card.remove());
  card.append(says, close);
  list.append(card);
}
