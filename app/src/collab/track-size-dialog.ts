// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Custom Track/Via Size (Q while routing; DIALOG_TRACK_VIA_SIZE): a track width, a via diameter and a via
// hole the router uses in place of the board's pre-defined sizes until a pre-defined size or the net class is chosen
// again. The core checks them as KiCad's dialog does (at least 0.01 mm, PCB_VIA::ValidateViaParameters) and keeps
// them for the session: they are the router's, not the board's, so they make no op.

import type { RouterInfo } from "../protocol";
import { Entry } from "./controls";
import { DialogShell } from "./dialog-shell";
import type { RouteTool } from "./route";

export class TrackSizeDialog {
  private readonly shell: DialogShell;
  private readonly track = new Entry("Track width", "length", 0);
  private readonly via = new Entry("Via diameter", "length", 0);
  private readonly drill = new Entry("Via hole", "length", 0);

  constructor(
    private readonly route: RouteTool,
    private readonly status: (text: string) => void,
  ) {
    this.shell = new DialogShell("track-size", "Custom Track & Via Size", "OK", () => this.apply(), "track-via-sizes");
    this.shell.body.append(this.track.el, this.via.el, this.drill.el);
  }

  get shown() {
    return this.shell.dialog.open;
  }

  /** Opens with the router's custom sizes (pcbnew's dialog starts from them). */
  async open() {
    const info: RouterInfo = await this.route.refreshInfo();
    if (!info.ok) {
      this.status(info.error ?? "The router is not ready.");
      return;
    }
    this.track.setValue(info.custom.track);
    this.via.setValue(info.custom.via);
    this.drill.setValue(info.custom.drill);
    this.shell.open();
  }

  close() {
    this.shell.dialog.close("cancel");
  }

  private async apply() {
    const track = this.track.value();
    const via = this.via.value();
    const drill = this.drill.value();
    if (track === null || via === null || drill === null) {
      this.shell.error.textContent = "Enter a size in mm in each field.";
      return false;
    }
    const r = await this.route.configure({ custom: { track, via, drill } });
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "Could not apply the custom sizes.";
      return false;
    }
    this.status("Using custom track and via sizes.");
    return true;
  }
}
