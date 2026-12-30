// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The simulator's window: the analyses that a project has, what each one runs, Run and Stop, the signals, the measurements,
// and the charts (simulator.ts does the work).

import { bar, button, chart, choice, columns, entry, FREQUENCY, group, list, number, plugin, progress, results, slider, split, text, toggle, type App, type ChartView, type Items, type NumberView, type Panel, type Shown as Value, type Unit } from "@sharedcopper/plugin";
import { schematic, Symbol as SchSymbol, type Circuit, type Layer, type LayerShape, type PartOf, type Picked, type PickOptions, type Schematic } from "@sharedcopper/plugin/design";
import { problems, start, write as command, type Kind, type Setup, type Sweep } from "./analysis";
import { fault, functions, labelled, measureLabel, measureOf, parts, stored, withNodes } from "./expression";
import { amount, byName, signalAt, values, type Measure, type Signal } from "./signals";
import { ModelEditor } from "./model";
import { analysesOf, Common, Simulator, type Kept, type Run } from "./simulator";
import { steps, type Series } from "./tuning";
import { writeWorkbook, type Saved } from "./workbook";

const TIME: Unit[] = [
  { label: "s", scale: 1 },
  { label: "ms", scale: 1e-3 },
  { label: "µs", scale: 1e-6 },
  { label: "ns", scale: 1e-9 },
  { label: "ps", scale: 1e-12 },
];
const HERTZ = [...FREQUENCY].reverse();
const KINDS: { value: Kind; label: string }[] = [
  { value: "tran", label: "Transient" },
  { value: "ac", label: "AC sweep" },
  { value: "dc", label: "DC sweep" },
  { value: "op", label: "Operating point" },
  { value: "noise", label: "Noise" },
  { value: "other", label: "Custom command" },
];
const SWEEPS: { value: Sweep; label: string }[] = [
  { value: "dec", label: "per decade" },
  { value: "oct", label: "per octave" },
  { value: "lin", label: "total (linear)" },
];
const MEASURES: Record<Measure, { group: string; axis: string; unit?: string }> = {
  V: { group: "Voltages", axis: "Voltage", unit: "V" },
  I: { group: "Currents", axis: "Current", unit: "A" },
  P: { group: "Power", axis: "Power", unit: "W" },
  noise: { group: "Noise", axis: "Noise", unit: "V/√Hz" },
  other: { group: "Other", axis: "Value" },
};
const SERIES: { value: Series; label: string }[] = [
  { value: "any", label: "Any" },
  { value: "E12", label: "E12" },
  { value: "E24", label: "E24" },
  { value: "E96", label: "E96" },
];
/** These show all that they have. */
const BARE: Kind[] = ["op", "noise"];
/** @a run gave a value for each of its signals, and no curves. */
const bare = (run: Run) => run.setup.kind === "op" || (run.setup.kind === "other" && run.points === 1);
const KEEP_MS = 500;
/** On the sheets. */
const COLORS = { V: "#257de0", I: "#f47230" } as const;
/** The page's colors for the first signals, for KiCad's charts. */
const PALETTE = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
/** The measurement that is typed. */
const TYPED = "SPICE";
/** The unit that suits @a v best, of @a units (the largest first). */
const unitFor = (v: number | null, units: Unit[]) => [...units].sort((a, b) => b.scale - a.scale).find((u) => v !== null && Math.abs(v) >= u.scale * 0.9999)?.label;

/** What the window has of its own. */
interface Look {
  /** The fields that few need. */
  more: boolean;
  log: boolean;
  /** The operating point is on the sheets, too. */
  sheets: boolean;
  series: Series;
  /** The measurements are open: what would be measured of what. */
  measuring: boolean;
  what: string;
  of: string;
  typed: string;
  /** A signal of one's own is being typed, and what is wrong with it. */
  adding: boolean;
  text: string;
  wrong: string;
}

/** What a browser keeps. */
interface Browser {
  /** The person's own, where they aren't the project's; `base`: what the project had then. */
  tabs?: Kept[];
  own?: string[];
  base?: string;
  at?: number;
  tuned?: string[];
  series?: Series;
}

/** @a tabs and @a own to compare: the same text for what is saved as the same. */
const snapshot = (tabs: Kept[], own: string[]) =>
  JSON.stringify([tabs.map(({ setup, shown, measures }) => [Object.keys(problems(setup)).length ? setup : command(setup), [...shown].sort(), measures.map((m) => m.expr)]), own]);

