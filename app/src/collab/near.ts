// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Placement suggester (plans/b10-placement-links.md): what goes next to what, as a value for a part's "Near" field
// (core-harness/src/decoupling.h), for the user to confirm. It reads the netlist: which pins share a net, and the names
// and types that the schematic's symbols gave them. Bypass capacitors have a suggester of their own (decoupling.ts).
//
// Only reasons that can be said in a few words. A suggestion that isn't clear is offered, not ticked.

import type { PlacementPad, PlacementPart } from "../protocol";

export type NearKind = "crystal" | "load" | "pin" | "switch" | "gate" | "protection" | "termination";

export interface NearSuggestion {
  part: PlacementPart;
  kind: NearKind;
  /** The field value: "U1:7". */
  value: string;
  clear: boolean;
  /** Why, for the person confirming. */
  detail: string;
  /** Against the field now: none yet, the same, or different. */
  status: "new" | "same" | "change";
}

/** References of parts that aren't a chip, however many pads they have. */
const NOT_CHIP = /^(J|P|CN|CON|USB|X|SW|S|TP|Q|D|LED|TVS|ESD|F|FB|L|R|RN|RV|VAR|C|K|BT|H|MH|Y|XTAL|JP|T|TR)\d/i;
const CRYSTAL = /^(Y|X|XTAL)\d/i;
const CONNECTOR = /^(J|P|CN|CON|USB|X)\d/i;
const TRANSISTOR = /^(Q|M|T|TR)\d/i;
const PROTECTOR = /^(D|TVS|ESD|RV|VAR)\d/i;
/** Values of parts that are only there to protect. */
const PROTECTS = /TVS|ESD|USBLC|PRTR|SP05|SP30|SRV05|TPD\d|SM[ABCF]J|SMF\d|P[46]KE|RCLAMP|VARISTOR/i;

/** Pins that want their own few parts close, by the names data sheets give them, and what those parts do there. */
const PINS: { names: RegExp; what: string; only?: RegExp }[] = [
  { names: /^(V?FB\d*|FB[A-Z+-]|V?ADJ|VSNS\d*|VSENSE\d*)$/, what: "feedback" },
  { names: /^(COMP\d*|ITH\d*|VC)$/, what: "compensation" },
  { names: /^(BOOT\d*|C?BOOT\d*|BST\d*|VBST\d*)$/, what: "bootstrap" },
  { names: /^(RT|CT|ROSC|FREQ|FSW|FSET)$/, what: "timing" },
  // (SS is a chip select too, which gets no capacitor)
  { names: /^(SS\d*|SST|CSS)$/, what: "soft start", only: /^C\d/i },
  { names: /^(ISET\d*|IREF|RSET|REXT|RBIAS|ILIM\d*|RILIM|OCSET|PROG)$/, what: "current setting" },
  { names: /^(V?REF[+P]?|AREF|VREFP|REFIN)$/, what: "reference" },
];
const SWITCH_PIN = /^(V?SW\d*|LX\d*|PH|PHASE\d*)$/;
const GATE_PIN = /^(G\d*|GATE\d*)$/;
const OSCILLATOR_PIN = /XT|OSC|XI|XO|XC/;

/** More pads than this on a net, and it isn't one that a pin has to itself. */
const FEW = 8;
/** Series termination, at the most. */
const TERMINATION_OHMS = 120;

/** "33", "33R", "22Ω", "4k7", "0R1", "100 Ohm 1%": ohms; null for anything else. */
export function parseResistance(value: string): number | null {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*(m|k|K|M|R|r|Ω|\u2126|[oO]hms?)?(\d+)?(?![\w.])/.exec(value);
  if (!m || (m[3] && /[.,]/.test(m[1]))) return null;
  const scale = !m[2] ? 1 : m[2] === "m" ? 1e-3 : /^k/i.test(m[2]) ? 1e3 : m[2] === "M" ? 1e6 : 1;
  return Number(m[1].replace(",", ".") + (m[3] ? `.${m[3]}` : "")) * scale;
}

/** The names in a pin's: "PA0/XTAL_IN" has two, and an overbar is no letter. */
const namesOf = (pad: PlacementPad) =>
  pad.function
    .replace(/~\{([^}]*)\}/g, "$1")
    .toUpperCase()
    .split(/[/,\s]+/)
    .filter(Boolean);

interface End {
  part: PlacementPart;
  pad: PlacementPad;
}

