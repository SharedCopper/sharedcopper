// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The simulator's window: what to run, Run and Stop, the signals, and the charts (simulator.ts does the work).

import { bar, button, chart, choice, columns, entry, FREQUENCY, group, list, number, plugin, progress, results, split, text, toggle, type App, type ChartView, type Items, type NumberView, type Panel, type Shown as Value, type Unit } from "@sharedcopper/plugin";
import { schematic, type Layer, type LayerShape, type Schematic } from "@sharedcopper/plugin/design";
import { problems, type Kind, type Setup, type Sweep } from "./analysis";
import { amount, signalAt, values, type Measure, type Signal } from "./signals";
import { Simulator, type Run } from "./simulator";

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
  { value: "other", label: "Other command" },
];
const SWEEPS: { value: Sweep; label: string }[] = [
  { value: "dec", label: "a decade" },
  { value: "oct", label: "an octave" },
  { value: "lin", label: "in all" },
];
const MEASURES: Record<Measure, { group: string; axis: string; unit?: string }> = {
  V: { group: "Voltages", axis: "Voltage", unit: "V" },
  I: { group: "Currents", axis: "Current", unit: "A" },
  P: { group: "Power", axis: "Power", unit: "W" },
  noise: { group: "Noise", axis: "Noise", unit: "V/√Hz" },
  other: { group: "Results", axis: "Value" },
};
/** These show all that they have. */
const BARE: Kind[] = ["op", "noise"];
const KEEP_MS = 500;
/** On the sheets. */
const COLORS = { V: "#257de0", I: "#f47230" } as const;
/** The unit that suits @a v best, of @a units (the largest first). */
const unitFor = (v: number | null, units: Unit[]) => [...units].sort((a, b) => b.scale - a.scale).find((u) => v !== null && Math.abs(v) >= u.scale * 0.9999)?.label;

