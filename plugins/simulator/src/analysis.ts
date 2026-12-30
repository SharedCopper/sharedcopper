// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What to run, as the window has it and as SPICE writes it: ".tran 1u 10m". A command that has more in it than the window's
// fields (a parameter, an analysis that they don't know) stays as it was written.

export type Kind = "tran" | "ac" | "dc" | "op" | "noise" | "other";
export type Sweep = "dec" | "oct" | "lin";

/** The fields: null where nothing is typed. */
export interface Setup {
  kind: Kind;
  tran: { step: number | null; stop: number | null; from: number | null; most: number | null; initial: boolean };
  /** Points for each decade or octave, or in all. Also the frequencies of the noise. */
  ac: { sweep: Sweep; points: number | null; from: number | null; to: number | null };
  dc: { source: string; from: number | null; to: number | null; step: number | null; second: string; from2: number | null; to2: number | null; step2: number | null };
  /** From which node to which (or ground), and the source that it is worked out for. */
  noise: { output: string; reference: string; source: string };
  /** Any command, as it is written. */
  other: string;
  /** What else comes with the command, a line each: ".options method=gear". */
  more: string;
}

export const start = (): Setup => ({
  kind: "tran",
  tran: { step: 1e-6, stop: 1e-3, from: null, most: null, initial: false },
  ac: { sweep: "dec", points: 20, from: 1, to: 1e6 },
  dc: { source: "", from: 0, to: 5, step: 0.05, second: "", from2: null, to2: null, step2: null },
  noise: { output: "", reference: "", source: "" },
  other: "",
  more: "",
});

const SUFFIX: [string, number][] = [
  ["meg", 1e6],
  ["mil", 25.4e-6],
  ["t", 1e12],
  ["g", 1e9],
  ["k", 1e3],
  ["m", 1e-3],
  ["u", 1e-6],
  ["n", 1e-9],
  ["p", 1e-12],
  ["f", 1e-15],
];

/** SPICE's numbers: "10u", "1Meg", "5ms". null: it isn't one. */
export function parseNumber(text: string): number | null {
  const m = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)([a-z\u00b5\u03bc]*)$/i.exec(text);
  if (!m) return null;
  const letters = m[2].toLowerCase().replace(/^[\u00b5\u03bc]/, "u");
  const scale = SUFFIX.find(([s]) => letters.startsWith(s))?.[1] ?? 1;
  return Number((Number(m[1]) * scale).toPrecision(15));
}

const WRITTEN: [number, string][] = [
  [1e12, "T"],
  [1e9, "G"],
  [1e6, "Meg"],
  [1e3, "k"],
  [1, ""],
  [1e-3, "m"],
  [1e-6, "u"],
  [1e-9, "n"],
  [1e-12, "p"],
  [1e-15, "f"],
];

/** @a v as SPICE reads it. */
export function writeNumber(v: number): string {
  const size = Math.abs(v);
  const [scale, suffix] = WRITTEN.find(([s]) => size >= s * (1 - 1e-12)) ?? [1, ""];
  return `${Number((v / scale).toPrecision(12))}${suffix}`;
}

export const ANALYSIS = /^\.(tran|ac|dc|op|noise|sp|tf|pz|sens|disto|pss)\b/i;
/** What of a workbook's commands says what to record, and isn't the analysis's. */
export const KICAD = /^\.(kicad|save|probe)\b/i;

/** @a text, one or more commands, in the fields of @a s; false: there is no analysis in it. */
export function parse(text: string, s: Setup): boolean {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !KICAD.test(l));
  const at = lines.findIndex((l) => ANALYSIS.test(l));
  if (at < 0) return false;
  const command = lines[at];
  s.more = lines.filter((l, i) => i !== at && !ANALYSIS.test(l)).join("\n");
  s.kind = read(command, s) ?? "other";
  if (s.kind === "other") s.other = command;
  return true;
}

/** The kind of @a command, with its values in @a s; null: the fields can't hold it. */
function read(command: string, s: Setup): Kind | null {
  const [name, ...words] = command.split(/\s+/);
  /** The words from @a from on as numbers; null: one of them isn't. */
  const numbers = (from: number, to = words.length): number[] | null => {
    const all = words.slice(from, to).map(parseNumber);
    return all.includes(null) ? null : (all as number[]);
  };
  const frequencies = (from: number) => {
    const sweep = words[from]?.toLowerCase();
    const n = numbers(from + 1);
    if ((sweep !== "dec" && sweep !== "oct" && sweep !== "lin") || n?.length !== 3) return false;
    s.ac = { sweep, points: n[0], from: n[1], to: n[2] };
    return true;
  };
  switch (name.toLowerCase()) {
    case ".op":
      return words.length ? null : "op";
    case ".tran": {
      const initial = words.at(-1)?.toLowerCase() === "uic";
      const n = numbers(0, words.length - (initial ? 1 : 0));
      if (!n || n.length < 2 || n.length > 4) return null;
      s.tran = { step: n[0], stop: n[1], from: n[2] || null, most: n[3] ?? null, initial };
      return "tran";
    }
    case ".ac":
      return words.length === 4 && frequencies(0) ? "ac" : null;
    case ".dc": {
      const [first, second] = [numbers(1, 4), numbers(5)];
      if (first?.length !== 3 || (words.length !== 4 && !(words.length === 8 && second?.length === 3))) return null;
      s.dc = { source: words[0].toUpperCase(), from: first[0], to: first[1], step: first[2], second: words[4]?.toUpperCase() ?? "", from2: second?.[0] ?? null, to2: second?.[1] ?? null, step2: second?.[2] ?? null };
      return "dc";
    }
    case ".noise": {
      const m = /^\.noise\s+v\(\s*([^,\s)]+)\s*(?:,\s*([^\s)]+)\s*)?\)\s+(\S+)\s+(.*)$/i.exec(command);
      if (!m) return null;
      words.splice(0, words.length, ...m[4].split(/\s+/));
      if (words.length !== 4 || !frequencies(0)) return null;
      s.noise = { output: m[1], reference: m[2] ?? "", source: m[3].toUpperCase() };
      return "noise";
    }
  }
  return null;
}

