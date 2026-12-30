// SPDX-License-Identifier: AGPL-3.0-or-later
// Schematics simulated, from the sheet to the curves (core-harness/src/sch_simulation.cpp, plugins/simulator/src/engine.ts):
// for each project found under the given directories
//   C1  its circuit comes out of the core, which asks for the model files it needs, and for nothing else
//   C2  the netlist's items and nets are named as the simulator names them
//   C3  the simulator runs it: what its workbook or its sheets say, or an operating point
//   C4  the results are the native ngspice's too: simulation-expected.json has the mean and the RMS of its voltages, which
//       --native (an ngspice_con of the same version) writes anew
//   C5  a tuner's command with the value that the part has changes nothing (for what runs in a few seconds)
//   C6  each part's model is read (sch_simulation_model.cpp), with the pins that the netlist has; as it is it changes no
//       field, and another value of its first number changes only the fields that have the values
//
//   node simulation-smoke.mjs --core <kicad-web-core.mjs> --engine <ngspice.mjs> [--native <ngspice_con>]
//        [--stock <the folder of KiCad's symbol libraries>] [--only <regex>] [--out <dir>] <directory>…

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Engine } from "../../plugins/simulator/src/engine.ts";

const { values: args, positionals: roots } = parseArgs({
  allowPositionals: true,
  options: {
    core: { type: "string" },
    engine: { type: "string" },
    native: { type: "string" },
    stock: { type: "string" },
    only: { type: "string", default: "." },
    out: { type: "string", default: "build/simulation-smoke" },
  },
});
const only = new RegExp(args.only);
/** What the native ngspice has, by "<directory>/<project> <command>": its points, and of each voltage the mean, the RMS, and the largest value. */
const expectedPath = new URL("simulation-expected.json", import.meta.url);
const expected = existsSync(expectedPath) ? JSON.parse(readFileSync(expectedPath, "utf8")) : {};
const enginePath = resolve(args.engine);
const factory = (await import(pathToFileURL(enginePath).href)).default;
const wasm = await WebAssembly.compile(readFileSync(enginePath.replace(/\.mjs$/, ".wasm")));
const core = await (await import(pathToFileURL(resolve(args.core)).href)).default();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, "MaximumThreads=4\n");
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

