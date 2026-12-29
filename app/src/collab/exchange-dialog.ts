// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Change Footprint dialog (pcbnew's Edit > Change Footprints), powered by KiCad's own exchange
// code in the core (sharedcopper.edit.v1.ExchangeFootprints): the footprint chooser, and which
// footprints get the one chosen: a single footprint, every footprint sharing its library ID or its
// value, or the selected ones, in one collaborative undoable commit.

import type { CoreClient } from "../client";
import type { LibraryPages } from "../libraries";
import type { FootprintExchangeRequest, FootprintExchangeResult, ItemInfo } from "../protocol";
import { Segmented, Switch } from "./controls";
import { FootprintChooser } from "./footprint-chooser";
import type { FootprintLibrary } from "./footprints";
import type { CollabSession } from "./session";

export interface ExchangeDialogDeps {
  client: CoreClient;
  session: CollabSession;
  fplib: FootprintLibrary;
  pages(): LibraryPages;
  status(text: string): void;
}

type Scope = "single" | "libId" | "value";

export class ChangeFootprintDialog {
  private readonly chooser: FootprintChooser;
  private readonly keepText = new Switch("Keep the text's layers, sizes, and positions", true);
  private readonly matchPads = new Switch("Line up with the old pads", true);

  constructor(private readonly deps: ExchangeDialogDeps) {
    this.chooser = new FootprintChooser(deps.fplib, deps.pages, "fp-exchange-dialog", "fpx");
    this.chooser.options.append(this.keepText.el, this.matchPads.el);
  }

  async open(target: ItemInfo | ItemInfo[]) {
    const { client, status } = this.deps;
    const several = Array.isArray(target);
    let current = "";
    let scope: Segmented<Scope> | null = null;
    if (several) this.chooser.top.replaceChildren();
    else {
      const { id } = await client.request("sharedcopper.edit.v1.FootprintLibId", { kiid: target.kiid });
      current = id ? `${id.lib}:${id.name}` : "";
      const options: [Scope, string][] = [["single", `Only ${target.reference || "this one"}`]];
      if (current) options.push(["libId", `All ${id!.name}`]);
      if (target.value) options.push(["value", `All with value ${target.value}`]);
      scope = new Segmented<Scope>("Change", options, "single");
      scope.el.classList.add("compact", "wrap");
      this.chooser.top.replaceChildren(scope.el);
    }
    try {
      const f = await this.chooser.choose({
        title: several ? `Change ${target.length} Footprints` : "Change Footprint",
        ok: "Change",
        value: current,
      });
      if (f) await this.apply(target, `${f.lib}:${f.name}`, scope?.get() ?? "single", current);
    } catch (e) {
      status(e instanceof Error ? e.message : String(e));
    }
  }

  private async apply(target: ItemInfo | ItemInfo[], libId: string, scope: Scope, current: string) {
    const { client, session, fplib, status } = this.deps;
    const keepText = this.keepText.get();
    const options = {
      matchPadPositions: this.matchPads.get(),
      resetFabricationAttrs: true,
      resetClearanceOverrides: true,
      reset3DModels: true,
      resetTransform: true,
      removeExtraTexts: false,
      resetTextLayers: !keepText,
      resetTextEffects: !keepText,
      resetTextPositions: !keepText,
      resetTextContent: !keepText,
    };
    let req: FootprintExchangeRequest;
    if (Array.isArray(target)) req = { mode: "change", options, exchanges: target.map((fp) => ({ kiid: fp.kiid, libId })) };
    else if (scope === "libId") req = { mode: "change", options, match: { by: "libId", current }, libId };
    else if (scope === "value") req = { mode: "change", options, match: { by: "value", spec: target.value! }, libId };
    else req = { mode: "change", options, exchanges: [{ kiid: target.kiid, libId }] };

    status(`Changing footprint to ${libId}…`);
    await fplib.ensure(libId.slice(0, libId.indexOf(":")));
    const r = (await session.edit(() => client.request("sharedcopper.edit.v1.ExchangeFootprints", req))) as FootprintExchangeResult;
    if (!r.ok) return status(`Change footprint failed: ${r.error}`);
    const changed = r.results?.filter((x) => x.updated).length ?? r.ops.length;
    status(changed ? `Changed ${changed} footprint${changed === 1 ? "" : "s"} to ${libId}` : `No footprints needed changing for ${libId}`);
  }
}