/** What the analyses are called: by their kinds, and by what else they differ in. */
function tabNames(tabs: Simulator[]): string[] {
  const kind = (s: Setup) => (s.kind === "other" ? s.other.split(/\s/)[0] || "Other" : KINDS.find((k) => k.value === s.kind)!.label);
  const more = ({ kind, tran, ac, dc }: Setup) =>
    ({ tran: tran.stop === null ? "" : amount(tran.stop, "s"), ac: ac.to === null ? "" : `to ${amount(ac.to, "Hz")}`, noise: ac.to === null ? "" : `to ${amount(ac.to, "Hz")}`, dc: dc.source, op: "", other: "" })[kind];
  const twice = (names: string[], i: number) => names.some((n, j) => j !== i && n === names[i]);
  const short = tabs.map((t) => kind(t.setup));
  const long = short.map((n, i) => (twice(short, i) ? `${n} ${more(tabs[i].setup)}`.trim() : n));
  return long.map((n, i) => (twice(long, i) ? `${n} (${long.slice(0, i + 1).filter((o) => o === n).length})` : n));
}

/** What @a sim sweeps or takes as its input, where nobody has said yet: the circuit's first source. */
function firstSource(sim: Simulator) {
  const source = sim.circuit?.items.find((i) => /^[vi]/i.test(i.name))?.name.toUpperCase() ?? "";
  for (const of of [sim.setup.dc, sim.setup.noise]) of.source ||= source;
}