/** What is wrong with a field, by its name there; empty: it can run. */
export function problems(s: Setup): Record<string, string> {
  const p: Record<string, string> = {};
  const above0 = (key: string, v: number | null) => {
    if (v === null) p[key] = "Required";
    else if (!(v > 0)) p[key] = "Must be greater than 0";
  };
  const { tran, ac, dc, noise } = s;
  if (s.kind === "tran") {
    above0("step", tran.step);
    above0("stop", tran.stop);
    if (tran.most !== null) above0("most", tran.most);
    if (tran.from !== null && (tran.from < 0 || (tran.stop !== null && tran.from >= tran.stop))) p.from = "Must be before the stop time";
  }
  if (s.kind === "ac" || s.kind === "noise") {
    if (ac.points === null || !(ac.points >= 1)) p.points = "Must be 1 or more";
    above0("from", ac.from);
    above0("to", ac.to);
    if (!p.from && !p.to && ac.to! < ac.from!) p.to = "Must be greater than From";
  }
  if (s.kind === "dc") {
    const sweep = (from: number | null, to: number | null, step: number | null, n: string) => {
      if (from === null) p[`from${n}`] = "Required";
      if (to === null) p[`to${n}`] = "Required";
      if (!step) p[`step${n}`] = "Required";
    };
    if (!dc.source) p.source = "Required";
    sweep(dc.from, dc.to, dc.step, "");
    if (dc.second) sweep(dc.from2, dc.to2, dc.step2, "2");
  }
  if (s.kind === "noise") {
    if (!noise.output) p.output = "Required";
    if (!noise.source) p.source = "Required";
  }
  if (s.kind === "other" && !ANALYSIS.test(s.other.trim())) p.other = "Must be an analysis, such as .tf V(out) V1";
  return p;
}

/** The step of a sweep, the way that it goes. */
const toward = (from: number, to: number, step: number) => (to < from ? -Math.abs(step) : Math.abs(step));

/** @a s, which has no problems, as SPICE's command (and what comes with it). */
export function write(s: Setup): string {
  const n = writeNumber;
  const { tran, ac, dc, noise } = s;
  const frequencies = () => `${ac.sweep} ${Math.round(ac.points!)} ${n(ac.from!)} ${n(ac.to!)}`;
  const command = {
    op: () => ".op",
    tran: () => {
      const rest = tran.most !== null ? ` ${n(tran.from ?? 0)} ${n(tran.most)}` : tran.from ? ` ${n(tran.from)}` : "";
      return `.tran ${n(tran.step!)} ${n(tran.stop!)}${rest}${tran.initial ? " uic" : ""}`;
    },
    ac: () => `.ac ${frequencies()}`,
    dc: () => {
      // (The first one is the x axis, the second one gives a curve for each of its values)
      const second = dc.second ? ` ${dc.second} ${n(dc.from2!)} ${n(dc.to2!)} ${n(toward(dc.from2!, dc.to2!, dc.step2!))}` : "";
      return `.dc ${dc.source} ${n(dc.from!)} ${n(dc.to!)} ${n(toward(dc.from!, dc.to!, dc.step!))}${second}`;
    },
    noise: () => `.noise v(${noise.output}${noise.reference ? `,${noise.reference}` : ""}) ${noise.source} ${frequencies()}`,
    other: () => s.other.trim(),
  }[s.kind]();
  return s.more ? `${command}\n${s.more}` : command;
}

/** Something to begin with for a circuit that says nothing about it: some periods of its first source, or else its
 *  operating point. */
export function guess(netlist: string, s: Setup) {
  const args = (name: string) => {
    const m = new RegExp(`^[vi]\\S*\\s.*\\b${name}\\s*\\(\\s*([^)]*)`, "im").exec(netlist);
    return m?.[1].trim().split(/[\s,]+/).map(parseNumber);
  };
  const sine = args("sin");
  const pulse = args("pulse");
  const period = sine?.[2] ? 1 / sine[2] : (pulse?.[6] ?? null);
  if (period) {
    const stop = Number((5 * period).toPrecision(3));
    s.kind = "tran";
    s.tran = { ...start().tran, stop, step: Number((stop / 1000).toPrecision(3)) };
  } else s.kind = /^[vi]\S*\s.*\b(exp|pwl|sffm|am)\s*\(/im.test(netlist) ? "tran" : /^[vi]\S*\s.*\bac\s+[1-9.]/im.test(netlist) ? "ac" : "op";
}
