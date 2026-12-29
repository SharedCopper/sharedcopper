// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's Convert to Outlines (DIALOG_CONVERT_IMAGE_TO_OUTLINES, common/dialogs): an image on a board, in a footprint, or
// on a sheet is traced where it is and becomes a group of filled shapes, one edit (core-harness/src/
// reference_image_properties.h, sch_images.h). KiCad previews on the canvas, under the dialog; here the preview is in it,
// as in Import Graphics.

import type { CoreClient } from "../client";
import type { EditResult, ImageOutlines } from "../protocol";
import { fieldset, row } from "./controls";
import { DialogShell } from "./dialog-shell";
import { ImageTrace, type TraceSettings } from "./image-trace";
import { PopupMenu } from "./menu";

export interface OutlinesDialogDeps {
  client: CoreClient;
  session: { edit(fn: () => Promise<EditResult & ImageOutlines>): Promise<EditResult & ImageOutlines> };
  status(text: string): void;
  /** The new group is selected. */
  select(kiids: string[]): unknown;
}

/** The dialog's choices, kept while the page is open, as KiCad keeps them. */
const kept: TraceSettings = { threshold: 0.5, invert: false };

export class OutlinesDialog {
  private readonly shell: DialogShell;
  private readonly menu: PopupMenu;
  private kiid = "";
  private layer: number | undefined;

  constructor(
    private readonly target: "board" | "schematic",
    private readonly deps: OutlinesDialogDeps,
  ) {
    // (A project's page has the board's and the schematic's)
    this.shell = new DialogShell(target === "schematic" ? "sch-image-outlines" : "image-outlines", "Convert to Outlines", "Convert", () => this.ok());
    this.shell.dialog.classList.add("text-props-dialog", "image-outlines-dialog");
    const menuHost = document.createElement("div");
    menuHost.className = "tg-menu-host";
    this.shell.dialog.append(menuHost);
    this.menu = new PopupMenu(menuHost);
  }

  async open(kiid: string) {
    const { client, status } = this.deps;
    const parts: HTMLElement[] = [];
    this.kiid = kiid;
    this.layer = undefined;
    if (this.target === "board") {
      const d = await client.request("sharedcopper.edit.v1.ReferenceImageProperties", { kiid });
      if (!d.ok) return status(d.error ?? "Couldn't open Convert to Outlines.");
      this.layer = d.controls.layer;
      parts.push(fieldset("Layer", row(this.layers(d.layers))));
    }
    const trace = new ImageTrace(
      kept,
      (s) =>
        this.target === "board" ? client.request("sharedcopper.edit.v1.ImagePreview", { kiid, ...s }) : client.request("sharedcopper.schedit.v1.ImagePreview", { kiid, ...s }),
      (err) => (this.shell.error.textContent = err.message),
    );
    const note = Object.assign(document.createElement("div"), { className: "dlg-note", textContent: "The shapes replace the image, in one group." });
    this.shell.body.replaceChildren(trace.el, ...parts, note);
    this.shell.open();
  }

  private layers(layers: { id: number; name: string }[]) {
    const name = () => layers.find((l) => l.id === this.layer)?.name ?? "";
    const b = Object.assign(document.createElement("button"), { type: "button", className: "props-menu-btn", textContent: name() });
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-label", `Layer: ${name()}`);
    b.dataset.control = "layer";
    b.addEventListener("click", () => {
      const r = b.getBoundingClientRect();
      this.menu.open({
        at: { x: r.left, y: r.bottom },
        label: "Layer",
        items: layers.map((l) => ({ id: String(l.id), label: l.name })),
        returnFocus: b,
        onChoose: (id) => {
          this.layer = Number(id);
          b.textContent = name();
          b.setAttribute("aria-label", `Layer: ${name()}`);
        },
      });
    });
    return b;
  }

  private async ok() {
    const { client, session, status, select } = this.deps;
    const request = { kiid: this.kiid, ...kept };
    const r = await session.edit(() =>
      this.target === "board"
        ? client.request("sharedcopper.edit.v1.ImageToOutlines", { ...request, layer: this.layer! })
        : client.request("sharedcopper.schedit.v1.ImageToOutlines", request),
    );
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "Couldn't convert the image.";
      return false;
    }
    await select(r.kiids ?? []);
    status([`Converted the image to ${r.count} ${r.count === 1 ? "shape" : "shapes"}.`, r.warnings].filter(Boolean).join(" "));
    return true;
  }
}
