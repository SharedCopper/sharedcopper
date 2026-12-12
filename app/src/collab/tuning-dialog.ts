// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Length Tuning Settings (DIALOG_TUNING_PATTERN_PROPERTIES, Ctrl+L while a tuning tool runs): the
// target length (or skew, for Tune Skew) as minimum, optimum and maximum, the meanders' spacing and
// amplitudes, their corners, single-sided meanders, and whether these targets override the board's length
// and skew rules. Its OK applies to the pattern being placed and the next ones (the tool's stored defaults),
// as pcbnew's does. With a rule's target and the rules not overridden, the dialog shows the rule's target
// and keeps it.

import type { PcbTuningRange, PcbTuningSettings, PcbTuningState } from "../protocol";
import { Entry, fieldset, row, Segmented, Switch } from "./controls";
import { DialogShell } from "./dialog-shell";
import type { PcbDrawingTool } from "./drawing";

export class TuningSettingsDialog {
  private readonly shell: DialogShell;
  private readonly targetGroup: HTMLFieldSetElement;
  private readonly targetLegend: HTMLLegendElement;
  private readonly min: Entry;
  private readonly opt: Entry;
  private readonly max: Entry;
  private readonly unconstrained: Switch;
  private readonly spacing: Entry;
  private readonly minAmplitude: Entry;
  private readonly maxAmplitude: Entry;
  private readonly corners: Segmented<"round" | "chamfer">;
  private readonly radius: Entry;
  private readonly singleSided: Switch;
  private readonly override: Switch;
  private readonly note: HTMLDivElement;
  private skew = false;

  constructor(
    private readonly drawing: PcbDrawingTool,
    private readonly status: (text: string) => void,
  ) {
    this.shell = new DialogShell("tuning-settings-dialog", "Length Tuning Settings", "OK", () => this.apply(), "tuning");
    this.min = new Entry("Minimum", "length", 0);
    this.opt = new Entry("Optimum", "length", 0);
    this.max = new Entry("Maximum", "length", 0);
    this.unconstrained = new Switch("No target (as many meanders as fit)", false, (on) => this.syncTarget(on));
    this.targetGroup = fieldset("Target length", row(this.min.el, this.opt.el, this.max.el), this.unconstrained.el);
    this.targetLegend = this.targetGroup.querySelector("legend")!;
    this.spacing = new Entry("Minimum spacing", "length", 0);
    this.minAmplitude = new Entry("Minimum amplitude", "length", 0);
    this.maxAmplitude = new Entry("Maximum amplitude", "length", 0);
    this.corners = new Segmented("Corners", [["round", "Rounded"], ["chamfer", "Chamfered"]], "round", (v) => (this.radius.disabled = v !== "round"));
    this.radius = new Entry("Radius", "number", 100, { unit: "%" });
    this.singleSided = new Switch("Single-sided", false);
    this.override = new Switch("Override custom rules", false);
    this.note = document.createElement("div");
    this.note.className = "dlg-note";
    this.shell.body.append(
      this.targetGroup,
      this.override.el,
      fieldset("Meanders", row(this.spacing.el), row(this.minAmplitude.el, this.maxAmplitude.el), this.corners.el, this.radius.el, this.singleSided.el),
      this.note,
    );
  }

  get dialog() {
    return this.shell.dialog;
  }

  /** Ctrl+L while a tuning tool runs: the tool's settings as its dialog shows them. */
  open(tuning: PcbTuningState | undefined) {
    const s = tuning?.settings;
    if (!s) {
      this.status("Start a length tuning tool first (7, 8 or 9)");
      return;
    }
    this.skew = tuning.mode === "skew";
    this.targetLegend.textContent = this.skew ? "Target skew" : "Target length";
    const target = this.skew ? s.targetSkew : s.targetLength;
    this.unconstrained.set(!target);
    if (target) {
      this.min.setValue(target.min);
      this.opt.setValue(target.opt);
      this.max.setValue(target.max);
    }
    this.syncTarget(!target);
    this.spacing.setValue(s.spacing);
    this.minAmplitude.setValue(s.minAmplitude);
    this.maxAmplitude.setValue(s.maxAmplitude);
    this.corners.set(s.cornerStyle);
    this.radius.setValue(s.cornerRadius);
    this.radius.disabled = s.cornerStyle !== "round";
    this.singleSided.set(s.singleSided);
    this.override.set(s.overrideRules);
    this.note.textContent = [
      tuning.ruleTarget ? "The target comes from the board's rules: it applies unless Override custom rules is on." : "",
      s.timeDomain ? "The board tunes in the time domain: the lengths here are its spatial targets." : "",
    ]
      .filter(Boolean)
      .join(" ");
    this.note.hidden = !this.note.textContent;
    this.shell.open();
  }

  private syncTarget(unconstrained: boolean) {
    for (const e of [this.min, this.opt, this.max]) e.disabled = unconstrained;
  }

  private async apply() {
    let target: PcbTuningRange | null = null;
    if (!this.unconstrained.get()) {
      const [min, opt, max] = [this.min.value(), this.opt.value(), this.max.value()];
      if (min === null || opt === null || max === null) {
        this.shell.error.textContent = "Enter the target's lengths (in mm, or with a unit: mil, in)";
        return false;
      }
      if (min < 0 || min > opt || opt > max) {
        this.shell.error.textContent = "The target needs minimum ≤ optimum ≤ maximum";
        return false;
      }
      target = { min, opt, max };
    }
    const [spacing, minAmplitude, maxAmplitude, radius] = [this.spacing.value(), this.minAmplitude.value(), this.maxAmplitude.value(), this.radius.value()];
    if (spacing === null || minAmplitude === null || maxAmplitude === null || radius === null || spacing < 0 || minAmplitude < 0 || radius < 0 || radius > 100) {
      this.shell.error.textContent = "Enter the spacing and amplitudes as lengths, the radius as 0 to 100 %";
      return false;
    }
    if (maxAmplitude < minAmplitude) {
      this.shell.error.textContent = "The maximum amplitude is below the minimum";
      return false;
    }
    const settings: Partial<Omit<PcbTuningSettings, "timeDomain">> = {
      [this.skew ? "targetSkew" : "targetLength"]: target,
      spacing,
      minAmplitude,
      maxAmplitude,
      cornerStyle: this.corners.get(),
      cornerRadius: Math.round(radius),
      singleSided: this.singleSided.get(),
      overrideRules: this.override.get(),
    };
    const r = await this.drawing.tuningSettings(settings);
    if (!r.ok) {
      this.shell.error.textContent = r.error ?? "The settings were refused";
      return false;
    }
    return true;
  }
}
