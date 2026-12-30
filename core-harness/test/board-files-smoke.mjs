// SPDX-License-Identifier: AGPL-3.0-or-later
// The files pcbnew's File menu exchanges with other programs, under Node, on demo projects:
//   netlist  Import Netlist (core-harness/src/board_netlist.cpp): the schematic's own netlist, as a file, changes what
//            Update PCB from Schematic would; one with other values and nets is one op group, which a second copy takes
//            and an undo takes back; the older format and OrCAD PCB2's; what isn't a netlist is refused
//   session  Import Specctra Session (autoroute.cpp): the board's own tracks and places change nothing; a track left out,
//            one made wider, and parts moved, turned, and put on the other side; what isn't a session changes nothing
//   exports  the DSN, the footprint report, and the footprint associations (pcb_exports.cpp)
//
//   node board-files-smoke.mjs <kicad-web-core.mjs> <kicad demos> [name...]

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, demos, ...names] = process.argv.slice(2);
if (!demos) {
  console.error("usage: node board-files-smoke.mjs <kicad-web-core.mjs> <kicad demos> [name...]");
  process.exit(2);
}
const { default: start } = await import(pathToFileURL(modulePath).href);
const core = await start();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, "MaximumThreads=8\n");
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const J = JSON.parse;
const S = JSON.stringify;
let failed = 0, passed = 0;
const check = (name, ok, extra) => {
  if (ok) passed++;
  else failed++;
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${S(extra ?? {}).slice(0, 1800)}`}`);
};
const text = (h) => Buffer.from(core.collabSave(h)).toString("utf8");
const forward = (ops) => S(ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after })));
const back = (ops) => S([...ops].reverse().map((o) => ({ kind: o.kind === "add" ? "remove" : o.kind === "remove" ? "add" : o.kind, kiid: o.kiid, state: o.before })));

/** An edit made on @a h, brought to @a peer, and undone on both: what was wrong, or "". */
function group(h, peer, make) {
  const before = text(h);
  const r = make();
  if (!r.ok || !r.ops?.length) return { r, wrong: "no ops" };
  core.collabApply(peer, forward(r.ops), false);
  const after = text(h);
  const wrong = [after === before && "nothing changed", after !== text(peer) && "the copy differs"].filter(Boolean);
  for (const x of [h, peer]) core.collabApply(x, back(r.ops), false);
  if (text(h) !== before) wrong.push("undo leaves something");
  return { r, after, wrong: wrong.join(", ") };
}