let failed = 0;
const said = [];
function check(id, what, ok, detail = "") {
  said.push({ id, what, ok: !!ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${id}  ${what}${detail ? `  (${detail})` : ""}`);
  return !!ok;
}

/** Every project in @a dir, by its .kicad_pro. */
function* projects(dir) {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* projects(path);
    else if (name.endsWith(".kicad_pro") && existsSync(path.replace(/pro$/, "sch"))) yield path;
  }
}

/** A project's files that the core loads with it. */
function sheetsOf(dir) {
  const files = {};
  (function walk(d) {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(kicad_sch|kicad_pro|kicad_sym)$|^sym-lib-table$/.test(n)) files[relative(dir, p).replaceAll("\\", "/")] = readFileSync(p);
    }
  })(dir);
  return files;
}

/** What the core's @a call says, once it has the files that it wants, as app/src/plugins/design.ts does it. */
function withModels(call, dir, options) {
  const asked = [];
  for (;;) {
    const absent = asked.filter((a) => !a.there).map((a) => a.path);
    const r = JSON.parse(call(JSON.stringify({ ...options, absent })));
    if (!r.ok) throw new Error(r.error);
    if (!r.wants) return { r, asked };
    for (const { path, name, library } of r.wants) {
      if (asked.some((a) => a.path === path)) throw new Error(`asked twice for ${path}`);
      const from = join(library ? (args.stock ?? "nowhere") : dir, name);
      const there = existsSync(from);
      asked.push({ path, name, library, there });
      if (!there) continue;
      core.FS.mkdirTree(dirname(path));
      core.FS.writeFile(path, readFileSync(from));
    }
  }
}

function circuitOf(sch, dir, options) {
  const { r, asked } = withModels((o) => core.schSimulationCircuit(sch, o), dir, options);
  return { circuit: r, asked };
}

/** The analyses in a project's workbook, and whether they record currents. (ngspice can't beside digital parts.) */
function analysesOf(pro) {
  const settings = JSON.parse(readFileSync(pro, "utf8")).schematic?.ngspice?.workbook_filename;
  const file = settings && join(dirname(pro), settings);
  if (!file || !existsSync(file)) return [];
  return JSON.parse(readFileSync(file, "utf8")).tabs.map((t) => ({ command: t.commands.filter((c) => !/^\.(kicad|save|probe)/.test(c)).join("\n").trim(), currents: t.commands.includes(".probe alli") }));
}

/** The value of @a v over @a x at @a at, between two points. */
function valueAt(x, v, at) {
  let [low, high] = [0, x.length - 1];
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (x[mid] <= at) low = mid;
    else high = mid;
  }
  if (high === low || x[high] === x[low]) return v[low];
  return v[low] + ((at - x[low]) / (x[high] - x[low])) * (v[high] - v[low]);
}

/** A binary raw file's plots: the names, and each vector's values (the real parts). */
function readRaw(bytes) {
  const plots = [];
  let at = 0;
  while (at < bytes.length) {
    const end = bytes.indexOf("Binary:\n", at, "latin1");
    if (end < 0) break;
    const head = bytes.toString("latin1", at, end);
    const names = [...head.matchAll(/^\t\d+\t(\S+)\t/gm)].map((m) => m[1].toLowerCase());
    const points = Number(/^No\. Points:\s*(\d+)/m.exec(head)[1]);
    const width = /^Flags:.*complex/m.test(head) ? 2 : 1;
    at = end + 8;
    const data = new Float64Array(bytes.buffer.slice(bytes.byteOffset + at, bytes.byteOffset + at + 8 * points * names.length * width));
    at += data.byteLength;
    plots.push({ names, points, columns: names.map((_, i) => Float64Array.from({ length: points }, (_, p) => data[(p * names.length + i) * width])) });
  }
  return plots;
}

/** Mean and spread of @a v over @a x, the way a person reads a curve that switches. */
function shape(x, v) {
  let [area, square, span] = [0, 0, 0];
  for (let i = 1; i < x.length; i++) {
    const d = Math.abs(x[i] - x[i - 1]);
    area += (d * (v[i] + v[i - 1])) / 2;
    square += (d * (v[i] ** 2 + v[i - 1] ** 2)) / 2;
    span += d;
  }
  return span ? { mean: area / span, rms: Math.sqrt(square / span) } : { mean: v[0], rms: Math.abs(v[0]) };
}

const LEFT_OUT = new Set([
  // KiCad's tests leave these out, too: their models are in a form that it doesn't read now
  "chirp",
  "sources",
  "instance_params",
  // A demo whose library KiCad 10 itself can't read ("all_devices.lib:306:50: expected newline")
  "Q17ng",
  // Runs for seven minutes, and for more than five in the native ngspice
  "hv_converter",
]);

for (const root of roots) {
  for (const pro of projects(resolve(root))) {
    const name = basename(pro, ".kicad_pro");
    if (!only.test(name) || LEFT_OUT.has(name)) continue;
    const dir = dirname(pro);
    let sch = 0;
    try {
      sch = core.schLoad(sheetsOf(dir), `${name}.kicad_sch`);
      const wanted = analysesOf(pro);
      // (Without a command of its own, what the sheets say)
      for (const options of wanted.length ? wanted : [{ command: "", currents: true }]) {
        const { circuit, asked } = circuitOf(sch, dir, { ...options, power: false });
        const errors = circuit.problems.filter((p) => p.severity === "error");
        const absent = asked.filter((a) => !a.there).map((a) => a.name);
        check("C1", `${name}: its circuit`, !errors.length && !absent.length, `${asked.length} files asked for${absent.length ? `, not there: ${absent.join(", ")}` : ""}${errors.length ? `; ${errors.map((e) => e.text).join("; ").slice(0, 600)}` : ""}`);
        const command = options.command || circuit.command;
        const netlist = command ? circuit.netlist : circuit.netlist.replace(/\.end\s*$/, ".op\n.end\n");
        mkdirSync(args.out, { recursive: true });
        writeFileSync(join(args.out, `${name}.net`), netlist);

        const simulate = async (commands) => {
          const engine = await Engine.start(factory, wasm);
          try {
            engine.load({ ...circuit, netlist }, circuit.compatibility);
            for (const c of commands) engine.command(c);
            while (engine.run(50));
          } catch (e) {
            return { engine, trouble: `${e.message}: ${engine.log.filter((l) => l.error).map((l) => l.text).slice(-6).join(" / ")}` };
          }
          return { engine, trouble: "" };
        };
        const began = performance.now();
        const { engine, trouble } = await simulate([]);
        const took = performance.now() - began;
        const plot = engine.plot();
        const names = trouble ? [] : engine.vectors(plot);
        const x = names.length ? engine.vector(plot, names.find((n) => /^(time|frequency)$/.test(n)) ?? names[0]) : null;
        const ran = check("C3", `${name}: ${command.replaceAll("\n", " ") || ".op"}`, !trouble && names.length > 0, trouble || `${plot}, ${names.length} vectors of ${x.real.length} points in ${Math.round(performance.now() - began)} ms`);
        if (!ran) continue;

        // The names on the sheets are the simulator's
        const has = new Set(names.map((n) => n.toLowerCase()));
        const nodes = circuit.nets.map((n) => n.node.toLowerCase()).filter((n) => circuit.items.some((i) => i.pins.some((p) => p.node.toLowerCase() === n)));
        const lost = nodes.filter((n) => n !== "0" && n !== "gnd" && !n.startsWith("unconnected-") && !has.has(n));
        const currents = circuit.items.flatMap((i) => i.pins.map((p) => p.current)).filter(Boolean).map((c) => c.toLowerCase());
        const branch = (c) => [c, c.replace(/^i\((.*)\)$/, "$1#branch"), c.replace(/^i\((.*)\)$/, "@$1[i]"), c.replace(/^i\((.*):(.*)\)$/, "$1:$2#branch"), c.replace(/^i\((.*):(.*)\)$/, "@$1[i$2]")].some((n) => has.has(n));
        const none = currents.filter((c) => !branch(c));
        check("C2", `${name}: names`, !lost.length && nodes.length > 0 && (!options.currents || none.length < currents.length), `${nodes.length} of ${circuit.nets.length} nets, ${currents.length} currents${lost.length ? `; not in the results: ${lost.join(" ").slice(0, 300)}` : ""}${options.currents && none.length ? `; no current ${none.join(" ").slice(0, 300)}` : ""}`);

        const tuners = circuit.items.filter((i) => i.tuner);
        if (tuners.length && took < 3000) {
          const again = await simulate(tuners.map((i) => i.tuner.command + i.tuner.value));
          let [worst, which] = [0, ""];
          // (Random sources differ from run to run)
          for (const node of again.trouble ? [] : nodes.filter((n) => has.has(n) && !/random|noise/.test(n))) {
            const [a, b] = [engine, again.engine].map((e) => shape(e.vector(plot, x.name).real, e.vector(plot, node).real));
            const d = Math.abs(a.rms - b.rms) / Math.max(1e-6, Math.abs(a.rms));
            if (d > worst) [worst, which] = [d, node];
          }
          check("C5", `${name}: tuned to what it is`, !again.trouble && worst < 0.01, again.trouble || `${tuners.length} parts, at most ${(100 * worst).toPrecision(2)}% apart ${which}`);
        }

        const key = `${basename(resolve(root))}/${name} ${command.replaceAll("\n", " ") || ".op"}`;
        const compare = (theirs, how) => {
          let [worst, which] = [0, ""];
          let compared = 0;
          for (const [node, [mean, rms, most]] of Object.entries(theirs.voltages)) {
            const v = engine.vector(plot, node);
            if (!v) continue;
            compared++;
            const ours = shape(x.real, v.real);
            const d = Math.max(Math.abs(ours.mean - mean), Math.abs(ours.rms - rms)) / Math.max(1e-3, most);
            if (d > worst) [worst, which] = [d, node];
          }
          check("C4", `${name}: as the native ngspice has it`, worst < 0.01 && compared > 0, `${compared} voltages, at most ${(100 * worst).toPrecision(2)}% apart ${which}; ${x.real.length} and ${theirs.points} points${how}`);
        };
        if (!args.native) {
          if (expected[key]) compare(expected[key], "");
          else check("C4", `${name}: as the native ngspice has it`, false, `nothing in simulation-expected.json for "${key}"`);
          continue;
        }
        const place = resolve(args.out, name).replaceAll("\\", "/");
        const native = (text) => text.replaceAll(circuit.directory, place);
        mkdirSync(place, { recursive: true });
        for (const [path, text] of Object.entries(circuit.files)) {
          const to = path.startsWith(circuit.directory) ? native(path) : join(place, basename(path));
          mkdirSync(dirname(to), { recursive: true });
          writeFileSync(to, native(text), "latin1");
        }
        let deck = native(netlist);
        for (const path of Object.keys(circuit.files)) if (!path.startsWith(circuit.directory)) deck = deck.replaceAll(path, `${place}/${basename(path)}`);
        writeFileSync(`${place}/run.cir`, deck.replace(/\.end\s*$/, `.control\nset filetype=binary\nrun\nwrite ${place}/run.raw all\nquit\n.endc\n.end\n`));
        const behavior = { pspice: "psa", ltspice: "lta", ltpspice: "ltpsa", hspice: "hsa" }[circuit.compatibility];
        const t = performance.now();
        const run = spawnSync(resolve(args.native), [...(behavior ? ["-D", `ngbehavior=${behavior}`] : []), "-b", "run.cir"], { cwd: place, timeout: 300_000, windowsHide: true, encoding: "utf8" });
        const nativeTook = Math.round(performance.now() - t);
        const theirs = existsSync(`${place}/run.raw`) ? readRaw(readFileSync(`${place}/run.raw`))[0] : null;
        if (!theirs) {
          check("C4", `${name}: the native ngspice runs it`, false, `${run.stderr}`.slice(-500));
          continue;
        }
        const voltages = {};
        for (const [i, theirName] of theirs.names.entries()) {
          // (Random sources differ from run to run)
          if (!theirName.startsWith("v(") || /random|noise/.test(theirName)) continue;
          const { mean, rms } = shape(theirs.columns[0], theirs.columns[i]);
          voltages[theirName.slice(2, -1)] = [mean, rms, theirs.columns[i].reduce((a, b) => Math.max(a, Math.abs(b)), 0)].map((n) => Number(n.toPrecision(7)));
        }
        expected[key] = { points: theirs.points, voltages };
        compare(expected[key], `, native in ${nativeTook} ms`);
      }
      const { circuit } = circuitOf(sch, dir, {});
      const model = (reference, edit) => withModels((o) => core.schSimulationModel(sch, o), dir, { reference, edit }).r;
      const models = circuit.items.flatMap((i) => {
        const m = model(i.reference, {});
        const right = m.type && m.code && m.source !== "none" && !m.problems.some((p) => p.severity === "error") && m.fields && !Object.keys(m.fields).length;
        const pins = i.pins.every((p) => p.position === undefined || m.perUnit || m.pins.find((q) => q.number === p.number)?.to === p.position);
        const number = m.params?.find((p) => p.kind === "number" && !p.group);
        if (!number) return [{ ...m, good: right && pins }];
        const turned = model(i.reference, { params: { [number.name]: "1.5" } });
        const changed = Object.keys(turned.fields ?? {});
        return [{ ...m, good: right && pins }, { ...turned, good: changed.length > 0 && changed.every((f) => f === "Sim.Params" || f === "Value") }];
      });
      const other = models.filter((m) => !m.good);
      check("C6", `${name}: its parts' models`, !other.length && models.length > 0, `${models.length} models${other.map((m) => `; ${m.reference} ${m.source} ${m.type}: ${JSON.stringify(m.fields)} ${m.problems.map((p) => p.text).join()}`).join("").slice(0, 700)}`);
    } catch (e) {
      check("C1", `${name}: its circuit`, false, String(e?.message ?? e));
    } finally {
      if (sch) core.schFree(sch);
    }
  }
}
mkdirSync(args.out, { recursive: true });
if (args.native) writeFileSync(expectedPath, `{\n${Object.keys(expected).sort().map((k) => `${JSON.stringify(k)}: ${JSON.stringify(expected[k])}`).join(",\n")}\n}\n`);
writeFileSync(join(args.out, "results.json"), JSON.stringify(said, null, 2));
console.log(`${said.length - failed} of ${said.length} passed`);
process.exit(failed || !said.length ? 1 : 0);
