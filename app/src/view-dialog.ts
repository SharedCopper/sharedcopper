// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A view that the account's pages have in themselves, in a dialog of its own: the Color Themes, the Plugins.

import { icon } from "./icons";
import { h } from "./pages/ui";

let count = 0;

/** Show @a view in a dialog titled @a title until somebody closes it: its cross, Escape, or a press beside it. */
export function openViewDialog(title: string, className: string, view: { el: HTMLElement; end(): void }) {
  const id = `view-dialog-${++count}`;
  const close = h("button", { type: "button", className: "icon-btn", "aria-label": "Close" }, icon("close"));
  const dialog = h("dialog", { className, "aria-labelledby": id }, h("div", { className: "dialog-head" }, h("h3", { id, text: title }), close), view.el);
  close.addEventListener("click", () => dialog.close());
  // (The editor's own keys and drops stay away while it's open)
  dialog.addEventListener("keydown", (e) => e.stopPropagation());
  dialog.addEventListener("pointerdown", (e) => {
    const r = dialog.getBoundingClientRect();
    if (e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dialog.close();
  });
  dialog.addEventListener("close", () => {
    view.end();
    dialog.remove();
  });
  document.body.append(dialog);
  dialog.showModal();
}
