// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A board's design variants (core-harness/src/board_variants.h): the panel (schematic/variants-panel.ts, which a project's
// two documents share), and what the exports offer of them. A board alone has its own variants; a project's come from its
// schematic with Update PCB from Schematic.

import type { CoreClient } from "../client";
import { VariantsPanel, type VariantsDeps } from "../schematic/variants-panel";
import { fieldset } from "./controls";
import type { CollabSession } from "./session";
import { variantPicker } from "./variant-picker";

export function boardVariantsPanel(client: CoreClient, session: CollabSession, board: string, host: HTMLElement, on: Pick<VariantsDeps, "onCurrent" | "update">): VariantsPanel {
  const panel = new VariantsPanel(
    {
      id: "board-variants",
      help: "boardVariants",
      session,
      list: () => client.request("sharedcopper.boardvariant.v1.List", {}),
      show: (name) => client.request("sharedcopper.boardvariant.v1.SetCurrent", { name }),
      change: (request) => client.request("sharedcopper.boardvariant.v1.Edit", request),
      design: board,
      ...on,
    },
    host,
  );
  session.onProjectFile(() => void panel.refresh());
  return panel;
}

/** What a board's exports are of: the variant shown when their dialog opens, or another one chosen there. */
export class ExportVariant {
  name = "";

  /** @a changed: another one was chosen. */
  constructor(
    private readonly panel: () => VariantsPanel | null,
    private readonly changed?: () => void,
  ) {}

  /** The dialog opens. */
  reset() {
    this.name = this.panel()?.state.current ?? "";
  }

  /** The choice, for a board with variants. */
  field(host: HTMLElement): HTMLElement[] {
    const variants = this.panel()?.state.variants ?? [];
    if (!variants.length) return [];
    const picker = variantPicker("Design variant", variants, this.name, (name) => {
      this.name = name;
      this.changed?.();
    }, { host });
    picker.dataset.option = "variant";
    return [fieldset("Design Variant", picker)];
  }
}
