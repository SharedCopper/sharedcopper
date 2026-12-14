// SPDX-License-Identifier: AGPL-3.0-or-later
// Checks a scripted selection run (scripts/selection/smoke.sh): the native and the wasm harness
// must give the same answer at every step, and each step's answer must meet the expectation the
// planner wrote (selection-plan.mjs). Prints one line per expectation; exit 1 on any failure.
//
//   node selection-check.mjs <script.json> <native.json> <wasm.json> [report.json]

import { readFileSync, writeFileSync } from "node:fs";

const [scriptPath, nativePath, wasmPath, reportPath] = process.argv.slice(2);
const script = JSON.parse(readFileSync(scriptPath, "utf8"));
const native = JSON.parse(readFileSync(nativePath, "utf8"));
const wasm = JSON.parse(readFileSync(wasmPath, "utf8"));
const checks = [];
const check = (name, ok, extra) => {
  checks.push({ name, ok: !!ok, ...(ok ? {} : { extra }) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + JSON.stringify(extra).slice(0, 600)}`);
};

check("both runs completed every step", native.ok && wasm.ok && native.steps.length === script.steps.length && wasm.steps.length === script.steps.length,
  { native: native.steps?.length, wasm: wasm.steps?.length, script: script.steps.length });

let differ = 0;
const examples = [];
native.steps.forEach((n, i) => {
  const a = JSON.stringify(n.result), b = JSON.stringify(wasm.steps[i]?.result);
  if (a !== b) {
    differ++;
    if (examples.length < 5) examples.push({ step: i, label: script.steps[i].label, op: script.steps[i].op, native: n.result, wasm: wasm.steps[i]?.result });
  }
});
check(`native and wasm agree on all ${native.steps.length} steps`, differ === 0, { differ, examples });

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
script.steps.forEach((s, i) => {
  if (!s.expect) return;
  const r = wasm.steps[i]?.result ?? {};
  const sel = r.selection ?? [];
  const e = s.expect;
  const fails = [];
  // The order of a selection is not KiCad's to keep (SELECTION sorts by address): compare as sets
  const sorted = (xs) => [...xs].sort();
  if (e.selection && !same(sorted(sel), sorted(e.selection))) fails.push({ selection: sel, want: e.selection });
  for (const k of e.includes ?? []) if (!sel.includes(k)) fails.push({ missing: k, selection: sel });
  const offered = (r.pending?.candidates ?? []).map((c) => c.kiid);
  for (const k of e.excludes ?? []) if (sel.includes(k) || offered.includes(k)) fails.push({ unwanted: k, selection: sel, offered });
  for (const key of ["action", "mode", "additive", "subtractive", "hover", "promoted", "properties", "cleared", "lockedFiltered", "grew"])
    if (key in e && r[key] !== e[key]) fails.push({ [key]: r[key], want: e[key] });
  if (e.items && !same(sorted(r.items ?? []), sorted(e.items))) fails.push({ items: r.items, want: e.items });
  for (const c of e.rejected ?? []) if (!(r.rejected ?? []).includes(c)) fails.push({ rejected: r.rejected, want: c });
  if (e.pending) {
    const got = (r.pending?.candidates ?? []).map((c) => c.kiid);
    for (const k of e.pending) if (!got.includes(k)) fails.push({ pending: got, want: k });
  }
  if (e.filter) for (const [k, v] of Object.entries(e.filter)) if (r.filter?.[k] !== v) fails.push({ filter: k, got: r.filter?.[k], want: v });
  check(`step ${i} ${s.op}: ${s.label ?? ""}`, fails.length === 0, fails);
});

if (reportPath) writeFileSync(reportPath, JSON.stringify({ board: script.board, steps: script.steps.length, checks }, null, 1));
process.exit(checks.every((c) => c.ok) ? 0 : 1);
