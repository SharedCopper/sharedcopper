#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Summarize scripts/compare/sch-suite.sh output: byte identity of every saved sheet, ERC report and
netlist equality (oracle kicad-cli vs native vs wasm harness), the connection graph native vs wasm,
timings. Usage: sch-summarize.py <build/compare-sch dir>. Writes diffs next to the runs."""

import csv
import hashlib
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

root = Path(sys.argv[1])
runs = root / "runs"
SIDES = ["oracle", "native", "wasm"]
UID = re.compile(r'"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"')


def read(p: Path):
    return p.read_bytes() if p.exists() else None


def erc_norm(p: Path):
    if not p.exists():
        return None
    d = json.loads(p.read_text())
    for k in ("date", "kicad_version", "source"):
        d.pop(k, None)
    return d


def erc_count(d):
    if d is None:
        return None
    return sum(len(s.get("violations", [])) for s in d.get("sheets", []))


SHEETFILE = re.compile(r'(\(name "Sheetfile"\)\s*\(value ")(?:[^"]*/)?([^"/]*")')


def net_norm(p: Path):
    """The netlist without the design header's absolute source path, export time and program
    version (the harness is built from the patched tree, so its version string differs)."""
    if not p.exists():
        return None
    t = p.read_text()
    head = t.find("(sheet")
    top = t[:head]
    top = re.sub(r'\(source "[^"]*"\)', '(source "-")', top, count=1)
    top = re.sub(r'\(date "[^"]*"\)', '(date "-")', top, count=1)
    top = re.sub(r'\(tool "[^"]*"\)', '(tool "-")', top, count=1)
    # A root sheet loaded without a project names its file as given on the command line, so its
    # symbols' Sheetfile carries the run's directory: keep only the file name.
    return top + SHEETFILE.sub(r"\1\2", t[head:])


def diff_kind(a: bytes, b: bytes):
    """'uuid' if only UUIDs differ, else 'content'."""
    sa, sb = a.decode(errors="replace"), b.decode(errors="replace")
    return "uuid" if UID.sub("U", sa) == UID.sub("U", sb) else "content"


def write_diff(a: str, b: str, name_a: str, name_b: str, out: Path):
    """GNU diff's unified diff (Myers, linear in practice: Python's difflib takes minutes on the big sheets)."""
    with tempfile.TemporaryDirectory() as t:
        pa, pb = Path(t) / "a", Path(t) / "b"
        pa.write_text(a)
        pb.write_text(b)
        r = subprocess.run(["diff", "-U2", "--label", name_a, "--label", name_b, str(pa), str(pb)],
                           capture_output=True, text=True, errors="replace")
    if r.returncode > 1:
        raise RuntimeError(f"diff {name_a} {name_b}: {r.stderr.strip()}")
    out.write_text(r.stdout if r.stdout.endswith("\n") else r.stdout + "\n")


rows = list(csv.DictReader(open(root / "results.tsv"), delimiter="\t"))
by = {(r["project"], r["side"], r["job"], r["file"]): r for r in rows}
projects = list(dict.fromkeys(r["project"] for r in rows))
failed = [r for r in rows if r["ok"] != "ok"]

totals = {"files": 0, "native_id": 0, "wasm_id": 0, "nw_id": 0, "erc_eq": 0, "net_eq": 0, "nets_nw": 0}

print("== Load -> save (`sch upgrade --force` on each sheet file) vs oracle kicad-cli")
print("%-30s %5s %16s %16s %14s" % ("project", "files", "native==oracle", "wasm==oracle", "native==wasm"))
for p in projects:
    files = sorted({r["file"] for r in rows if r["project"] == p and r["job"] == "upgrade"})
    nid = wid = nw = 0
    notes = []
    for f in files:
        out = {s: read(runs / p / s / "upgrade" / (f + ".d") / f) for s in SIDES}
        if out["oracle"] is not None and out["native"] == out["oracle"]:
            nid += 1
        elif out["oracle"] is not None and out["native"] is not None:
            notes.append("native %s: %s" % (f, diff_kind(out["oracle"], out["native"])))
            write_diff(out["oracle"].decode(errors="replace"), out["native"].decode(errors="replace"), "oracle",
                       "native", runs / p / "native" / "upgrade" / (f + ".d") / "vs-oracle.diff")
        if out["oracle"] is not None and out["wasm"] == out["oracle"]:
            wid += 1
        elif out["oracle"] is not None and out["wasm"] is not None:
            notes.append("wasm %s: %s" % (f, diff_kind(out["oracle"], out["wasm"])))
            write_diff(out["oracle"].decode(errors="replace"), out["wasm"].decode(errors="replace"), "oracle",
                       "wasm", runs / p / "wasm" / "upgrade" / (f + ".d") / "vs-oracle.diff")
        if out["native"] is not None and out["native"] == out["wasm"]:
            nw += 1
    totals["files"] += len(files)
    totals["native_id"] += nid
    totals["wasm_id"] += wid
    totals["nw_id"] += nw
    print("%-30s %5d %16s %16s %14s" % (p, len(files), "%d/%d" % (nid, len(files)), "%d/%d" % (wid, len(files)),
                                         "%d/%d" % (nw, len(files))))
    for n in notes:
        print("    DIFF " + n)

print()
print("== ERC (JSON without date/version/source): violation count per side, report equality")
print("%-30s %7s %7s %7s %14s %14s %13s" % ("project", "oracle", "native", "wasm", "native==oracle", "wasm==oracle",
                                            "native==wasm"))
for p in projects:
    d = {s: erc_norm(runs / p / s / "erc" / "erc.json") for s in SIDES}
    eqn = d["native"] is not None and d["native"] == d["oracle"]
    eqw = d["wasm"] is not None and d["wasm"] == d["oracle"]
    nw = d["native"] is not None and d["native"] == d["wasm"]
    totals["erc_eq"] += int(eqn and eqw and nw)
    print("%-30s %7s %7s %7s %14s %14s %13s" % (p, *(str(erc_count(d[s])) for s in SIDES),
                                                 "EQUAL" if eqn else "DIFFERENT", "EQUAL" if eqw else "DIFFERENT",
                                                 "yes" if nw else "no"))
    for s in ("native", "wasm"):
        if d[s] is not None and d["oracle"] is not None and d[s] != d["oracle"]:
            write_diff(json.dumps(d["oracle"], indent=1, sort_keys=True), json.dumps(d[s], indent=1, sort_keys=True),
                       "oracle", s, runs / p / s / "erc" / "vs-oracle.diff")

print()
print("== Netlist (KiCad s-expression, header source/date/tool normalized) and connection graph")
print("%-30s %14s %14s %13s %6s %18s" % ("project", "native==oracle", "wasm==oracle", "native==wasm", "nets",
                                         "graph native==wasm"))
for p in projects:
    n = {s: net_norm(runs / p / s / "netlist" / "out.net") for s in SIDES}
    eqn = n["native"] is not None and n["native"] == n["oracle"]
    eqw = n["wasm"] is not None and n["wasm"] == n["oracle"]
    nw = n["native"] is not None and n["native"] == n["wasm"]
    totals["net_eq"] += int(eqn and eqw and nw)
    g = {s: read(runs / p / s / "nets" / "nets.json") for s in ("native", "wasm")}
    gnw = g["native"] is not None and g["native"] == g["wasm"]
    totals["nets_nw"] += int(gnw)
    nets = len(json.loads(g["native"])) if g["native"] else "-"
    print("%-30s %14s %14s %13s %6s %18s" % (p, "EQUAL" if eqn else "DIFFERENT", "EQUAL" if eqw else "DIFFERENT",
                                              "yes" if nw else "no", nets, "yes" if gnw else "no"))
    for s in ("native", "wasm"):
        if n[s] is not None and n["oracle"] is not None and n[s] != n["oracle"]:
            write_diff(n["oracle"], n[s], "oracle", s, runs / p / s / "netlist" / "vs-oracle.diff")

print()
print("== Wall time per job, ms (process start to exit; upgrade = the root sheet's file)")
print("%-30s %-8s %8s %8s %8s" % ("project", "job", "oracle", "native", "wasm"))
for p in projects:
    for job in ("upgrade", "erc", "netlist"):
        cells = []
        for s in SIDES:
            r = by.get((p, s, job, p + ".kicad_sch"))
            cells.append((r["wall_ms"] + ("" if r["ok"] == "ok" else "!")) if r else "-")
        print("%-30s %-8s %8s %8s %8s" % (p, job, *cells))

print()
print("== Harness phase timings, ms (native | wasm): load, ERC, netlist")
for p in projects:
    out = []
    for s in ("native", "wasm"):
        def phase(job, key):
            r = by.get((p, s, job, p + ".kicad_sch"))
            try:
                return "%.0f" % json.loads(r["harness_result"])["result"]["timings_ms"][key]
            except Exception:
                return "-"
        out.append("load %s, erc %s, netlist %s" % (phase("erc", "load"), phase("erc", "erc"),
                                                    phase("netlist", "netlist")))
    print("%-30s native: %-32s wasm: %s" % (p, out[0], out[1]))

print()
print("== Schematic stats (native harness, root loaded with the hierarchy)")
for p in projects:
    r = by.get((p, "native", "erc", p + ".kicad_sch"))
    try:
        st = json.loads(r["harness_result"])["result"]
        st.pop("timings_ms", None)
        print("%-30s %s" % (p, json.dumps(st)))
    except Exception:
        print("%-30s -" % p)

print()
print("== Embind API (kicad-web-core.mjs, virtual filesystem) vs oracle")
emb = root / "embind.jsonl"
for line in (emb.read_text().splitlines() if emb.exists() else []):
    try:
        j = json.loads(line)
        print("%-34s save=%s erc=%s netlist=%s netlist==native=%s  ms=%s" % (
            j["project"], j["saveMatchesOracle"], j["ercMatchesOracle"], j["netlistMatchesOracle"],
            j.get("netlistMatchesNative"), {k: round(v) for k, v in j["ms"].items()}))
    except Exception:
        print("  (unparsed) " + line[:200])

print()
print("== Totals")
print("sheet files: %d; native==oracle %d, wasm==oracle %d, native==wasm %d" % (
    totals["files"], totals["native_id"], totals["wasm_id"], totals["nw_id"]))
print("projects: %d; ERC all-equal %d, netlist all-equal %d, connection graph native==wasm %d" % (
    len(projects), totals["erc_eq"], totals["net_eq"], totals["nets_nw"]))
print("failed runs: %d" % len(failed))
for r in failed:
    print("  %s %s %s %s %s" % (r["project"], r["side"], r["job"], r["file"], r["ok"]))
