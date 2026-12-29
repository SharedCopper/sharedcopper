// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A placed footprint's 3D models: the 3D Models page of KiCad's Footprint Properties, for the footprint on the board (its
// library's stays as it is). OK sends only what was changed, as one edit.

import type { CoreClient } from "../client";
import { DialogShell } from "../collab/dialog-shell";
import type { CollabSession } from "../collab/session";
import { Values } from "../collab/values";
import { FilesPage, same } from "../library/properties-parts";
import type { FootprintModelChanges } from "../protocol";
import type { ModelPlace } from "../view3d/model-source";
import { ModelsForm } from "./models-form";

export interface BoardModelsDeps {
  client: CoreClient;
  session: CollabSession;
  place: ModelPlace;
  status(text: string): void;
}

/** Show the 3D models of the footprint @a kiid, and change them if the board can be edited. */
export async function boardModels({ client, session, place, status }: BoardModelsDeps, kiid: string) {
  const p = await client.request("sharedcopper.board3d.v1.FootprintModels", { kiid });
  const c = structuredClone({ models: p.models, body: p.body, height: p.height });
  const what = p.reference || p.name;
  const editable = !session.readOnly;
  const values = new Values<"models">(() => form.changed());
  const files = new FilesPage(p.embedded, async (name) => (await client.request("sharedcopper.board3d.v1.FootprintFile", { kiid, name })).data, status);
  const form: ModelsForm = new ModelsForm(c, { client, kiid, name: p.name, values, files, place });

  const save = async () => {
    if (!editable) return true;
    const wrong = values.invalid();
    if (wrong) {
      shell.error.textContent = wrong.text;
      wrong.input.setAttribute("aria-invalid", "true");
      wrong.input.focus();
      return false;
    }
    // (KiCad drops an empty row too)
    const models = c.models.filter((m) => m.file.trim());
    const embedded = files.changes();
    const changes: FootprintModelChanges = { ...(same(models, p.models) ? {} : { models }), ...(same(c.body, p.body) ? {} : { body: c.body }), ...(embedded ? { embedded } : {}) };
    if (!Object.keys(changes).length) return true;
    const r = await session.edit(() => client.request("sharedcopper.edit.v1.FootprintModels", { kiid, changes }));
    if (r.ok) status(`Changed the 3D models of ${what}`);
    else shell.error.textContent = /[.!?]$/.test(r.error ?? "") ? r.error! : `${r.error}.`;
    return r.ok;
  };
  const shell: DialogShell = new DialogShell("board-models", `3D Models: ${what}`, editable ? "OK" : "Done", save, "footprint-models");
  shell.dialog.classList.add("board-models-dialog");
  shell.body.append(form.el);
  shell.body.addEventListener("input", (e) => {
    shell.error.textContent = "";
    (e.target as HTMLElement).removeAttribute("aria-invalid");
  });
  if (!editable) {
    shell.cancel.remove();
    for (const el of form.el.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button")) el.disabled = true;
  }
  shell.dialog.addEventListener("close", () => {
    form.stop();
    shell.dialog.remove();
  });
  shell.open();
  void form.start();
  return form;
}
