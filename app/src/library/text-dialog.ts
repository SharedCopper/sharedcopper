// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The text of a new text or text box in a symbol, or of a text box on a sheet. Everything else about it is in the panel once it's there
// (item-panel.ts).

import { DialogShell } from "../collab/dialog-shell";
import { shownChord } from "../keys/chord";
import { h } from "../pages/ui";

/** What was entered (it has at least one character you can see), or null when it's cancelled. */
export async function askText(title: string): Promise<string | null> {
  const input = h("textarea", { rows: "3", spellcheck: "false", "aria-describedby": "symbol-text-note" });
  const shell = new DialogShell("symbol-text", title, "OK", async () => {
    if (!input.value.trim()) shell.error.textContent = "Enter some text.";
    return !!input.value.trim();
  }, "textMarkup");
  shell.body.append(
    h("label", { className: "field" }, h("span", { text: "Text" }), input),
    h("p", { className: "dlg-note", id: "symbol-text-note", text: `Press Enter for a new line, or ${shownChord("Ctrl+Enter")} to finish.` }),
  );
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    shell.form.requestSubmit();
  });
  shell.dialog.addEventListener("close", () => shell.dialog.remove());
  const closed = shell.closed();
  shell.open();
  input.focus();
  return (await closed) === "ok" ? input.value : null;
}