export function suggestNear(parts: PlacementPart[]): NearSuggestion[] {
  const nets = new Map<string, End[]>();
  for (const part of parts)
    for (const pad of part.pads) {
      const on = nets.get(pad.net);
      if (on) on.push({ part, pad });
      else nets.set(pad.net, [{ part, pad }]);
    }

  const isChip = (p: PlacementPart) => p.pads.length >= 3 && !NOT_CHIP.test(p.ref);
  const on = (net: string, which: (e: End) => boolean) => (nets.get(net) ?? []).filter(which);
  const chipsOn = (net: string) => on(net, (e) => isChip(e.part));
  /** A net with a few pins only, and no supply's: a pin's own, or a signal's. */
  const isSignal = (pad: PlacementPad) => {
    const all = nets.get(pad.net) ?? [];
    return !pad.ground && all.length <= FEW && !all.some((e) => /^power_/.test(e.pad.type));
  };
  /** The two ends of a part with two pads on two nets. */
  const ends = (p: PlacementPart): [PlacementPad, PlacementPad] | null =>
    p.pads.length === 2 && p.pads[0].net !== p.pads[1].net ? [p.pads[0], p.pads[1]] : null;
  /** The chips' pins on a net, or else behind one resistor on it. */
  const reach = (net: string) => {
    const direct = chipsOn(net);
    if (direct.length) return direct;
    return on(net, (e) => /^R\d/i.test(e.part.ref)).flatMap((r) => {
      const other = ends(r.part)?.find((p) => p.net !== net);
      return other && isSignal(other) ? chipsOn(other.net) : [];
    });
  };

  const out: NearSuggestion[] = [];
  const seen = new Set<PlacementPart>();
  const add = (part: PlacementPart, kind: NearKind, to: End, detail: string, clear = true) => {
    // (What it decouples is somebody's word that it isn't one of these)
    if (seen.has(part) || part.decouples) return;
    seen.add(part);
    const value = `${to.part.ref}:${to.pad.number}`;
    const now = part.near?.replace(/\s/g, "") ?? "";
    out.push({ part, kind, value, clear, detail, status: !now ? "new" : now === value ? "same" : "change" });
  };

  // A crystal, next to the chip on both of its nets
  const crystals = new Set<PlacementPart>();
  for (const part of parts) {
    if (!CRYSTAL.test(part.ref) || part.pads.length > 4) continue;
    const signals = part.pads.filter((p) => !p.ground);
    if (signals.length !== 2 || signals[0].net === signals[1].net || !signals.every(isSignal)) continue;
    const [a, b] = signals.map((p) => reach(p.net));
    const pin = a.find((e) => b.some((f) => f.part === e.part));
    if (!pin) continue;
    const other = b.find((f) => f.part === pin.part)!;
    // (X is a connector too, in some libraries)
    const sure = !CONNECTOR.test(part.ref) || /hz/i.test(part.value) || namesOf(pin.pad).some((n) => OSCILLATOR_PIN.test(n));
    if (sure) crystals.add(part);
    add(part, "crystal", pin, `on pins ${pin.pad.number} and ${other.pad.number} of ${pin.part.ref}`, sure);
  }

  for (const part of parts) {
    const pads = ends(part);
    const capacitor = /^C\d/i.test(part.ref);
    const resistor = /^R\d/i.test(part.ref);
    const inductor = /^L\d/i.test(part.ref);

    if (pads && (resistor || capacitor || inductor || /^(FB|D)\d/i.test(part.ref))) {
      const grounded = pads.some((p) => p.ground);
      for (const pad of pads) {
        if (pad.ground) continue;
        const crystal = capacitor && grounded ? on(pad.net, (e) => crystals.has(e.part))[0] : undefined;
        if (crystal) add(part, "load", crystal, `load capacitor for ${crystal.part.ref}`);
        const own = isSignal(pad);
        const gate = resistor && own ? on(pad.net, (e) => TRANSISTOR.test(e.part.ref) && namesOf(e.pad).some((n) => GATE_PIN.test(n)))[0] : undefined;
        if (gate) add(part, "gate", gate, `at the gate of ${gate.part.ref}`);
        const chips = chipsOn(pad.net);
        if (!own || new Set(chips.map((e) => e.part)).size !== 1) continue;
        for (const { names, what, only } of PINS) {
          // (A reference's capacitor to ground is a bypass capacitor)
          if ((only && !only.test(part.ref)) || (what === "reference" && capacitor && grounded)) continue;
          const pin = chips.find((e) => namesOf(e.pad).some((n) => names.test(n)));
          if (pin) add(part, "pin", pin, `${what} for ${pin.part.ref}`);
        }
        const node = inductor ? chips.find((e) => namesOf(e.pad).some((n) => SWITCH_PIN.test(n))) : undefined;
        if (node) add(part, "switch", node, `on the switching node of ${node.part.ref}`);
      }
    }

    // What sits between a connector's pins and ground, to protect what is behind them
    const suppressor = PROTECTS.test(part.value) || /^(TVS|ESD|RV|VAR)\d/i.test(part.ref);
    if ((PROTECTOR.test(part.ref) || (suppressor && !NOT_CHIP.test(part.ref))) && !/LED/i.test(part.value) && part.pads.some((p) => p.ground)) {
      const lines = part.pads.filter((p) => !p.ground);
      const at = lines.flatMap((p) => on(p.net, (e) => CONNECTOR.test(e.part.ref) && !crystals.has(e.part)));
      if (new Set(at.map((e) => e.part)).size === 1) add(part, "protection", at[0], `protects ${at[0].pad.net} at ${at[0].part.ref}`, suppressor);
    }

    // A small resistor right behind an output
    const ohms = resistor && pads ? parseResistance(part.value) : null;
    if (pads && ohms && ohms <= TERMINATION_OHMS && pads.every(isSignal)) {
      const drivers = pads.flatMap((p) => {
        const others = on(p.net, (e) => e.part !== part);
        return others.length === 1 && isChip(others[0].part) && /^(output|tri_state)/.test(others[0].pad.type) ? others : [];
      });
      if (drivers.length === 1) add(part, "termination", drivers[0], `in series with an output of ${drivers[0].part.ref}`);
    }
  }

  return out.sort((a, b) => a.part.ref.localeCompare(b.part.ref, undefined, { numeric: true }));
}
