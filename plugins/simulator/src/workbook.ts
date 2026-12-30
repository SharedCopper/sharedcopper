// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's workbooks (.wbk, JSON; SIMULATOR_FRAME_UI::SaveWorkbook()): the analyses that a project runs, each with the
// signals and the measurements that it shows, and the signals of one's own. What a workbook has beyond that, KiCad's
// colors, legends, and cursors, stays as it was.

import { ANALYSIS, KICAD } from "./analysis";
import type { Measure } from "./signals";

export interface Measurement {
  /** "RMS P(R15)" */
  expr: string;
  /** KiCad's: digits, SI prefix or "~", and unit: "3~W". */
  format?: string;
}

export interface Analysis {
  /** Its SPICE commands, a line each. */
  command: string;
  /** The signals, by KiCad's names. */
  shown: string[];
  measures: Measurement[];
  /** Which of the workbook's tabs it is. */
  tab?: number;
}

export interface Workbook {
  analyses: Analysis[];
  /** The signals of one's own. */
  own: string[];
}

interface Trace {
  signal?: string;
  trace_type?: number;
  color?: string;
}
interface Tab {
  analysis?: string;
  commands?: string[];
  traces?: Trace[];
  measurements?: Measurement[];
}
interface File {
  version?: number;
  tabs?: Tab[];
  user_defined_signals?: string[];
}

/** (An AC sweep has two curves of a signal) */
const PART = / \((gain|phase|amplitude)\)$/;
const texts = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const all = <T>(v: T[] | undefined) => (Array.isArray(v) ? v.filter((x) => typeof x === "object" && x !== null) : []);

const parse = (text: string): File | null => {
  try {
    const file = JSON.parse(text) as File;
    return Array.isArray(file?.tabs) ? file : null;
  } catch {
    return null;
  }
};

/** The commands of a tab that aren't about what to record. (An empty tab has none, and a Fourier transform no analysis) */
const commands = (t: Tab) => texts(t.commands).filter((c) => !KICAD.test(c));
const isAnalysis = (t: Tab) => commands(t).some((c) => ANALYSIS.test(c));

export function readWorkbook(text: string): Workbook | null {
  const file = parse(text);
  if (!file) return null;
  const analyses = all(file.tabs).flatMap((t, tab): Analysis[] => {
    if (!isAnalysis(t)) return [];
    return [
      {
        command: commands(t).join("\n"),
        shown: [...new Set(all(t.traces).flatMap((o) => (typeof o.signal === "string" ? [o.signal.replace(PART, "")] : [])))],
        measures: all(t.measurements).filter((m) => typeof m.expr === "string" && m.expr.trim()),
        tab,
      },
    ];
  });
  return { analyses, own: texts(file.user_defined_signals) };
}

/** KiCad's numbers for what a curve is (SIM_TRACE_TYPE). */
const TYPE = { V: 0x1, I: 0x2, P: 0x10, noise: 0x1, other: 0x1 } as const;
const AXIS: Record<string, number> = { TRAN: 0x100, AC: 0x400, NOISE: 0x400, DC: 0x800 };
const GAIN = 0x8;
const PHASE = 0x4;

const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;

export interface Saved extends Analysis {
  signals: { id: string; measure: Measure; color: string }[];
  /** The currents can be recorded: the circuit has no digital parts. */
  currents: boolean;
}

/** @a was, a workbook or "", with @a analyses in it. */
export function writeWorkbook(was: string, analyses: Saved[], own: string[]): string {
  const file = parse(was) ?? {};
  const before = all(file.tabs);
  const tabs = analyses.map((a): Tab => {
    const old = a.tab === undefined ? undefined : before[a.tab];
    const analysis = /^\s*\.(\w+)/m.exec(a.command)?.[1].toUpperCase() ?? "";
    const axis = AXIS[analysis] ?? AXIS.TRAN;
    const record = texts(old?.commands).filter((c) => KICAD.test(c));
    const traces = a.signals.flatMap(({ id, measure, color }): Trace[] => {
      const there = old?.analysis === analysis ? all(old.traces).filter((t) => t.signal?.replace(PART, "") === id) : [];
      if (there.length) return there;
      const curve = (signal: string, type: number): Trace => ({ color: rgb(color), signal, trace_type: axis | TYPE[measure] | type });
      return analysis === "AC" ? [curve(`${id} (gain)`, GAIN), curve(`${id} (phase)`, PHASE)] : [curve(id, 0)];
    });
    return {
      dottedSecondary: true,
      showGrid: true,
      margins: { top: 30, right: 70, bottom: 45, left: 70 },
      ...old,
      analysis,
      commands: [a.command, ...(record.length ? record : [".kicad adjustpaths", ".save all", ...(a.currents ? [".probe alli", ".probe allp"] : [])])],
      traces,
      measurements: a.measures.map(({ expr, format }) => ({ expr, format: format ?? "3~" })),
    } as Tab;
  });
  return `${JSON.stringify({ last_sch_text_sim_command: "", ...file, tabs: [...tabs, ...before.filter((t) => !isAnalysis(t))], user_defined_signals: own, version: file.version ?? 6 }, null, 2)}\n`;
}
