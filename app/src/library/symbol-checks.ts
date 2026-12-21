// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's Symbol Checker (SCH_INSPECTION_TOOL::CheckSymbol()) and Update Symbol Fields (DIALOG_UPDATE_SYMBOL_FIELDS)
// for the symbol shown; the core runs both (core-harness/src/sym_properties.h).

import type { CoreClient } from "../client";
import { Switch } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import { h } from "../pages/ui";
import type { EditResult, LibSymbolRow } from "../protocol";
import type { LibraryEditor } from "./editor";

export async function checkSymbol(client: CoreClient, row: LibSymbolRow, grid: number) {
  const r = await client.request("sharedcopper.symlibdoc.v1.Properties", { op: "check", kiid: row.kiid, grid });
  if (!r.ok) throw new Error(r.error);
  const messages = r.messages ?? [];
  const shell = new DialogShell("symbol-check", `Symbol Checker: ${row.name}`, "Done", async () => true);
  shell.cancel.remove();
  shell.body.append(
    messages.length
      ? h("ul", { className: "symbol-check-list" }, ...messages.map((m) => h("li", { className: m.info ? "info" : "warning", text: m.text })))
      : h("p", { className: "dlg-note", role: "status", text: "No symbol issues found." }),
  );
  shell.dialog.addEventListener("close", () => shell.dialog.remove());
  shell.open();
  shell.ok.focus();
}

export async function updateSymbolFields(client: CoreClient, editor: LibraryEditor<LibSymbolRow>, row: LibSymbolRow) {
  const r = await client.request("sharedcopper.symlibdoc.v1.Properties", { op: "inherited", kiid: row.kiid });
  if (!r.ok) throw new Error(r.error);
  const names = (r.fields ?? []).map((f) => f.name);
  const picks = names.map((name) => new Switch(name, true));
  const all = (on: boolean) => picks.forEach((p) => p.set(on));
  // (KiCad's defaults)
  const options = {
    removeExtra: new Switch("Remove fields that aren't in the parent symbol", false),
    text: new Switch("Update field text", true),
    emptyText: new Switch("Update fields that are empty in the parent symbol", false),
    visibility: new Switch("Update field visibility", true),
    effects: new Switch("Update field sizes and styles", true),
    positions: new Switch("Update field positions", true),
  };
  const shell = new DialogShell(
    "symbol-update-fields",
    "Update Symbol Fields",
    "Update Fields",
    async () => {
      const on = Object.fromEntries(Object.entries(options).map(([k, s]) => [k, s.get()])) as Record<keyof typeof options, boolean>;
      const fields = names.filter((_, i) => picks[i].get());
      shell.error.textContent = await editor.apply(
        () => client.request("sharedcopper.symlibdoc.v1.Properties", { op: "update", kiid: row.kiid, fields, ...on }) as Promise<EditResult>,
      );
      return !shell.error.textContent;
    },
    "derived-symbols",
  );
  shell.dialog.classList.add("symbol-update-dialog");
  shell.body.append(
    h("p", { className: "dlg-note", text: `Copies fields to ${row.name} from its parent symbol, ${String(r.parent)}.` }),
    h("div", { className: "props-group", text: "Fields to update" }),
    h("div", { className: "symbol-switches" }, ...picks.map((p) => p.el)),
    h("div", { className: "props-actions" }, h("button", { type: "button", text: "Select All", onclick: () => all(true) }), h("button", { type: "button", text: "Select None", onclick: () => all(false) })),
    h("div", { className: "props-group", text: "What to update" }),
    h("div", { className: "dlg-stack" }, ...Object.values(options).map((s) => s.el)),
  );
  shell.dialog.addEventListener("close", () => shell.dialog.remove());
  shell.open();
}
