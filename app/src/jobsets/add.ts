// SPDX-License-Identifier: AGPL-3.0-or-later
//
// "Add to Jobset" in the export dialogs: what the dialog would export now, with its options, becomes a job of one of the
// project's jobsets (dialog.ts, loaded then). Only on the page of a project that whoever is here may change.

import { PopupMenu } from "../collab/menu";
import { icon } from "../icons";
import type { ExportRequest, JobsetsDialog } from "./dialog";

let jobsets: (() => Promise<JobsetsDialog>) | null = null;
const buttons = new Set<HTMLButtonElement>();

/** The page has a project whose jobsets can be added to. */
export function offerJobsets(open: () => Promise<JobsetsDialog>) {
  jobsets = open;
  for (const b of buttons) b.hidden = false;
}

/** The button of a dialog that says what happens in @a status. @a request: what it would export now, or why that can't be a
 *  job. */
export function addToJobsetButton(request: () => ExportRequest | string, status: HTMLElement): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "add-to-jobset";
  button.hidden = !jobsets;
  button.append(icon("plus"), "Add to Jobset");
  buttons.add(button);
  const add = async (dialog: JobsetsDialog, wanted: ExportRequest, at: number) => {
    try {
      const name = await dialog.add(wanted, at);
      const show = document.createElement("button");
      show.type = "button";
      show.className = "link-btn";
      show.textContent = "Open Jobsets";
      show.addEventListener("click", () => {
        button.closest("dialog")?.close("cancel");
        void dialog.open();
      });
      status.replaceChildren(`Added to jobset ${name}. `, show);
    } catch (e) {
      status.textContent = `Couldn't add the job: ${(e as Error).message}`;
    }
  };
  button.addEventListener("click", async () => {
    const wanted = request();
    if (typeof wanted === "string") {
      status.textContent = wanted;
      return;
    }
    button.disabled = true;
    status.textContent = "Adding…";
    try {
      const dialog = await jobsets!();
      const names = await dialog.jobsets();
      if (names.length < 2) return await add(dialog, wanted, 0);
      status.textContent = "";
      const { left, top } = button.getBoundingClientRect();
      new PopupMenu(button.closest<HTMLElement>("dialog") ?? document.body).open({
        at: { x: left, y: top - 4 },
        above: true,
        label: "Add to Jobset",
        items: [...names.map((label, i) => ({ id: String(i), label })), "separator", { id: String(names.length), label: "New Jobset" }],
        onChoose: (id) => void add(dialog, wanted, Number(id)),
      });
    } catch (e) {
      status.textContent = `Couldn't add the job: ${(e as Error).message}`;
    } finally {
      button.disabled = false;
    }
  });
  return button;
}
