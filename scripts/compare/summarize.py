#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Summarize scripts/compare/run.sh output: byte identity per board/job, DRC report equality,
and timings. Usage: summarize.py <build/compare dir>. Writes diffs next to the runs."""

import csv
import difflib
import hashlib
import json
import sys
from pathlib import Path

root = Path(sys.argv[1])
runs = root / "runs"
SIDES = ["oracle", "native", "wasm"]


def sha(p: Path):
    return hashlib.sha256(p.read_bytes()).hexdigest()[:12] if p.exists() else None


def drc_norm(p: Path):
    if not p.exists():
        return None
    d = json.loads(p.read_text())
    for k in ("date", "kicad_version", "source"):
        d.pop(k, None)
    for k in ("violations", "unconnected_items", "schematic_parity"):
        if k in d:
            d[k] = sorted(d[k], key=lambda v: json.dumps(v, sort_keys=True))
    return d


def drc_counts(d):
    if d is None:
        return "-"
    return "%d/%d" % (len(d.get("violations", [])), len(d.get("unconnected_items", [])))


rows = list(csv.DictReader(open(root / "results.tsv"), delimiter="\t"))
by = {(r["board"], r["side"], r["job"]): r for r in rows}
boards = list(dict.fromkeys(r["board"] for r in rows))

print("== Byte identity of the saved .kicad_pcb (vs oracle kicad-cli)")
print("%-22s %-8s %-8s %-8s %s" % ("board", "job", "native", "wasm", "native==wasm"))
for b in boards:
    for job in ("upgrade", "fill"):
        h = {s: sha(runs / b / s / job / (b + ".kicad_pcb")) for s in SIDES}
        verdict = {}
        for s in ("native", "wasm"):
            if h[s] is None or h["oracle"] is None:
                verdict[s] = "missing"
            elif h[s] == h["oracle"]:
                verdict[s] = "IDENTICAL"
            else:
                a = (runs / b / "oracle" / job / (b + ".kicad_pcb")).read_text(errors="replace").splitlines()
                c = (runs / b / s / job / (b + ".kicad_pcb")).read_text(errors="replace").splitlines()
                diff = list(difflib.unified_diff(a, c, "oracle", s, n=1, lineterm=""))
                (runs / b / s / job / "vs-oracle.diff").write_text("\n".join(diff) + "\n")
                changed = sum(1 for l in diff if l.startswith(("+", "-")) and not l.startswith(("+++", "---")))
                verdict[s] = "DIFF(%d)" % changed
        nw = "yes" if h["native"] and h["native"] == h["wasm"] else "no"
        print("%-22s %-8s %-8s %-8s %s" % (b, job, verdict["native"], verdict["wasm"], nw))

print()
print("== DRC report (JSON without date/version/source; violations/unconnected)")
for b in boards:
    for job in ("drc", "fill"):
        d = {s: drc_norm(runs / b / s / job / "drc.json") for s in SIDES}
        eq = {s: ("EQUAL" if d[s] is not None and d[s] == d["oracle"] else "DIFFERENT") for s in ("native", "wasm")}
        print("%-22s %-5s oracle=%s native=%s %s wasm=%s %s" % (
            b, job, drc_counts(d["oracle"]), drc_counts(d["native"]), eq["native"],
            drc_counts(d["wasm"]), eq["wasm"]))

print()
print("== Wall time per job, ms (process start to exit, includes init and load)")
print("%-22s %-8s %10s %10s %10s" % ("board", "job", "oracle", "native", "wasm"))
for b in boards:
    for job in ("upgrade", "drc", "fill"):
        cells = []
        for s in SIDES:
            r = by.get((b, s, job))
            cells.append(r["wall_ms"] + ("" if r and r["ok"] == "ok" else "!") if r else "-")
        print("%-22s %-8s %10s %10s %10s" % (b, job, *cells))

print()
print("== Harness phase timings, ms (native | wasm): load, zone fill, DRC tests")
for b in boards:
    out = []
    for s in ("native", "wasm"):
        def phase(job, key):
            r = by.get((b, s, job))
            try:
                return "%.0f" % json.loads(r["harness_result"])["result"]["timings_ms"][key]
            except Exception:
                return "-"
        out.append("load %s, fill %s, drc %s" % (phase("upgrade", "load"), phase("fill", "fill"),
                                                 phase("drc", "drc_tests")))
    print("%-22s native: %-38s wasm: %s" % (b, out[0], out[1]))

print()
print("== Board stats (from the native harness)")
for b in boards:
    r = by.get((b, "native", "upgrade"))
    try:
        st = json.loads(r["harness_result"])["result"]
        st.pop("timings_ms", None)
        size = (runs / b / "oracle" / "upgrade" / (b + ".kicad_pcb")).stat().st_size
        print("%-22s %8.1f KB  %s" % (b, size / 1024, json.dumps(st)))
    except Exception:
        print("%-22s -" % b)