/** What the window has of its own. */
interface Look {
  /** The fields that few need. */
  more: boolean;
  log: boolean;
  /** The operating point is on the sheets, too. */
  sheets: boolean;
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
      label: "Points for each",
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
        field(tran, "stop", "Stop at", time(tran.stop)),
        field(tran, "step", "Step", time(tran.step)),
        look.more && field(tran, "from", "Record from", { ...time(tran.from), unit: unitFor(tran.from, TIME) ?? "ms" }),
        look.more && field(tran, "most", "Largest step", { ...time(tran.most), unit: unitFor(tran.most, TIME) ?? "µs" }),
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
      return [pick("output", "At", noise.output, nets(), (v) => (noise.output = v)), pick("source", "Input", noise.source, sources(/^[vi]/i), (v) => (noise.source = v)), ...frequencies];
    case "other":
      return [
        entry({
          id: "other",
          label: "Command",
          value: s.other,
          placeholder: ".tran 1u 10m",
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
  const shown = sim.visible(run);
  const line = (part: string) => ({ signal, slot }: { signal: Signal; slot: number }) => ({ id: signal.id, label: signal.label, x: sim.curve(run, null), y: sim.curve(run, signal, part), color: slot % 8, dashed: slot >= 8 });
  const of = (measure: Measure) => shown.filter((s) => s.signal.measure === measure);
  if (kind === "ac") {
    const x = { label: "Frequency", unit: "Hz", log: ac.sweep !== "lin", from: ac.from ?? undefined, to: ac.to ?? undefined };
    const measures = (["V", "I", "other"] as const).filter((m) => of(m).length);
    return {
      x,
      charts: [
        ...measures.map((m) => ({ y: { label: { V: "Voltage", I: "Current", other: "Magnitude" }[m], unit: { V: "dBV", I: "dBA", other: "dB" }[m] }, lines: of(m).map(line("dB")) })),
        ...(shown.length ? [{ y: { label: "Phase", unit: "°" }, lines: shown.map(line("deg")) }] : []),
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
  if (run && !BARE.includes(run.setup.kind)) return run.signals;
  return setup.kind === "ac" ? signals.filter((s) => s.measure !== "P") : signals;
}

/** The signals to pick from. */
function signals(sim: Simulator) {
  const there = pickable(sim);
  const measures = (Object.keys(MEASURES) as Measure[]).filter((m) => there.some((s) => s.measure === m));
  return list({
    id: "signals",
    label: "Signals",
    empty: "The circuit has no signals",
    groups: measures.map((m) => ({
      label: MEASURES[m].group,
      items: there
        .filter((s) => s.measure === m)
        .map((s) => {
          const shown = sim.shown.find((o) => o.id === s.id);
          return { value: s.id, label: s.label, picked: !!shown, color: shown ? shown.slot % 8 : undefined };
        }),
    })),
    onPick: (id) => sim.toggle(id),
  });
}

/** What is left of rounding is nothing. */
const seen = (v: number | undefined) => (v !== undefined && Math.abs(v) < 1e-15 ? 0 : v);

/** The operating point: every value there is. */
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

async function open(app: App, sch: Schematic): Promise<Panel> {
  const key = `setup ${sch.document.project?.name ?? ""}`;
  const look: Look = { more: false, log: false, sheets: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const keep = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void app.keep(key, { setup: sim.own ? sim.setup : undefined, shown: sim.shown.map((s) => s.id) }).catch((e) => console.error(e)), KEEP_MS);
  };
  const sim = new Simulator(app, sch, () => {
    shown?.update();
    write();
  });
  let loading = true;
  const changed = () => {
    sim.own = true;
    keep();
  };
  /** Ends the picking on the sheets. */
  let picking: (() => void) | null = null;
  const pick = async () => {
    if (picking) {
      picking();
      picking = null;
      return;
    }
    const at = (place: Parameters<typeof signalAt>[2]) => (sim.circuit ? signalAt(pickable(sim), sim.circuit, place) : undefined);
    const end = await sch.pick({
      hint: sim.setup.kind === "ac" ? "Click a wire for its voltage, or a pin for its current." : "Click a wire for its voltage, a pin for its current, or a part for its power.",
      name(place) {
        const s = at(place);
        return s ? { text: s.label, on: sim.shown.some((o) => o.id === s.id) } : null;
      },
      onPick(place) {
        const s = at(place);
        if (s) sim.toggle(s.id);
      },
      onEnd() {
        picking = null;
        shown.update();
      },
    });
    picking = end;
    shown.update();
  };
  /** The operating point on the sheets, by the sheet, and the run that it is of. */
  const onSheets = new Map<string, Layer>();
  let written: Run | null = null;
  const write = () => {
    const { run } = sim;
    const now = look.sheets && !sim.stale && run?.setup.kind === "op" && run.state === "done" ? run : null;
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
    if (loading) return [text("Reading the circuit…", "note")];
    const { run, running, setup } = sim;
    const kind = run?.setup.kind;
    /** There are signals to pick. */
    const listed = !(BARE.includes(setup.kind) && (!kind || BARE.includes(kind)));
    return [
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
            changed();
          },
        }),
        ...fields(sim, look, changed),
        kind === "op" && button({ id: "sheets", label: "On the sheets", pressed: look.sheets, onPress: () => ((look.sheets = !look.sheets), write()) }),
        listed && button({ id: "probe", label: "Probe", icon: "probe", pressed: !!picking, onPress: () => void pick().catch((e) => console.error(e)) }),
        sim.log.length > 0 && button({ id: "log", label: "Log", pressed: look.log, onPress: () => (look.log = !look.log) }),
      ]),
      progress("The simulation", running ? running.progress : 0),
      sim.errors.length > 0 && text(sim.errors.join("\n"), "error"),
      !sim.errors.length && sim.notes.length > 0 && text(sim.notes.slice(0, 4).join("\n"), "warning"),
      sim.stale && !running && text("The schematic has changed since this run.", "note"),
      look.log && sim.log.length > 0 && text(sim.log.join("\n").slice(-3500), "note"),
      split(
        [listed && signals(sim)],
        run && kind === "op"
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
  const watching = sch.onChange(() => void sim.changed());
  const shown = app.panel("simulator", "Simulator", view, {
    size: { width: 980, height: 640 },
    below: true,
    onClose() {
      panel = null;
      picking?.();
      for (const layer of onSheets.values()) void layer.close();
      watching();
      sim.stop();
    },
  });
  const toggled = sim.toggle.bind(sim);
  sim.toggle = (id) => {
    toggled(id);
    keep();
  };
  try {
    await sim.open(await app.recall(key));
  } catch (e) {
    sim.errors = [(e as Error).message];
  }
  loading = false;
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
});
