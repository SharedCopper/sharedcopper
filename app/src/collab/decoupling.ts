// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Decoupling suggester: from the schematic, which part each bypass capacitor belongs to, as a value
// for its "Decouples" field (core-harness/src/decoupling.h), for the user to confirm. The board says
// which parts share the capacitor's supply net (sharedcopper.board.v1.DecouplingCandidates); the schematic
// says which of them it was drawn with. Signals, strongest first:
//
// 1. a box drawn around the capacitor (rectangle, text box, rule area) holding one candidate;
// 2. the sheet: one candidate on the capacitor's sheet;
// 3. distance from the capacitor's supply pin to each candidate's pins on that net, when it is near
//    one (capacitors drawn as a bank away from every part say nothing: offered, not ticked).
//
// Integrated circuits (references U, IC, VR, REG) are preferred; parts that are rarely decoupled
// themselves (connectors, switches, transistors, test points, other passives) only count when no
// other candidate is on the sheet.
//
// Small capacitors (below 1 µF) also get a pin ("U1:7") when they were drawn at one supply pin of the
// part: close to it and clearly closer to it than to its other supply pins, and no other capacitor
// closer to the same pin. Otherwise the board matches them to pins by distance.

import type { DecouplingCap } from "../protocol";
import { area, inside, type Point, type SchPage, type SchSymbol } from "./schematic";

/** How close (mm) a small capacitor's pin must be to a part's pin to be drawn "at" it. */
export const PIN_NEAR_MM = 10.16;
/** How much farther the runner-up must be for a choice to count as clear. */
export const CLEAR_RATIO = 1.5;
/** Beyond this (mm) a capacitor was not drawn with any part: a bank of them, say. */
export const NEAR_MM = 40;

/** References of integrated circuits, which bypass capacitors usually belong to. */
const INTEGRATED = /^(U|IC|VR|REG)\d/i;
/** References of parts that a bypass capacitor rarely belongs to. */
const NOT_DECOUPLED = /^(J|P|CN|CON|X|SW|S|TP|Q|D|LED|F|FB|L|R|RN|K|BT|H|MH|Y|JP)\d/i;

export type SuggestionReason = "box" | "sheet" | "nearest";

export interface Suggestion {
  cap: DecouplingCap;
  part: string;
  pad: string | null;
  /** The field value: "U1" or "U1:7". */
  value: string;
  reason: SuggestionReason;
  /** False for a close call between two parts: shown, not ticked by default. */
  clear: boolean;
  /** What decided it, for the person confirming. */
  detail: string;
  /** Against the field now: none yet, the same, or different. */
  status: "new" | "same" | "change";
  /** With a pad: how far (mm) the capacitor was drawn from that pin. */
  pinDistance: number | null;
}

export interface Skipped {
  cap: DecouplingCap;
  why: string;
}

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const mm = (d: number) => `${d < 10 ? d.toFixed(1) : d.toFixed(0)} mm`;

interface Placed {
  page: SchPage;
  symbols: SchSymbol[];
}

/** Every page a reference is drawn on, with its units there. */
function placements(pages: SchPage[]): Map<string, Placed[]> {
  const out = new Map<string, Placed[]>();
  for (const page of pages) {
    const here = new Map<string, SchSymbol[]>();
    for (const s of page.symbols) here.set(s.ref, [...(here.get(s.ref) ?? []), s]);
    for (const [ref, symbols] of here) out.set(ref, [...(out.get(ref) ?? []), { page, symbols }]);
  }
  return out;
}

/** The points of a part to measure to: its pins on the supply net, else its units' positions. */
function supplyPoints(symbols: SchSymbol[], pads: string[]): { number: string | null; at: Point }[] {
  const pins = symbols.flatMap((s) => s.pins.filter((p) => pads.includes(p.number)).map((p) => ({ number: p.number, at: p.at })));
  return pins.length ? pins : symbols.map((s) => ({ number: null, at: s.at }));
}

