// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pin plans of chips whose pins the autorouter swapped (plans/pin-planner.md step 3): the core moves the nets on the
// schematic, and what the plan says of them (the symbol's field and its pins' functions) follows here, because only the
// page knows chips. In the same edit as the swap, so one undo takes both back.

import { PINS_FIELD } from "../../../chips/field.ts";
import { type Draft, follow, fromAlternates, readDraft, type Subject } from "../../../chips/plan.ts";
import type { CoreClient } from "../client";
import type { AutorouteSwapped, CapturedOp } from "./protocol";

interface Planned {
  subject: Subject;
  draft: Draft;
  /** The symbol has a plan, not only KiCad's functions on its pins. */
  field: boolean;
}

/** Before a swap: the chips of @a swapped that say what their pins are for. */
export async function plansOf(core: CoreClient, swapped: AutorouteSwapped[]): Promise<Map<string, Planned>> {
  const out = new Map<string, Planned>();
  const refs = new Set(swapped.map((s) => s.part));
  if (!refs.size) return out;
  const { parts } = await core.request("sharedcopper.sch.v1.Parts", {});
  const { chipOf } = await import("../../../chips/modules/index.ts");
  for (const p of parts) {
    if (!refs.has(p.ref)) continue;
    const is = (await chipOf(p.value)) ?? (await chipOf(p.symbol));
    if (!is) continue;
    const r = await core.request("sharedcopper.sch.v1.PartPins", { ref: p.ref, field: PINS_FIELD });
    if (!r.ok) continue;
    const subject: Subject = { ...is, pins: r.pins };
    const draft = r.field ? readDraft(subject, r.field).draft : fromAlternates(subject);
    if (draft.uses.length) out.set(p.ref, { subject, draft, field: !!r.field });
  }
  return out;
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
