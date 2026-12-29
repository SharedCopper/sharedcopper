// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The dialog for the page a drawing sheet is shown on while it's edited (remembered-page.ts).

import { Entry, Segmented } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import { PopupMenu } from "../collab/menu";
import { h } from "../pages/ui";
import type { PageState, SheetChoices, TitleBlockField } from "../protocol";

const NM = 1e6;
const PAPER_NAMES: Record<string, string> = { USLetter: "US Letter", USLegal: "US Legal", USLedger: "US Ledger", GERBER: "Gerber" };
export const paperName = (type: string) => PAPER_NAMES[type] ?? type;

/** "A4 landscape", or its size. */
export function pageName({ paper }: PageState) {
  return "width" in paper ? `${+paper.width.toFixed(1)} × ${+paper.height.toFixed(1)} mm` : `${paperName(paper.type)} ${paper.portrait ? "portrait" : "landscape"}`;
}

const FIELDS: [TitleBlockField, string][] = [
  ["title", "Title"],
  ["date", "Date"],
  ["rev", "Revision"],
  ["company", "Company"],
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) => [`comment_${n}`, `Comment ${n}`] as [TitleBlockField, string]),
];

/** The page follows every change; there is nothing to save. */
export function openPageDialog(choices: SheetChoices, page: PageState, onChange: (page: PageState) => void) {
  const state = structuredClone(page);
  const shell = new DialogShell("sheet-page", "Preview Page", "Done", async () => true, "preview-page");
  shell.dialog.classList.add("sheet-page-dialog");
  shell.cancel.hidden = true;
  shell.dialog.addEventListener("close", () => shell.dialog.remove());
  const menuHost = h("div", { className: "tg-menu-host" });
  shell.dialog.append(menuHost);
  const menu = new PopupMenu(menuHost);
  const paper = h("button", { type: "button", className: "props-menu-btn", "aria-haspopup": "menu" });
  paper.dataset.control = "paper";
  const orientation = new Segmented("Orientation", [["landscape", "Landscape"], ["portrait", "Portrait"]], "landscape", (v) => {
    state.paper = { type: state.paper.type, portrait: v === "portrait" };
    changed();
  });
  const side = (which: "width" | "height", label: string) => {
    const e = new Entry(label, "length", 0);
    e.input.addEventListener("input", () => {
      const v = e.value();
      const mm = (v ?? 0) / NM;
      if (!("width" in state.paper)) return;
      const fits = v !== null && mm >= choices.minSize && mm <= choices.maxSize;
      shell.error.textContent = fits ? "" : `Enter a size from ${choices.minSize} to ${choices.maxSize} mm.`;
      if (!fits) return e.input.setAttribute("aria-invalid", "true");
      state.paper = { ...state.paper, [which]: mm };
      onChange(structuredClone(state));
    });
    return e;
  };
  const [width, height] = [side("width", "Width"), side("height", "Height")];
  const custom = h("div", { className: "page-custom" }, width.el, height.el);
  const sync = () => {
    const p = state.paper;
    paper.textContent = "width" in p ? "Custom" : paperName(p.type);
    paper.setAttribute("aria-label", `Paper: ${paper.textContent}`);
    orientation.el.hidden = "width" in p;
    custom.hidden = !("width" in p);
    if ("width" in p) {
      width.setValue(p.width * NM);
      height.setValue(p.height * NM);
    } else orientation.set(p.portrait ? "portrait" : "landscape");
  };
  const changed = () => {
    shell.error.textContent = "";
    sync();
    onChange(structuredClone(state));
  };
  paper.addEventListener("click", () => {
    const r = paper.getBoundingClientRect();
    const portrait = "portrait" in state.paper && state.paper.portrait;
    menu.open({
      at: { x: r.left, y: r.bottom },
      label: "Paper",
      returnFocus: paper,
      items: [
        ...choices.papers.map((p) => ({ id: p.type, label: paperName(p.type), key: `${+(portrait ? p.height : p.width).toFixed(1)} × ${+(portrait ? p.width : p.height).toFixed(1)} mm`, accel: "", icon: state.paper.type === p.type ? ("check" as const) : undefined })),
        "separator",
        { id: "User", label: "Custom Size", icon: state.paper.type === "User" ? "check" : undefined },
      ],
      onChoose: (type) => {
        const was = choices.papers.find((p) => p.type === state.paper.type) ?? choices.papers[0];
        if (type !== "User") state.paper = { type, portrait };
        else if (!("width" in state.paper)) state.paper = { type: "User", width: portrait ? was.height : was.width, height: portrait ? was.width : was.height };
        changed();
      },
    });
  });
  const fields = FIELDS.map(([field, label]) => {
    const input = h("input", { type: "text", autocomplete: "off", value: state.title_block[field] ?? "" });
    input.dataset.control = field;
    input.addEventListener("input", () => {
      state.title_block[field] = input.value;
      onChange(structuredClone(state));
    });
    return h("label", { className: "page-row sheet-page-field" }, h("span", { text: label }), input);
  });
  sync();
  shell.body.append(
    h("p", { className: "dlg-note", text: "Try the drawing sheet with a different paper size or title block. Nothing here is saved in the drawing sheet: each board or schematic has its own in Page Settings." }),
    h("div", { className: "page-row sheet-page-field" }, h("span", { "aria-hidden": "true", text: "Paper" }), paper, orientation.el),
    custom,
    h("div", { className: "sheet-page-fields" }, ...fields),
  );
  shell.open();
}