/** The fields of the analysis. */
function fields(sim: Simulator, look: Look, changed: () => void): Items {
  const s: Setup = sim.setup;
  const wrong = problems(s);
  const field = <K extends string>(of: Record<K, number | null>, key: K, label: string, more: Partial<NumberView> = {}, name: string = key) =>
    number({
      id: `${s.kind}.${name}`,
      label,
      value: of[key],
      problem: wrong[name],
      ...more,
      onChange: (v) => {
        (of as Record<string, number | null>)[key] = v;
        changed();
      },
    });
  const time = (v: number | null) => ({ units: TIME, unit: unitFor(v, TIME) });
  const more = button({ id: "more", label: "More", pressed: look.more, onPress: () => (look.more = !look.more) });
  const sources = (kinds: RegExp) => sim.circuit?.items.filter((i) => kinds.test(i.name)).map((i) => ({ value: i.name.toUpperCase(), label: i.reference })) ?? [];
  const pick = (id: string, label: string, value: string, options: { value: string; label: string }[], set: (v: string) => void) =>
    choice({
      id,
      label,
      value,
      options: options.some((o) => o.value === value) ? options : [{ value, label: value || "Choose…" }, ...options],
      onChange: (v) => {
        set(v);
        changed();
      },
    });
  const nets = () => (sim.circuit?.nets ?? []).filter((n) => !/^unconnected-/i.test(n.name)).map((n) => ({ value: n.node, label: n.name.replace(/^\//, "") }));
  const { tran, ac, dc, noise } = s;
  const frequencies: Items = [
    field(ac, "from", "From", { units: HERTZ, unit: unitFor(ac.from, HERTZ) }),
    field(ac, "to", "To", { units: HERTZ, unit: unitFor(ac.to, HERTZ) }),
    field(ac, "points", "Points"),
    choice({
      id: "sweep",
      label: "Spacing of the points",
      quiet: true,
      value: ac.sweep,
      options: SWEEPS,
      onChange: (v) => {
        ac.sweep = v;
        changed();
      },
    }),
  ];
  const swept = (source: string): Partial<NumberView> => {
    const unit = { V: "V", I: "A", R: "Ω", T: "°C" }[source[0]];
    return unit ? { units: [{ label: unit, scale: 1 }] } : {};
  };
  switch (s.kind) {
    case "tran":
      return [
        field(tran, "stop", "Stop time", time(tran.stop)),
        field(tran, "step", "Step", time(tran.step)),
        look.more && field(tran, "from", "Record from", { ...time(tran.from), unit: unitFor(tran.from, TIME) ?? "ms" }),
        look.more && field(tran, "most", "Maximum step", { ...time(tran.most), unit: unitFor(tran.most, TIME) ?? "µs" }),
        look.more &&
          toggle({
            id: "initial",
            label: "Start from initial conditions",
            value: tran.initial,
            onChange: (on) => {
              tran.initial = on;
              changed();
            },
          }),
        more,
      ];
    case "ac":
      return frequencies;
    case "dc": {
      const options = [...sources(/^[vir]/i), { value: "TEMP", label: "Temperature" }];
      return [
        pick("source", "Source", dc.source, options, (v) => (dc.source = v)),
        field(dc, "from", "From", swept(dc.source)),
        field(dc, "to", "To", swept(dc.source)),
        field(dc, "step", "Step", swept(dc.source)),
        (look.more || !!dc.second) && pick("second", "For each", dc.second, [{ value: "", label: "None" }, ...options.filter((o) => o.value !== dc.source)], (v) => (dc.second = v)),
        !!dc.second && field(dc, "from2", "From", swept(dc.second)),
        !!dc.second && field(dc, "to2", "To", swept(dc.second)),
        !!dc.second && field(dc, "step2", "Step", swept(dc.second)),
        more,
      ];
    }
    case "op":
      return [];
    case "noise":
      return [pick("output", "Output net", noise.output, nets(), (v) => (noise.output = v)), pick("source", "Input source", noise.source, sources(/^[vi]/i), (v) => (noise.source = v)), ...frequencies];
    case "other":
      return [
        entry({
          id: "other",
          label: "Command",
          value: s.other,
          placeholder: ".tf V(out) V1",
          problem: s.other ? wrong.other : undefined,
          onChange: (v) => {
            s.other = v;
            changed();
          },
        }),
      ];
  }
}

/** The charts of @a run: one for each kind of quantity. */
function charts(sim: Simulator, run: Run): Pick<ChartView, "x" | "charts"> {
  const { kind, tran, ac, dc } = run.setup;
  // (What the sheets' values give stays behind what the turned ones do)
  const all = [run, sim.before].flatMap((of) => (of ? sim.visible(of).map((s) => ({ ...s, of })) : []));
  const shown = all.filter((s) => s.of === run);
  const line = (part: string) => ({ signal, slot, of }: { signal: Signal; slot: number; of: Run }) => ({
    id: of === run ? signal.id : `before ${signal.id}`,
    label: signal.label,
    x: sim.curve(of, null),
    y: sim.curve(of, signal, part),
    color: slot % 8,
    dashed: slot >= 8,
    faint: of !== run,
  });
  const of = (measure: Measure) => all.filter((s) => s.signal.measure === measure);
  if (kind === "ac") {
    const x = { label: "Frequency", unit: "Hz", log: ac.sweep !== "lin", from: ac.from ?? undefined, to: ac.to ?? undefined };
    const measures = (["V", "I", "other"] as const).filter((m) => of(m).length);
    return {
      x,
      charts: [
        ...measures.map((m) => ({ y: { label: { V: "Voltage", I: "Current", other: "Magnitude" }[m], unit: { V: "dBV", I: "dBA", other: "dB" }[m] }, lines: of(m).map(line("dB")) })),
        ...(shown.some((s) => !s.signal.plain) ? [{ y: { label: "Phase", unit: "°" }, lines: all.filter((s) => !s.signal.plain).map(line("deg")) }] : []),
      ],
    };
  }
  const x: ChartView["x"] =
    kind === "tran"
      ? { label: "Time", unit: "s", from: tran.from ?? 0, to: tran.stop ?? undefined }
      : kind === "noise"
        ? { label: "Frequency", unit: "Hz", log: ac.sweep !== "lin" }
        : kind === "dc"
          ? { label: dc.source === "TEMP" ? "Temperature" : dc.source, unit: { V: "V", I: "A", R: "Ω", T: "°C" }[dc.source[0]], from: Math.min(dc.from!, dc.to!), to: Math.max(dc.from!, dc.to!) }
          : { label: run.scale === "time" ? "Time" : run.scale === "frequency" ? "Frequency" : run.scale, unit: { time: "s", frequency: "Hz" }[run.scale] };
  return {
    x,
    charts: (Object.keys(MEASURES) as Measure[])
      .filter((m) => of(m).length)
      .map((m) => ({ y: { label: MEASURES[m].axis, unit: MEASURES[m].unit, ...(m === "noise" ? { log: true, si: true } : {}) }, lines: of(m).map(line("")) })),
  };
}

/** The signals that can be shown: the run's, or those that the next one will have. */
function pickable({ run, setup, signals }: Simulator) {
  // (The noise's results are no signals to pick from; what is chosen to run next may have some)
  if (run && !BARE.includes(run.setup.kind) && !bare(run)) return run.signals;
  return setup.kind === "ac" ? signals.filter((s) => s.measure !== "P") : signals;
}

/** What a signal of somebody's own is called. */
const ownName = (sim: Simulator, text: string) => labelled(parts(text, sim.signals)).slice(0, 200);

/** The signals to pick from. */
function signals(sim: Simulator, own: string[], onRemove: (text: string) => void) {
  const there = pickable(sim);
  const measures = (Object.keys(MEASURES) as Measure[]).filter((m) => there.some((s) => s.measure === m));
  const item = (value: string, label: string) => {
    const shown = sim.shown.find((o) => o.id === value);
    return { value, label, picked: !!shown, color: shown ? shown.slot % 8 : undefined };
  };
  return list({
    id: "signals",
    label: "Signals",
    empty: "The circuit has no signals.",
    groups: [
      ...measures.map((m) => ({ label: MEASURES[m].group, items: there.filter((s) => s.measure === m).map((s) => item(s.id, s.label)) })),
      ...(own.length ? [{ label: "Your own", items: own.map((text) => ({ ...item(text, ownName(sim, text)), note: sim.lacks(text).slice(0, 200) || undefined, removable: true })) }] : []),
    ],
    onPick: (id) => sim.toggle(id),
    onRemove,
  });
}

/** Measuring: what of which signal, and what there is already. */
function measurements(sim: Simulator, look: Look, own: string[]): Items {
  const { run, setup } = sim;
  const across = setup.kind === "tran" ? "Time" : setup.kind === "ac" ? "Frequency" : "Place";
  const all = [...pickable(sim).map((s) => ({ value: s.id, label: s.label })), ...own.map((text) => ({ value: text, label: ownName(sim, text) }))];
  const of = all.find((o) => o.value === look.of) ?? all.find((o) => o.value === sim.shown[0]?.id) ?? all[0];
  /** (An AC sweep's sizes are in decibels, as its chart has them) */
  const measured = (id: string) => (setup.kind !== "ac" ? id : own.includes(id) ? (run?.own.get(id) as Signal | undefined)?.plain ? id : `db(${id})` : `${id[0]}DB${id.slice(1)}`);
  const typed = look.what === TYPED;
  const add = () => {
    const expr = typed ? stored(parts(look.typed, sim.signals)) : of && `${look.what} ${measured(of.value)}`;
    if (!expr) return;
    if (!sim.measures.some((m) => m.expr === expr)) sim.measure(expr);
    look.typed = "";
  };
  const value = (expr: string): Value => {
    const m = run?.measured.get(expr);
    if (!m) return { value: null };
    return "problem" in m ? { value: m.problem.slice(0, 1000), tone: "warning" } : { value: m.value, unit: m.unit, si: m.unit !== "dB" && m.unit !== "°" && m.unit !== "°C" };
  };
  return [
    bar([
      choice({
        id: "measure.what",
        label: "Measure",
        menu: true,
        value: look.what,
        options: [...functions(across), { value: TYPED, label: "SPICE expression…" }],
        onChange: (v) => (look.what = v),
      }),
      typed
        ? entry({ id: "measure.typed", label: "Measurement", value: look.typed, placeholder: "WHEN V(out)=2.5 RISE=1", focus: true, onChange: (v) => (look.typed = v), onEnter: add })
        : choice({ id: "measure.of", label: "of", menu: true, value: of?.value ?? "", options: of ? all : [{ value: "", label: "Nothing yet" }], onChange: (v) => (look.of = v) }),
      button({ id: "measure.add", label: "Add", disabled: typed ? !look.typed.trim() : !of, onPress: add }),
      sim.measures.length > 0 &&
        results(
          sim.measures.slice(0, 200).map(({ expr }) => ({ label: measureLabel(expr, sim.signals, across).slice(0, 200), ...value(expr), removes: expr })),
          (which) => sim.measure(which),
        ),
    ]),
  ];
}

/** The values that are turned: a slider for each, and what there is to do with it. */
function tuners(sim: Simulator, look: Look, { picking, pick, changed, failed }: { picking: boolean; pick(): void; changed(): void; failed(e: Error): void }): Items {
  const more = (sim.circuit?.items ?? []).filter((i) => i.tuner && !sim.tuned.some((t) => t.reference === i.reference)).sort((a, b) => byName(a.reference, b.reference));
  return [
    bar([
      button({ id: "tune.pick", label: "Pick on the sheets", icon: "probe", pressed: picking, onPress: pick }),
      more.length > 0 &&
        choice({
          id: "tune.add",
          label: "Add a part",
          quiet: true,
          menu: true,
          value: "",
          options: [{ value: "", label: "Add a part…" }, ...more.map((i) => ({ value: i.reference, label: `${i.reference}  ${amount(i.tuner!.value, i.tuner!.unit)}` }))],
          onChange: (reference) => {
            if (reference) sim.tune(reference);
            changed();
          },
        }),
      sim.tuned.length > 0 &&
        choice({
          id: "tune.series",
          label: "Values",
          value: look.series,
          options: SERIES,
          onChange: (v) => {
            look.series = v;
            changed();
          },
        }),
    ]),
    sim.tuned.length > 0 &&
      columns(
        sim.tuned.map((t) =>
          bar([
            slider({
              id: `tune ${t.reference}`,
              label: t.reference,
              value: t.value,
              from: t.from,
              to: t.to,
              log: t.log,
              steps: steps(look.series, t),
              unit: t.tuner.unit,
              mark: t.tuner.value,
              onChange: (v) => sim.turn(t, v, false),
              onDone: (v) => sim.turn(t, v, true),
            }),
            button({ id: `keep ${t.reference}`, label: "Keep", disabled: t.value === t.tuner.value, onPress: () => void sim.keep(t).catch(failed) }),
            button({
              id: `untune ${t.reference}`,
              label: `Remove ${t.reference}`,
              icon: "close",
              small: true,
              onPress: () => {
                sim.tune(t.reference);
                changed();
              },
            }),
          ]),
        ),
      ),
  ];
}

/** What is left of rounding is nothing. */
const seen = (v: number | undefined) => (v !== undefined && Math.abs(v) < 1e-15 ? 0 : v);

/** Every value that @a run gave: an operating point's, or a transfer function's. */
function point(run: Run): Items {
  const value = (s: Signal): Value & { label: string } => ({ label: s.label, value: seen(values(run.engine!, run.plot, run.vectors, s)?.real[0]) ?? null, unit: MEASURES[s.measure].unit, si: true });
  return (Object.keys(MEASURES) as Measure[]).flatMap((m) => {
    const all = run.signals.filter((s) => s.measure === m);
    return all.length ? [group(MEASURES[m].group, [results(all.slice(0, 200).map(value))])] : [];
  });
}

/** The voltages and currents of @a run's operating point, where they are on each sheet. */
function sheetShapes(run: Run): Map<string, LayerShape[]> {
  const sheets = new Map<string, LayerShape[]>();
  const value = (id: string) => {
    const signal = run.signals.find((s) => s.id === id);
    return signal && values(run.engine!, run.plot, run.vectors, signal)?.real[0];
  };
  for (const place of run.circuit.places) {
    let text: string | undefined;
    if ("net" in place) {
      const v = value(`V(${place.net})`);
      if (v !== undefined) text = amount(v, "V");
    } else {
      const item = run.circuit.items.find((i) => i.reference === place.reference);
      const pin = item?.pins.find((p) => p.number === place.pin);
      // (A part with one current has it at the pin that it goes in at)
      const one = item?.pins.every((p) => p.current === pin?.current) && item.pins.length > 1;
      const v = pin?.current && !(one && pin.position) ? value(pin.current) : undefined;
      if (v !== undefined) text = amount(v, "A");
    }
    if (text === undefined) continue;
    const shape: LayerShape = { text, at: place.at, color: "net" in place ? COLORS.V : COLORS.I };
    const all = sheets.get(place.sheet);
    if (all) all.push(shape);
    else sheets.set(place.sheet, [shape]);
  }
  // (Where there is no room for all of them, the voltages come first)
  for (const all of sheets.values()) all.sort((a, b) => Number(a.color === COLORS.I) - Number(b.color === COLORS.I));
  return sheets;
}

/** The model windows that are open, by the part. */
const editors = new Map<string, ModelEditor>();

function editModel(app: App, sch: Schematic, part: PartOf, reference: string) {
  const key = "symbol" in part ? part.symbol : reference;
  if (editors.has(key)) return;
  editors.set(key, new ModelEditor(app, sch, part, key, reference, () => editors.delete(key)));
}

async function open(app: App, sch: Schematic): Promise<Panel> {
  const key = `simulations ${sch.document.project?.name ?? ""}`;
  const look: Look = { more: false, log: false, sheets: true, series: "E24", measuring: false, what: "MAX", of: "", typed: "", adding: false, text: "", wrong: "" };
  let tabs: Simulator[] = [];
  /** The one on screen. */
  let sim!: Simulator;
  let loading = true;
  let error = "";
  /** What the project has, and the workbook that it was read from. */
  let project = "";
  let workbook = "";
  /** Somebody else has saved others since the person changed these. */
  let theirs = false;
  /** The project is being given these. */
  let busy = false;
  const now = () => snapshot(tabs.map((t) => t.kept()), common.own);
  const mine = () => now() !== project;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const keep = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const kept: Browser = { ...(mine() ? { tabs: tabs.map((t) => t.kept()), own: common.own, base: project } : {}), at: tabs.indexOf(sim), tuned: sim.tuned.map((t) => t.reference), series: look.series };
      void app.keep(key, kept).catch((e) => console.error(e));
    }, KEEP_MS);
  };
  const common = new Common(
    app,
    sch,
    () => {
      if (loading) return;
      if (sim.workbook !== workbook) another();
      shown.update();
      write();
    },
    keep,
  );
  const changed = keep;
  /** The analyses are @a kept now; those that stay as they were keep their results. */
  const take = (kept: Kept[], own: string[], circuit: Circuit) => {
    common.own = own;
    const old = [...tabs];
    tabs = kept.map((k) => {
      const at = old.findIndex((t) => snapshot([{ ...t.kept(), shown: [], measures: [] }], []) === snapshot([{ ...k, shown: [], measures: [] }], []));
      if (at < 0) return new Simulator(common, circuit, k);
      const [same] = old.splice(at, 1);
      same.take(k);
      return same;
    });
    for (const t of old) t.close();
    if (!tabs.includes(sim)) turnTo(tabs[0]);
  };
  /** The project's workbook is another one. */
  const another = () => {
    const was = mine();
    const circuit = { ...sim.circuit!, workbook: (workbook = sim.workbook) };
    const { tabs: kept, own } = analysesOf(circuit);
    const next = snapshot(kept, own);
    if (next === project) return;
    project = next;
    if (!was) take(kept, own, circuit);
    theirs = mine();
    keep();
  };
  const revert = () => {
    const circuit = { ...sim.circuit!, workbook: sim.workbook };
    const { tabs: kept, own } = analysesOf(circuit);
    take(kept, own, circuit);
    theirs = false;
    keep();
  };
  const save = async () => {
    busy = true;
    try {
      const saved = tabs.map((t): Saved => {
        // (KiCad gives a command to ngspice as it is: with the nets' names as those are in the netlist)
        for (const key of ["other", "more"] as const) t.setup[key] = withNodes(t.setup[key], t.signals);
        const measure = (id: string) => (common.own.includes(id) ? measureOf(parts(id, t.signals)) : (t.signals.find((s) => s.id === id)?.measure ?? "V"));
        const { shown, measures, tab } = t.kept();
        const signals = t.shown.map(({ id, slot }) => ({ id, measure: measure(id), color: PALETTE[slot % 8] }));
        return { command: command(t.setup), shown, measures, tab, signals, currents: !t.run || /\.probe alli/i.test(t.run.circuit.netlist) };
      });
      const text = writeWorkbook(sim.workbook, saved, common.own);
      const written = now();
      await sch.setSimulation({ workbook: text, was: sim.workbook });
      tabs.forEach((t, i) => (t.tab = i));
      project = written;
      workbook = sim.workbook = text;
      theirs = false;
      keep();
    } catch (e) {
      failed(e as Error);
      void sim.changed();
    } finally {
      busy = false;
      shown.update();
    }
  };
  /** @a next is on screen from now on. */
  const turnTo = (next: Simulator) => {
    const { tuned, tuning } = sim ?? next;
    sim = next;
    // (The values that are turned are the circuit's, whatever it is run for)
    Object.assign(next, { tuned, tuning });
    next.derived();
    void next.changed();
    if (BARE.includes(next.setup.kind)) noMore("signals");
  };
  const newAnalysis = () => {
    const kind = (["tran", "ac", "dc", "op"] as const).find((k) => !tabs.some((t) => t.setup.kind === k)) ?? "tran";
    const next = new Simulator(common, { ...sim.circuit!, workbook: sim.workbook }, { setup: { ...start(), kind }, shown: sim.shown.map((s) => s.id), measures: [] });
    firstSource(next);
    tabs.splice(tabs.indexOf(sim) + 1, 0, next);
    turnTo(next);
    keep();
  };
  const removeAnalysis = () => {
    const at = tabs.indexOf(sim);
    const [gone] = tabs.splice(at, 1);
    turnTo(tabs[Math.min(at, tabs.length - 1)]);
    gone.close();
    keep();
  };
  const addOwn = () => {
    const all = parts(look.text, sim.signals);
    const text = stored(all);
    look.wrong = fault(all) || (common.own.includes(text) ? "Already in the list" : text.length > 900 ? "This expression is too long" : "");
    if (look.wrong) return;
    common.own = [...common.own, text];
    sim.derived();
    look.wrong = sim.lacks(text);
    if (look.wrong) return void (common.own = common.own.filter((o) => o !== text));
    if (!sim.shown.some((s) => s.id === text)) sim.toggle(text);
    Object.assign(look, { adding: false, text: "" });
  };
  const removeOwn = (text: string) => {
    common.own = common.own.filter((o) => o !== text);
    for (const t of tabs) t.shown = t.shown.filter((s) => s.id !== text);
    keep();
  };
  const failed = (e: Error) => {
    sim.notes = [e.message];
    shown.update();
  };
  /** What is being picked on the sheets, and how to end it. */
  type What = "signals" | "parts" | "model";
  let picking: { what: What; end(): void } | null = null;
  const noMore = (what?: What) => {
    if (!picking || (what && picking.what !== what)) return;
    picking.end();
    picking = null;
  };
  const pick = async (what: What, options: Omit<PickOptions, "onEnd">) => {
    if (picking?.what === what) return noMore();
    noMore();
    const mine = { what, end: () => undefined as void };
    picking = mine;
    mine.end = await sch.pick({
      ...options,
      onEnd() {
        if (picking === mine) picking = null;
        shown.update();
      },
    });
    shown.update();
  };
  const signalOf = (place: Picked) => (sim.circuit ? signalAt(pickable(sim), sim.circuit, place) : undefined);
  const probe = () =>
    pick("signals", {
      hint: sim.setup.kind === "ac" ? "Click a wire for its voltage, or a pin for its current." : "Click a wire for its voltage, a pin for its current, or a part for its power.",
      name(place) {
        const s = signalOf(place);
        return s ? { text: s.label, on: sim.shown.some((o) => o.id === s.id) } : null;
      },
      onPick(place) {
        const s = signalOf(place);
        if (s) sim.toggle(s.id);
      },
    }).catch(failed);
  const partOf = ({ reference }: Picked) => sim.circuit?.items.find((i) => i.tuner && i.reference === reference);
  const pickParts = () =>
    pick("parts", {
      hint: "Click a resistor, a capacitor, an inductor, or a source to tune its value.",
      name(place) {
        const part = partOf(place);
        return part ? { text: `${part.reference}  ${amount(part.tuner!.value, part.tuner!.unit)}`, on: sim.tuned.some((t) => t.reference === part.reference) } : null;
      },
      onPick(place) {
        const part = partOf(place);
        if (!part) return;
        sim.tune(part.reference);
        keep();
      },
    }).catch(failed);
  const pickModel = () =>
    pick("model", {
      hint: "Click a part to choose its simulation model.",
      name: ({ reference }) => (reference ? { text: reference } : null),
      onPick({ reference }) {
        if (!reference) return;
        noMore();
        editModel(app, sch, { reference }, reference);
        shown.update();
      },
    }).catch(failed);
  const tune = () => {
    sim.setTuning(!sim.tuning);
    if (!sim.tuning) noMore("parts");
    else if (!sim.tuned.length) void pickParts();
  };
  /** The operating point on the sheets, by the sheet, and the run that it is of. */
  const onSheets = new Map<string, Layer>();
  let written: Run | null = null;
  const write = () => {
    // (It stays there while another analysis is on screen)
    const point = [sim, ...tabs].find((t) => !t.stale && t.run?.setup.kind === "op" && t.run.state === "done");
    const now = (look.sheets && point?.run) || null;
    if (now === written) return;
    written = now;
    const shapes = now ? sheetShapes(now) : new Map<string, LayerShape[]>();
    for (const [sheet, layer] of onSheets) {
      if (shapes.has(sheet)) continue;
      void layer.close();
      onSheets.delete(sheet);
    }
    for (const [sheet, all] of shapes) {
      const gone = () => {
        onSheets.delete(sheet);
        look.sheets = false;
        shown.update();
        write();
      };
      sch.layer(`op ${sheet}`, "Operating point", { shapes: all, sheet }, gone).then((l) => onSheets.set(sheet, l), console.error);
    }
  };
  const view = (): Items => {
    if (error) return [text(error, "error")];
    if (loading) return [text("Reading the circuit…", "note")];
    const { run, busy: running, setup } = sim;
    const kind = run?.setup.kind;
    /** There are signals to pick. */
    const listed = !(BARE.includes(setup.kind) && (!kind || BARE.includes(kind))) && !(run && bare(run) && setup.kind === kind);
    const own = mine();
    const names = tabNames(tabs);
    const saving = [
      own && button({ id: "save", label: "Save to project", disabled: busy || !tabs.every((t) => t.ready), onPress: () => void save() }),
      own && button({ id: "revert", label: "Revert", disabled: busy, onPress: revert }),
    ];
    const add = button({ id: "new", label: "New analysis", icon: "plus", small: true, onPress: newAnalysis });
    return [
      tabs.length > 1 &&
        bar([
          choice({
            id: "analysis",
            label: "Analyses",
            quiet: true,
            value: String(tabs.indexOf(sim)),
            options: names.map((label, i) => ({ value: String(i), label })),
            onChange(i) {
              turnTo(tabs[Number(i)]);
              keep();
            },
          }),
          add,
          button({ id: "remove", label: `Remove ${names[tabs.indexOf(sim)]}`, icon: "close", small: true, onPress: removeAnalysis }),
          ...saving,
        ]),
      bar([
        running
          ? button({ id: "stop", label: "Stop", icon: "stop", onPress: () => sim.stop() })
          : button({ id: "run", label: "Run", icon: "play", primary: true, disabled: !sim.ready, onPress: () => void sim.start() }),
        choice({
          id: "kind",
          label: "Analysis",
          quiet: true,
          value: setup.kind,
          options: KINDS,
          onChange: (v) => {
            setup.kind = v;
            firstSource(sim);
            changed();
          },
        }),
        ...fields(sim, look, changed),
        tabs.length === 1 && add,
        kind === "op" && button({ id: "sheets", label: "Show on sheets", pressed: look.sheets, onPress: () => ((look.sheets = !look.sheets), write()) }),
        listed && button({ id: "probe", label: "Probe", icon: "probe", pressed: picking?.what === "signals", onPress: () => void probe() }),
        button({ id: "tune", label: "Tune", icon: "tune", pressed: sim.tuning, onPress: tune }),
        listed && button({ id: "measure", label: "Measure", icon: "measure", pressed: look.measuring, onPress: () => (look.measuring = !look.measuring) }),
        button({ id: "model", label: "Model", icon: "symbol", pressed: picking?.what === "model", onPress: () => void pickModel() }),
        sim.log.length > 0 && button({ id: "log", label: "Log", pressed: look.log, onPress: () => (look.log = !look.log) }),
        ...(tabs.length > 1 ? [] : saving),
      ]),
      progress("The simulation", running ? running.progress : 0),
      sim.errors.length > 0 && text(sim.errors.join("\n"), "error"),
      !sim.errors.length && sim.notes.length > 0 && text(sim.notes.slice(0, 4).join("\n"), "warning"),
      theirs && text("The simulations saved in this project have changed. Save to project replaces them with yours, and Revert loads them.", "note"),
      sim.stale && !running && text("The schematic has changed since this run.", "note"),
      look.log && sim.log.length > 0 && text(sim.log.join("\n").slice(-3500), "note"),
      ...(sim.tuning ? tuners(sim, look, { picking: picking?.what === "parts", pick: () => void pickParts(), changed: keep, failed }) : []),
      ...(look.measuring && listed ? measurements(sim, look, common.own) : []),
      split(
        [
          listed && signals(sim, common.own, removeOwn),
          listed && !look.adding && button({ id: "own.new", label: "New signal…", icon: "plus", onPress: () => (look.adding = true) }),
          listed &&
            look.adding &&
            group(undefined, [
              entry({
                id: "own.text",
                label: "New signal",
                value: look.text,
                placeholder: "V(out)-V(in)",
                focus: true,
                problem: look.wrong || undefined,
                onChange: (v) => Object.assign(look, { text: v, wrong: "" }),
                onEnter: addOwn,
              }),
              bar([button({ id: "own.add", label: "Add", primary: true, disabled: !look.text.trim(), onPress: addOwn }), button({ id: "own.cancel", label: "Cancel", onPress: () => Object.assign(look, { adding: false, text: "", wrong: "" }) })]),
            ]),
        ],
        run && bare(run)
          ? [columns(point(run))]
          : [
              chart({
                label: "Results",
                ...(run ? charts(sim, run) : { x: { label: "" }, charts: [] }),
                empty: run ? "Pick signals to see them here." : "Press Run to simulate the circuit.",
                onRemove: kind === "noise" ? undefined : (id) => sim.toggle(id),
              }),
            ],
      ),
    ];
  };
  const watching = sch.onChange(() => {
    if (loading || error) return;
    for (const t of tabs) if (t !== sim) t.stale = !!t.run;
    void sim.changed();
  });
  const shown = app.panel("simulator", "Simulator", view, {
    size: { width: 980, height: 640 },
    below: true,
    onClose() {
      panel = null;
      noMore();
      for (const layer of onSheets.values()) void layer.close();
      watching();
      for (const t of tabs) t.close();
    },
  });
  try {
    const [kept, circuit] = await Promise.all([app.recall<Browser>(key), sch.circuit()]);
    if (SERIES.some((s) => s.value === kept?.series)) look.series = kept!.series!;
    const from = analysesOf(circuit);
    project = snapshot(from.tabs, from.own);
    ({ workbook } = circuit);
    common.own = kept?.own ?? from.own;
    tabs = (kept?.tabs?.length ? kept.tabs : from.tabs).map((k) => new Simulator(common, circuit, k));
    sim = tabs[kept?.at ?? 0] ?? tabs[0];
    theirs = !!kept?.tabs && kept.base !== project && mine();
    for (const reference of kept?.tuned ?? []) sim.tune(reference);
    loading = false;
  } catch (e) {
    error = (e as Error).message;
  }
  shown.update();
  return shown;
}

let panel: Promise<Panel> | null = null;

plugin({
  async simulator(app) {
    if (panel) return;
    const sch = await schematic();
    if (!sch) throw new Error("Open a schematic to simulate it");
    panel = open(app, sch);
    await panel;
  },
  async model(app) {
    const sch = await schematic();
    const symbols = (await sch?.selection())?.filter((i) => i.$typeName === SchSymbol.typeName) ?? [];
    const [symbol] = symbols as { id?: { value: string } }[];
    if (!sch || symbols.length !== 1 || !symbol.id) throw new Error("Select one symbol to choose its simulation model");
    const part = { symbol: symbol.id.value };
    editModel(app, sch, part, (await sch.model(part)).reference);
  },
});