for (const name of names.length ? names : ["pic_programmer", "complex_hierarchy", "ecc83/ecc83-pp"]) {
  const stem = name.split("/").pop();
  const dir = join(demos, name.split("/")[0]);
  const files = {};
  (function walk(d) {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(kicad_sch|kicad_pro|kicad_sym|kicad_mod)$|-lib-table$/.test(n)) files[relative(dir, p).split("\\").join("/")] = readFileSync(p);
    }
  })(dir);
  // (from one save: what the file leaves out gets the same IDs in both)
  const pro = files[`${stem}.kicad_pro`];
  const saved = core.collabSave(core.loadBoardNamed(readFileSync(join(dir, `${stem}.kicad_pcb`)), pro, stem)).slice();
  const h = core.loadBoardNamed(saved, pro, stem);
  const peer = core.loadBoardNamed(saved, pro, `${stem}-peer`);
  core.viewerCreate(h, 1200, 900);
  const sch = core.schLoad(files, `${stem}.kicad_sch`);

  // ---- Import Netlist
  const net = core.schNetlist(sch);
  const load = (t, opts = {}, dry = true, s = sch) => J(core.boardImportNetlist(h, s, t, "/fplib", S(opts), dry));
  const lines = (r) => (r.report ?? []).map((l) => `${l.severity}: ${l.text}`);
  const start = text(h);
  for (const opts of [{}, { relink: true, deleteExtraFootprints: true }]) {
    const mine = load(net, opts), kicads = J(core.projectUpdatePcb(h, sch, "/fplib", S({ allowDuplicateSheetNames: true, ...opts }), true));
    check(`${stem}: the netlist file changes what the schematic would ${S(opts)}`, mine.ok && lines(mine).length > 0 && S(lines(mine)) === S(lines(kicads)) && mine.warnings === kicads.warnings, { mine, kicads });
  }
  check(`${stem}: a dry run changes nothing`, text(h) === start);
  const libs = J(core.boardNetlistInfo(h, sch, net, "/fplib"));
  const inSch = J(core.projectFootprintLibs(sch, "/fplib"));
  check(`${stem}: the libraries it names`, libs.ok && S(libs.libs) === S(inSch.libs), { libs, inSch });
  // Another value for a part, and another name for a net
  const parts = [...net.matchAll(/\(comp\s+\(ref "([^"]+)"\)\s+\(value "([^"]+)"\)/g)].map(([, ref, value]) => ({ ref, value }));
  const nets = [...net.matchAll(/\(net\s+\(code "\d+"\)\s+\(name "([^"]+)"\)/g)].map((m) => m[1]).filter((n) => !/^unconnected/.test(n));
  check(`${stem}: how many of its parts the board has`, libs.parts === parts.length && libs.byId > 0 && libs.byId <= libs.parts && libs.byReference > 0, { ...libs, libs: 0, count: parts.length });
  const on = new Set([...start.matchAll(/\(property "Reference" "([^"]+)"/g)].map((m) => m[1]));
  const part = parts.find((p) => on.has(p.ref)), wire = nets.find((n) => start.includes(`(net "${n}")`));
  const other = net.replace(`(ref "${part.ref}")`, `(ref "${part.ref}")`).replace(new RegExp(`(\\(ref "${part.ref}"\\)\\s+\\(value )"[^"]+"`), '$1"NEW-VALUE"').replaceAll(`(name "${wire}")`, '(name "NEW_NET")');
  const changed = group(h, peer, () => load(other, { replaceFootprints: false }, false));
  check(`${stem}: another value and net name are one op group, the same in a copy, and undone`, !changed.wrong && /"NEW-VALUE"/.test(changed.after) && /"NEW_NET"/.test(changed.after) && !changed.after.includes(`(net "${wire}")`), { wrong: changed.wrong, ops: changed.r.ops?.length, error: changed.r.error, wire, part });
  check(`${stem}: a board without a schematic takes it as well`, load(other, { replaceFootprints: false }, true, 0).ok);

  // The older format (a part per block, a line per pin), and OrCAD PCB2's, which differ in how they begin
  const pins = new Map();
  for (const [, n, nodes] of net.matchAll(/\(net\s+\(code "\d+"\)\s+\(name "([^"]+)"\)([\s\S]*?)(?=\n\t\t\(net\b|\n\t\)|$)/g))
    for (const [, ref, pin] of nodes.matchAll(/\(node\s+\(ref "([^"]+)"\)\s+\(pin "([^"]+)"\)/g)) pins.set(ref, [...(pins.get(ref) ?? []), [pin, n]]);
  const blocks = parts.map((p, i) => ` ( /00000000-0000-0000-0000-${String(i + 1).padStart(12, "0")} $noname ${p.ref} ${p === part ? "OLD-FORMAT" : p.value.replace(/[\s()]+/g, "_") || "~"}\n${(pins.get(p.ref) ?? []).map(([pin, n]) => `  ( ${pin} ${n.replace(/\s/g, "_")} )\n`).join("")} )\n`).join("");
  for (const [kind, head] of [["KiCad's older format", "# EESchema Netlist Version 1.1 created  2026-12-30\n(\n"], ["OrCAD PCB2's", "( { EESchema Netlist Version 1.1 created  2026-12-30 }\n"]]) {
    const r = load(`${head}${blocks})\n*\n`, { relink: true, replaceFootprints: false });
    const info = J(core.boardNetlistInfo(h, 0, `${head}${blocks})\n*\n`, "/fplib"));
    check(`${stem}: ${kind}`, r.ok && info.parts === parts.length && !info.byId && info.byReference === libs.byReference && lines(r).some((l) => l.includes("OLD-FORMAT")), { error: r.error, info, lines: lines(r).slice(0, 8) });
  }
  for (const [what, t] of [["PADS' netlist", "*PADS-PCB*\n*PART*\nU1 SO8\n"], ["nothing", ""], ["half a netlist", net.slice(0, net.length / 2)]]) {
    const r = load(t, {}, false);
    check(`${stem}: ${what} is refused`, r.ok === false && !!r.error && text(h) === start, r);
  }

  // ---- File > Export
  const exported = (command, options = {}) => {
    const r = J(core.pcbExportJob(h, command, S(options)));
    return { ...r, name: r.files?.[0]?.name, text: r.files?.[0] ? Buffer.from(r.files[0].data, "base64").toString("utf8") : "" };
  };
  const dsn = exported("specctra"), rpt = exported("footprint-report"), inches = exported("footprint-report", { units: "in" }), cmp = exported("footprint-associations");
  check(`${stem}: the DSN`, dsn.ok && dsn.name === `${stem}.dsn` && dsn.text.startsWith("(pcb") && dsn.text.trimEnd().endsWith(")"), { error: dsn.error, name: dsn.name });
  const count = [...start.matchAll(/^\t\(footprint /gm)].length;
  check(`${stem}: the footprint report has every footprint`, rpt.ok && rpt.name === `${stem}.rpt` && (rpt.text.match(/^\$MODULE/gm) ?? []).length === count && /Unit = mm/.test(rpt.text) && /Unit = inches/.test(inches.text), { count, head: rpt.text.slice(0, 200), inches: inches.text.slice(0, 200) });
  check(`${stem}: the footprint associations`, cmp.ok && cmp.name === `${stem}.cmp` && (cmp.text.match(/^BeginCmp$/gm) ?? []).length === count && cmp.text.includes(`Reference = ${part.ref};\nValeurCmp = `) && cmp.text.endsWith("\nEndListe\n"), { count, head: cmp.text.slice(0, 300) });

  // ---- Import Specctra Session: made here from the board, in the DSN's terms (um, y up)
  const um = (nm) => (nm / 1000).toFixed(1).replace(/\.0$/, "");
  const q = (s) => `"${s}"`;
  // (A layer goes by the name its board gives it)
  const layerNames = new Map([...start.matchAll(/^\t\t\(\d+ "([^"]+)" \w+(?: "([^"]+)")?\)/gm)].map(([, id, name]) => [id, name ?? id]));
  const placeOf = (block) => {
    const at = /^\t\t\t\(translate ([-\d.]+) ([-\d.]+)\)/m.exec(block);
    return { x: Number(at[1]) * 1e6, y: Number(at[2]) * 1e6, angle: Number(/^\t\t\t\(rotate ([-\d.]+)\)/m.exec(block)?.[1] ?? 0), back: /^\t\t\(layer "B.Cu"\)/m.test(block) };
  };
  const tracks = [...start.matchAll(/^\t\(segment\n([\s\S]*?)^\t\)/gm)].map(([, b]) => {
    const p = (k) => /\(\w+ ([-\d.]+) ([-\d.]+)\)/.exec(b.slice(b.indexOf(`(${k} `))).slice(1, 3).map((v) => Math.round(Number(v) * 1e6));
    return { a: p("start"), b: p("end"), width: Number(/\(width ([\d.]+)\)/.exec(b)[1]) * 1e6, layer: /\(layer "([^"]+)"\)/.exec(b)[1], net: /\(net "([^"]*)"\)/.exec(b)?.[1] ?? "", kiid: /\(uuid "([^"]+)"\)/.exec(b)[1], locked: /\(locked yes\)/.test(b) };
  });
  const prints = [...start.matchAll(/^\t\(footprint "([^"]*)"\n([\s\S]*?)^\t\)/gm)].map(([, id, b]) => ({ id, ref: /\(property "Reference" "([^"]*)"/.exec(b)[1], ...placeOf(b) }));
  const session = (wires, places) => `(session ${stem}.ses
  (base_design ${stem}.dsn)
  (placement
    (resolution um 10)
${places.map((p) => `    (component ${q(p.id)}\n      (place ${q(p.ref)} ${um(p.x * 10)} ${um(-p.y * 10)} ${p.back ? "back" : "front"} ${(((p.back ? p.angle - 180 : p.angle) % 360) + 360) % 360})\n    )`).join("\n")}
  )
  (was_is
  )
  (routes
    (resolution um 10)
    (parser
      (host_cad "KiCad's Pcbnew")
      (host_version "test")
    )
    (library_out
    )
    (network_out
${[...Map.groupBy(wires, (w) => w.net)].map(([n, ws]) => `      (net ${q(n)}\n${ws.map((w) => `        (wire\n          (path ${layerNames.get(w.layer)} ${um(w.width * 10)}\n            ${um(w.a[0] * 10)} ${um(-w.a[1] * 10)}\n            ${um(w.b[0] * 10)} ${um(-w.b[1] * 10)}\n          )\n        )`).join("\n")}\n      )`).join("\n")}
    )
  )
)
`;
  const ses = (t, opts = { placement: true }) => J(core.autorouteImportSes(h, t, S(opts)));
  const free = tracks.filter((t) => !t.locked && t.net);
  // (Vias and arcs aren't made here: they go, as KiCad takes away what a session doesn't have)
  const rest = (start.match(/^\t\((via|arc)\n/gm) ?? []).length + tracks.filter((t) => !t.net && !t.locked).length;
  const same = ses(session(free, prints));
  check(`${stem}: a session of the board's own tracks and places keeps them`, same.ok && same.added === 0 && same.moved === 0 && same.kept === free.length && same.removed === rest, { ...same, ops: same.ops?.length, tracks: free.length, rest });
  if (same.ops?.length) core.collabApply(h, back(same.ops), false);
  check(`${stem}: and undoing it leaves nothing`, text(h) === start);
  const [first, second, ...others] = free;
  const [p1, p2, p3, ...stay] = prints.filter((p) => /^[A-Z]+\d+$/.test(p.ref));
  const moved = group(h, peer, () => ses(session([{ ...second, width: second.width + 100000 }, ...others], [{ ...p1, x: p1.x + 5e6 }, { ...p2, angle: p2.angle + 90 }, { ...p3, back: !p3.back }, ...stay])));
  const place = (t, ref) => placeOf([...t.matchAll(/^\t\(footprint "[^"]*"\n([\s\S]*?)^\t\)/gm)].map((m) => m[1]).find((x) => x.includes(`"Reference" "${ref}"`)));
  const near = (a, b) => Math.abs(a - b) < 200;
  const turned = (a, b) => Math.abs(((((a - b) % 360) + 540) % 360) - 180) < 0.01;
  const now = moved.after ? [p1, p2, p3].map((p) => place(moved.after, p.ref)) : [];
  check(
    `${stem}: a track left out, one wider, and parts moved, turned, and on the other side: one op group, the same in a copy, and undone`,
    !moved.wrong && moved.r.moved === 3 && moved.r.added === 1 && moved.r.removed === rest + 2 && near(now[0].x, p1.x + 5e6) && near(now[0].y, p1.y) && turned(now[1].angle, p2.angle + 90) && near(now[1].x, p2.x) && now[2].back === !p3.back && near(now[2].x, p3.x),
    { wrong: moved.wrong, r: { ...moved.r, ops: moved.r.ops?.length }, now, was: [p1, p2, p3], rest },
  );
  const routes = ses(session(free, [{ ...p1, x: p1.x + 5e6 }]), {});
  check(`${stem}: without places asked for, no part moves`, routes.ok && routes.moved === 0);
  if (routes.ops?.length) core.collabApply(h, back(routes.ops), false);
  for (const [what, t] of [["a DSN", dsn.text], ["nothing", ""], ["half a session", session(free, [{ ...p1, x: 0 }]).slice(0, -400)]]) {
    const r = ses(t);
    check(`${stem}: ${what} is no session, and changes nothing`, r.ok === false && !!r.error && text(h) === start, { ...r, ops: r.ops?.length, same: text(h) === start });
  }
}

console.error(`${passed} of ${passed + failed} checks passed`);
process.exit(failed ? 1 : 0);