export function suggestDecoupling(caps: DecouplingCap[], pages: SchPage[]): { suggestions: Suggestion[]; skipped: Skipped[] } {
  const where = placements(pages);
  const suggestions: Suggestion[] = [];
  const skipped: Skipped[] = [];

  for (const cap of caps) {
    const placed = where.get(cap.ref);
    if (!placed?.length) {
      skipped.push({ cap, why: "not in these schematics" });
      continue;
    }
    const { page, symbols } = placed[0];
    const capSym = symbols[0];
    const capPin = capSym.pins.find((p) => p.number === cap.supplyPad)?.at ?? capSym.at;

    // The candidates drawn on the capacitor's page
    let onPage = cap.candidates
      .map((c) => ({ c, symbols: page.symbols.filter((s) => s.ref === c.ref) }))
      .filter((x) => x.symbols.length);
    if (!onPage.length) {
      skipped.push({ cap, why: `${cap.candidates.map((c) => c.ref).join(", ")} not on its sheet` });
      continue;
    }
    const ics = onPage.filter((x) => INTEGRATED.test(x.c.ref));
    const likely = onPage.filter((x) => !NOT_DECOUPLED.test(x.c.ref));
    if (ics.length) onPage = ics;
    else if (likely.length) onPage = likely;

    let reason: SuggestionReason | null = null;
    let detail = "";

    // 1. The smallest box around the capacitor that holds a candidate
    const boxes = page.boxes.filter((b) => inside(b, capSym.at)).sort((a, b) => area(a) - area(b));
    for (const box of boxes) {
      const inBox = onPage.filter((x) => x.symbols.some((s) => inside(box, s.at)));
      if (!inBox.length) continue;
      onPage = inBox;
      if (inBox.length === 1) {
        reason = "box";
        detail = `drawn in a box with ${inBox[0].c.ref}`;
      }
      break;
    }

    // 2. The only candidate on its sheet
    if (!reason && onPage.length === 1 && cap.candidates.length > 1) {
      reason = "sheet";
      detail = `the only candidate on its sheet (${cap.candidates.length} parts on ${cap.supplyNet})`;
    }

    // 3. Distance to each candidate's supply pins
    const ranked = onPage
      .map((x) => {
        const points = supplyPoints(x.symbols, x.c.pads);
        const nearest = points.reduce((best, p) => (dist(p.at, capPin) < dist(best.at, capPin) ? p : best));
        return { ...x, points, d: dist(nearest.at, capPin) };
      })
      .sort((a, b) => a.d - b.d);
    const best = ranked[0];
    const runnerUp = ranked[1];
    let clear = true;
    if (!reason) {
      reason = onPage.length === 1 ? "sheet" : "nearest";
      clear = (!runnerUp || runnerUp.d >= CLEAR_RATIO * best.d) && (onPage.length === 1 || best.d <= NEAR_MM);
      detail =
        onPage.length === 1
          ? `the only part on ${cap.supplyNet} on its sheet`
          : `${mm(best.d)} from ${best.c.ref}${runnerUp ? `, ${mm(runnerUp.d)} from ${runnerUp.c.ref}` : ""}` +
            (best.d > NEAR_MM ? " (drawn away from every part)" : "");
    }

    // A small capacitor drawn at one supply pin of the part gets that pin
    let pad: string | null = null;
    let pinDistance: number | null = null;
    if (cap.small && best.c.pads.length > 1) {
      const byPin = new Map<string, number>();
      for (const p of best.points) {
        if (p.number === null) continue;
        const d = dist(p.at, capPin);
        byPin.set(p.number, Math.min(byPin.get(p.number) ?? Infinity, d));
      }
      const pins = [...byPin].sort((a, b) => a[1] - b[1]);
      if (pins.length && pins[0][1] <= PIN_NEAR_MM && (pins.length < 2 || pins[1][1] >= CLEAR_RATIO * pins[0][1])) {
        pad = pins[0][0];
        pinDistance = pins[0][1];
        detail += `; at pin ${pad} (${mm(pins[0][1])})`;
      }
    }

    const value = pad ? `${best.c.ref}:${pad}` : best.c.ref;
    const now = cap.claim?.trim() ?? "";
    suggestions.push({
      cap,
      part: best.c.ref,
      pad,
      value,
      reason,
      clear,
      detail,
      status: !now ? "new" : now === value ? "same" : "change",
      pinDistance,
    });
  }

  // One pin, one small capacitor: the closest keeps it, the others fall back to the part
  const byPin = new Map<string, Suggestion[]>();
  for (const s of suggestions) if (s.pad) byPin.set(`${s.part}:${s.pad}`, [...(byPin.get(`${s.part}:${s.pad}`) ?? []), s]);
  for (const group of byPin.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => (a.pinDistance ?? Infinity) - (b.pinDistance ?? Infinity));
    for (const s of group.slice(1)) {
      s.detail = s.detail.replace(/; at pin [^;]*$/, `; pin ${s.pad} taken by ${group[0].cap.ref}`);
      s.pad = null;
      s.pinDistance = null;
      s.value = s.part;
      const now = s.cap.claim?.trim() ?? "";
      s.status = !now ? "new" : now === s.value ? "same" : "change";
    }
  }

  return { suggestions, skipped };
}
