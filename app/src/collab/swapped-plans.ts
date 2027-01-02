// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pin plans of chips and the autorouter (plans/pin-planner.md steps 3 and 4), here because only the page knows chips.
// Before a run: where the router may put the nets on a chip, so that it makes only swaps the chip can do. After one: the
// core moves the nets on the schematic, and what the plan says of them (the symbol's field and its pins' functions)
// follows, in the same edit as the swap, so one undo takes both back.

import { PINS_FIELD } from "../../../chips/field.ts";
import { type Draft, follow, forRouter, fromAlternates, readDraft, type Subject, subjectOf } from "../../../chips/plan.ts";
import type { ChipModules } from "../chip-modules";
import type { CoreClient } from "../client";
import type { AutorouteSwap, AutorouteSwapped, CapturedOp } from "./protocol";

interface Planned {
  subject: Subject;
  draft: Draft;
  /** The symbol has a plan, not only KiCad's functions on its pins. */
  field: boolean;
  /** Why the chip's symbol can't be changed, or "". */
  problem: string;
}

/** The chips that say what their pins are for: of the parts @a refs, or all. @a chips: the project's own modules. */
async function plansOn(core: CoreClient, chips: ChipModules | null, refs?: Set<string>): Promise<Map<string, Planned>> {
  const out = new Map<string, Planned>();
  if (refs && !refs.size) return out;
  const { parts } = await core.request("sharedcopper.sch.v1.Parts", {});
  const [{ chipFor }, own] = await Promise.all([import("../../../chips/modules/index.ts"), chips?.load()]);
  for (const p of parts) {
    if (refs && !refs.has(p.ref)) continue;
    const is = await chipFor(p, own);
    if (!is) continue;
    const r = await core.request("sharedcopper.sch.v1.PartPins", { ref: p.ref, field: PINS_FIELD });
    if (!r.ok) continue;
    const subject = subjectOf(is, r.pins);
    const draft = r.field ? readDraft(subject, r.field).draft : fromAlternates(subject);
    if (draft.uses.length) out.set(p.ref, { subject, draft, field: !!r.field, problem: r.problem });
  }
  return out;
}

/** Before a swap: the chips of @a swapped that say what their pins are for. */
export const plansOf = (core: CoreClient, chips: ChipModules | null, swapped: AutorouteSwapped[]) => plansOn(core, chips, new Set(swapped.map((s) => s.part)));

/**
 * What a router may swap, @a fields being what the schematic's Swap fields allow. On a chip with a plan that is only what
 * the chip can do, and signals that may move go anywhere they can.
 */
export async function plannedSwaps(core: CoreClient, own: ChipModules | null, fields: AutorouteSwap[]): Promise<{ swaps: AutorouteSwap[]; notes: string[] }> {
  const planned: AutorouteSwap[] = [];
  const notes: string[] = [];
  const chips = await plansOn(core, own);
  const inPlan = (s: AutorouteSwap) => s.kind === "pins" && chips.has(s.part);
  for (const [ref, { subject, draft, problem }] of chips) {
    const may = forRouter(subject, draft, fields.filter((s) => s.part === ref && inPlan(s)).map((s) => s.units.flat()));
    if (!may) continue;
    if (problem) notes.push(`Skipped swaps on ${ref}: ${problem}`);
    else if ("reasons" in may) notes.push(`Skipped swaps on ${ref}: its pin plan doesn't fit. ${may.reasons.join(" ").replace(/\.?$/, ".")} Fix it in the Pin Planner`);
    else planned.push({ name: `${ref} pin plan`, part: ref, kind: "pins", units: may.pins.map((p) => [p]), uses: may.uses });
  }
  const others = fields.filter((s) => !inPlan(s));
  if (!planned.length) return { swaps: others, notes };
  const r = await core.request("sharedcopper.project.v1.Swaps", { swaps: planned });
  if (!r.ok) throw new Error(r.error ?? "the pin plans could not be checked");
  return { swaps: [...others, ...(r.swaps ?? [])], notes: [...notes, ...(r.notes ?? [])] };
}

/** One group of what two did, the second right after the first. */
export function joined(first: CapturedOp[], second: CapturedOp[]): CapturedOp[] {
  const out = [...first];
  for (const op of second) {
    const i = out.findIndex((o) => o.kiid === op.kiid && o.kind === "modify" && op.kind === "modify");
    if (i < 0) out.push(op);
    else
      out[i] = {
        ...out[i],
        after: op.after,
        props: [...new Set([...(out[i].props ?? []), ...(op.props ?? [])])],
        complete: !!out[i].complete && !!op.complete,
      };
  }
  return out;
}

/** After it: the plans follow. What that changed on the schematic, and what to say about it. */
export async function followPlans(core: CoreClient, plans: Map<string, Planned>, swapped: AutorouteSwapped[]): Promise<{ ops: CapturedOp[]; notes: string[] }> {
  let ops: CapturedOp[] = [];
  const notes: string[] = [];
  for (const [ref, { subject, draft, field }] of plans) {
    const moves = new Map(swapped.filter((s) => s.part === ref).flatMap((s) => s.moves.flatMap((m) => m.from.map((pin, i) => [pin, m.to[i]] as const))));
    if (!draft.uses.some((u) => u.signals.some((s) => s.at?.some((pin) => (moves.get(pin) ?? pin) !== pin)))) continue;
    let fits: boolean;
    try {
      const now = await core.request("sharedcopper.sch.v1.PartPins", { ref, field: PINS_FIELD });
      if (!now.ok) throw new Error(now.error);
      const plan = follow(subject, draft, now.pins, moves);
      const text = field ? plan.field : "";
      const r = await core.request("sharedcopper.schedit.v1.PlanPins", { ref, moves: [], alts: plan.alts, field: { name: PINS_FIELD, text } });
      if (!r.ok) throw new Error(r.error ?? "rejected");
      ops = joined(ops, r.ops);
      fits = !plan.reasons.length;
    } catch (e) {
      // (The swap itself stands)
      notes.push(`Couldn't update ${ref}'s pin plan after the swap (${e instanceof Error ? e.message : e}): check it in the Pin Planner`);
      continue;
    }
    if (!fits) notes.push(`${ref}'s pin plan no longer fits after the swap: undo the autoroute, or fix the plan in the Pin Planner`);
    else notes.push(`${ref}'s pins moved, so its firmware has to change: see Firmware in the Pin Planner`);
  }
  return { ops, notes };
}
