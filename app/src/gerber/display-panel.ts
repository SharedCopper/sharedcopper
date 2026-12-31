// SPDX-License-Identifier: AGPL-3.0-or-later
//
// How the Gerber viewer draws the layers: the ones beside the active one, opacity, what is filled, what clear items take
// away, D-codes, the canvas's background, and the unit of every length. All of it but the background is for this browser
// (doc.ts); the background is the board editor's setting (theme.ts).

import { Segmented, Slider, Switch } from "../collab/controls";
import type { CommandId } from "../keys/commands";
import { keyed } from "../keys/controls";
import { h } from "../pages/ui";
import type { CanvasThemeMode, ThemeController } from "../theme";
import type { GerberDoc } from "./doc";
import type { GerberOptions, GerberUnits } from "./types";

type OnOff = "fillFlashes" | "fillLines" | "fillRegions" | "showClear" | "dcodes" | "xor";

export class DisplayPanel {
  constructor(host: HTMLElement, doc: GerberDoc, themes: ThemeController, failed: (e: unknown) => void) {
    const set = (change: GerberOptions) => void doc.configure(change).catch(failed);
    const { options } = doc;

    const others = new Segmented<"normal" | "dimmed" | "hidden">(
      "Layers other than the active one",
      [
        ["normal", "Normal"],
        ["dimmed", "Dim"],
        ["hidden", "Hide"],
      ],
      options.inactive ?? "dimmed",
      (inactive) => set({ inactive }),
    );
    const opacity = new Slider("Opacity", options.opacity ?? 1, (v) => set({ opacity: v }));

    const switches = new Map<OnOff, Switch>();
    const onOff = (key: OnOff, label: string) => {
      const s = new Switch(label, !!options[key], (on) => set({ [key]: on }));
      s.el.dataset.option = key;
      keyed(s.el, `gbr.${key}`);
      switches.set(key, s);
      return s.el;
    };

    const background = new Segmented<CanvasThemeMode>(
      "Background",
      [
        ["dark", "Dark"],
        ["light", "Light"],
        ["system", "System"],
      ],
      themes.current.pcb,
      (pcb) => void themes.set({ pcb }).catch(failed),
    );
    themes.subscribe((_, prefs) => background.set(prefs.pcb));
    const colorThemes = document.createElement("button");
    colorThemes.type = "button";
    colorThemes.className = "popover-action";
    colorThemes.textContent = "Color Themes…";
    colorThemes.setAttribute("aria-haspopup", "dialog");
    colorThemes.addEventListener("click", () => void import("../theme-dialog").then((d) => d.openThemesDialog(themes)).catch(failed));

    const units = new Segmented<GerberUnits>(
      "Units",
      [
        ["mm", "mm"],
        ["in", "in"],
        ["mils", "mil"],
      ],
      doc.units,
      (u) => doc.setUnits(u),
    );

    const field = (label: string, control: HTMLElement, command: CommandId) => {
      control.classList.add("compact");
      const at = h("span", { className: "gv-field-label", "aria-hidden": "true", text: label });
      keyed(control, command, { at });
      return h("div", { className: "gv-field" }, at, control);
    };
    keyed(opacity.el, "gbr.opacityDown", {
      back: "gbr.opacityUp",
      at: opacity.el.querySelector<HTMLElement>(".slider-label")!,
      run: (down) => {
        opacity.set(Math.round(opacity.get() * 10 - down) / 10, true);
        return `${Math.round(opacity.get() * 100)}%`;
      },
    });
    host.append(
      field("Inactive layers", others.el, "gbr.inactiveLayers"),
      opacity.el,
      h("div", { className: "gv-switches" }, onOff("fillFlashes", "Fill pads"), onOff("fillLines", "Fill lines"), onOff("fillRegions", "Fill areas")),
      h("div", { className: "gv-switches" }, onOff("showClear", "Show cleared areas"), onOff("dcodes", "Show D-codes"), onOff("xor", "Cancel out overlaps (XOR)")),
      h("div", { className: "gv-rule" }),
      field("Background", background.el, "gbr.background"),
      colorThemes,
      field("Units", units.el, "gbr.units"),
    );

    doc.onChange((what) => {
      if (what !== "options") return;
      const o = doc.options;
      others.set(o.inactive ?? "dimmed");
      for (const [key, s] of switches) s.set(!!o[key]);
    });
  }
}
