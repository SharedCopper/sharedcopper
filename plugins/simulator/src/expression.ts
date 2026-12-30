// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Signals of one's own, and measurements, as KiCad writes them, in the sheets' names: "V(/out)-V(/in)", "RMS P(R15)",
// "WHEN V(/out)=2.5 RISE=1". ngspice gets them in its own names.

import type { Kind } from "./analysis";
import type { Measure, Signal } from "./signals";

/** What SPICE's letters after V, I, or P make of a value: VDB(out). */
const FORMS: Record<string, (v: string) => string> = {
  "": (v) => v,
  DB: (v) => `db(${v})`,
  M: (v) => `mag(${v})`,
  P: (v) => `(ph(${v})*180/pi)`,
  R: (v) => `real(${v})`,
  I: (v) => `imag(${v})`,
};

/** A signal in a text. */
interface Token {
  signal: Signal;
  form: string;
  /** It is as it was typed. */
  text: string;
}
export type Part = string | Token;

const inner = (s: string) => s.slice(2, -1).toLowerCase();

/** @a written with its signals found, of @a signals: by the names that KiCad gives them, or as the window shows them. */
export function parts(written: string, signals: Signal[]): Part[] {
  const out: Part[] = [];
  // (KiCad has the power of R1 as "R1:power", too)
  const text = written.replace(/[\r\n]+/g, " ").replace(/(?<![\w"])(\w+):power\b/gi, "P($1)");
  let from = 0;
  const re = /(?<![\w"])([VIP])(DB|M|P|R|I)?\(/gi;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const [open, letter, form = ""] = m;
    const start = m.index + open.length;
    const rest = text.slice(start).toLowerCase();
    const of = signals.filter((s) => s.id[0] === letter.toUpperCase() && s.id[1] === "(" && !s.own);
    const find = (within: string, whole: boolean) => {
      // (KiCad's own name for one comes before the same one that the window has for another)
      const names = of.flatMap((signal) => [signal.id, signal.label].map((s, i) => ({ signal, name: inner(s), whole: !i })));
      return names.filter(({ name }) => (whole ? within === name : within.startsWith(`${name})`))).sort((a, b) => b.name.length - a.name.length || Number(b.whole) - Number(a.whole))[0];
    };
    const one = find(rest, false);
    // (A voltage between two nets)
    const two = !one && letter.toUpperCase() === "V" ? /^([^,()]+),([^,()]+)\)/.exec(rest) : null;
    const [a, b] = two ? [find(two[1].trim(), true), find(two[2].trim(), true)] : [];
    if (!one && !(a && b)) continue;
    const length = one ? one.name.length + 1 : two![0].length;
    out.push(text.slice(from, m.index));
    const token = (signal: Signal): Token => ({ signal, form: form.toUpperCase(), text: text.slice(m!.index, start + length) });
    if (one) out.push(token(one.signal));
    else if (form) continue;
    else out.push("(", token(a!.signal), "-", token(b!.signal), ")");
    from = re.lastIndex = start + length;
  }
  out.push(text.slice(from));
  return out.filter((p) => p !== "");
}

/** @a all as KiCad writes it: with the names that it gives the signals. */
export const stored = (all: Part[]) => all.map((p) => (typeof p === "string" ? p : `${p.signal.id[0]}${p.form}${p.signal.id.slice(1)}`)).join("").trim();
/** @a all to read, with the names of the window. */
export const labelled = (all: Part[]) => all.map((p) => (typeof p === "string" ? p : `${p.signal.label[0]}${p.form}${p.signal.label.slice(1)}`)).join("").trim();

/** @a text, SPICE's commands, with the nodes of the netlist where it has names of nets: ".tf V(out) V1". */
export const withNodes = (text: string, signals: Signal[]) =>
  text
    .split("\n")
    .map((line) =>
      parts(line, signals)
        .map((p) => (typeof p === "string" ? p : p.signal.measure === "V" ? `V${p.form}(${p.signal.names[0]})` : p.text))
        .join(""),
    )
    .join("\n");

const UNKNOWN = /(?<![\w"])[VIP](?:DB|M|P|R|I)?\([^()]*\)/i;

/** What is wrong with @a all as a signal, before anything has run; "": nothing that can be seen. */
export function fault(all: Part[]): string {
  const unknown = all.map((p) => typeof p === "string" && UNKNOWN.exec(p)?.[0]).find(Boolean);
  if (unknown) return `The circuit has no ${unknown}`;
  return all.some((p) => typeof p !== "string") ? "" : "Name a signal of the circuit, such as V(out)";
}

/** What @a all is a measure of, as far as one can say. */
export function measureOf(all: Part[]): Measure {
  const tokens = all.filter((p) => typeof p !== "string");
  const between = all.filter((p) => typeof p === "string").join(" ");
  if (!tokens.length || tokens.some((t) => t.form) || /[a-z]\w*\s*\(|\/|\^/i.test(between)) return "other";
  const kinds = new Set(tokens.map((t) => t.signal.measure));
  const products = all.filter((p, i) => typeof p === "string" && /^[\s()]*\*[\s()]*$/.test(p) && typeof all[i - 1] === "object" && typeof all[i + 1] === "object").length;
  if (products) return kinds.size === 2 && kinds.has("V") && kinds.has("I") && tokens.length === 2 * products ? "P" : "other";
  return kinds.size === 1 ? [...kinds][0] : "other";
}

const GROUND = /^(0|gnd)$/i;
const quoted = (name: string) => (name.startsWith("@") ? name : `"${name}"`);

/** @a s in ngspice's names, of those in @a vectors (lower case); null: it isn't there. */
function vectorOf(s: Signal, vectors: ReadonlySet<string>): string | null {
  const get = (names: string[], voltage = false) => {
    const name = names.find((n) => vectors.has(n.replace(/^-/, "")));
    if (name === undefined) return null;
    const v = quoted(name.replace(/^-/, ""));
    return name.startsWith("-") ? `(-${v})` : voltage ? `v(${v})` : v;
  };
  if (!s.pins) return get(s.names, s.measure === "V");
  const terms: string[] = [];
  for (const p of s.pins) {
    if (GROUND.test(p.node)) continue;
    const [v, i] = [get([p.node], true), get(p.names)];
    if (!v || !i) return null;
    terms.push(`${v}*${i}`);
  }
  return terms.length ? `(${terms.join("+")})` : null;
}

/** @a all as ngspice computes it. It throws where that can't be, and says why. */
export function toSpice(all: Part[], vectors: ReadonlySet<string>): string {
  return all
    .map((p) => {
      if (typeof p !== "string") {
        const v = vectorOf(p.signal, vectors);
        if (!v) throw new Error(`${p.text} isn't in these results`);
        return FORMS[p.form](v);
      }
      const unknown = UNKNOWN.exec(p);
      if (unknown) throw new Error(`The circuit has no ${unknown[0]}`);
      return p;
    })
    .join("");
}

/** The measurements that take one signal, and what they are called (@a across: "Time", or what else the results are over). */
export const functions = (across: string): { value: string; label: string }[] => [
  { value: "MAX", label: "Maximum" },
  { value: "MIN", label: "Minimum" },
  { value: "PP", label: "Peak-to-peak" },
  { value: "AVG", label: "Average" },
  { value: "RMS", label: "RMS" },
  { value: "MAX_AT", label: `${across} of maximum` },
  { value: "MIN_AT", label: `${across} of minimum` },
  { value: "INTEG", label: "Integral" },
];
const FUNCTION = /^(MAX|MIN|PP|AVG|RMS|MAX_AT|MIN_AT|INTEG)$/;
/** "RMS P(R15) from=1m to=2m": what, of what, and where. */
const FORM = /^\s*(\w+)\s+(.*?)((?:\s+(?:from|to|at|td)\s*=.*)?)$/i;

/** @a expr, a workbook's measurement, to read: "RMS of P(R15)". */
export function measureLabel(expr: string, signals: Signal[], across: string): string {
  const m = FORM.exec(expr);
  const f = functions(across).find((o) => o.value === m?.[1].toUpperCase());
  if (!m || !f) return labelled(parts(expr, signals));
  // (Decibels are in its unit)
  const of = parts(m[2], signals).map((p) => (typeof p !== "string" && p.form === "DB" ? { ...p, form: "" } : p));
  const [from, to] = ["from", "to"].map((w) => new RegExp(`\\b${w}\\s*=\\s*(\\S+)`, "i").exec(m[3])?.[1]);
  return `${f.label} of ${labelled(of)}${from ? `, from ${from}` : ""}${to ? `${from ? "" : ","} to ${to}` : ""}`;
}

const UNIT: Partial<Record<Measure, string>> = { V: "V", I: "A", P: "W" };

export interface Measuring {
  /** What to compute first, by the vector that it goes into. */
  lets: [vector: string, expression: string][];
  /** ngspice's command, which wants "meas <analysis> <name>" before it. */
  command: string;
  unit?: string;
}

/** How ngspice measures @a expr, a KiCad workbook's, in the results of a @a kind over @a scale. @a name makes the names of vectors. */
export function measuring(expr: string, signals: Signal[], vectors: ReadonlySet<string>, kind: Kind, scale: string, name: () => string): Measuring {
  const lets: Measuring["lets"] = [];
  const vector = (all: Part[]) => {
    const n = name();
    lets.push([n, toSpice(all, vectors)]);
    return n;
  };
  const m = FORM.exec(expr);
  if (!m) throw new Error("A measurement has a function and a signal, such as MAX V(out)");
  const f = m[1].toUpperCase();
  const across = scale === "time" ? "s" : scale === "frequency" ? "Hz" : /^v/i.test(scale) ? "V" : /^i/i.test(scale) ? "A" : /^r/i.test(scale) ? "Ω" : /^temp/i.test(scale) ? "°C" : undefined;
  const unitOf = (all: Part[]) => {
    const one = all.length === 1 && typeof all[0] !== "string" ? all[0] : null;
    if (one?.form === "DB") return "dB";
    if (one?.form === "P") return "°";
    return UNIT[one ? one.signal.measure : measureOf(all)];
  };
  // (Of an AC sweep's numbers, which are complex, the size)
  const sized = (all: Part[]) => (kind === "ac" && all.some((p) => typeof p !== "string" && !p.form) ? ["mag(", ...all, ")"] : all);
  if (FUNCTION.test(f)) {
    const all = parts(m[2], signals);
    if (fault(all)) throw new Error(fault(all));
    const v = vector(sized(all));
    const unit = unitOf(all);
    return { lets, command: `${f} ${v}${m[3]}`, unit: f.endsWith("_AT") ? across : f === "INTEG" ? (unit === "W" && across === "s" ? "J" : unit && across ? `${unit}·${across}` : undefined) : unit };
  }
  // WHEN, FIND, TRIG, and the like: each signal by a vector of its own
  const all = parts(expr, signals);
  const command = all.map((p) => (typeof p === "string" ? toSpice([p], vectors) : vector(sized([p])))).join("");
  const first = all.find((p) => typeof p !== "string");
  return { lets, command: command.trim(), unit: /^(FIND|DERIV)$/.test(f) ? (f === "FIND" && first ? unitOf([first]) : undefined) : across };
}
