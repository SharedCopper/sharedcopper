#!/usr/bin/env python3
"""Schematic Setup's settings as KiCad reads them (scripts/sch-setup/smoke.sh). For each project:
  1. the final files (the project as uploaded with the server copy's sheet files and project file) hold
     every page's last state under KiCad's own keys (schematic.*, erc.*, the file's own);
  2. ERC on the original and on the final files, by the pristine kicad-cli (`sch erc --format json --units mm
     --severity-all`) and by the native harness (`core-harness sch erc`, KiCad's ERC in our core): the
     reports are equal (JSON without date, version and source), and the final one differs from the
     original (the severities and the pin map changed what ERC reports).

  oracle.py <kicad-cli> <oracle lib dir> <core-harness> <sync dir> <work dir> <project .kicad_pcb ...>
Exit 1 when one check fails."""
import json
import os
import shutil
import subprocess
import sys
from collections import Counter

cli, cli_lib, harness, sync, work, boards = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5], sys.argv[6:]
failed = False

# Which settings object holds each page in the project file
OWNERS = {"sch-formatting": ["schematic"], "annotation": ["schematic"], "symbol-parity": ["schematic"],
          "erc-severities": ["erc"], "erc-pin-map": ["erc"], "field-templates": []}


def leaves(value, at=()):
    if isinstance(value, dict):
        for k, v in value.items():
            yield from leaves(v, at + (k,))
    else:
        yield at, value


def same(a, b):
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool) and not isinstance(b, bool):
        return abs(a - b) <= 1e-9 * max(1.0, abs(a), abs(b))
    return a == b


def erc(side, project_dir, name):
    out = os.path.join(project_dir, f"erc-{side}.json")
    sch = os.path.join(project_dir, name + ".kicad_sch")
    env = dict(os.environ)
    env["KICAD_CONFIG_HOME"] = os.path.join(work, "cfg", side)
    if side == "kicad-cli":
        env["LD_LIBRARY_PATH"] = cli_lib
        args = [cli, "sch", "erc", "--format", "json", "--units", "mm", "--severity-all", "-o", out, sch]
    else:
        env.pop("LD_LIBRARY_PATH", None)
        args = [harness, "sch", "erc", sch, out]
    r = subprocess.run(args, capture_output=True, text=True, env=env)
    if not os.path.exists(out):
        return None, f"{side} exit {r.returncode}: {(r.stdout + r.stderr).strip()[-400:]}"
    d = json.load(open(out, encoding="utf-8"))
    for k in ("date", "kicad_version", "source"):
        d.pop(k, None)
    return d, None


def tally(report):
    return Counter((v.get("type"), v.get("severity")) for s in report.get("sheets", []) for v in s.get("violations", []))


for side in ("kicad-cli", "harness"):
    for v in (os.path.join(work, "cfg", side), os.path.join(work, "cfg", side, "10.99")):
        os.makedirs(v, exist_ok=True)
        open(os.path.join(v, "kicad_advanced"), "w").write("MaximumThreads=8\n")
        open(os.path.join(v, "fp-lib-table"), "w").write("(fp_lib_table\n  (version 7)\n)\n")
        open(os.path.join(v, "sym-lib-table"), "w").write("(sym_lib_table\n  (version 7)\n)\n")

for pcb in boards:
    name = os.path.basename(pcb)[: -len(".kicad_pcb")]
    src_dir = os.path.dirname(pcb)
    print(f"== {name}")
    original_dir = os.path.join(work, name, "original")
    final_dir = os.path.join(work, name, "final")
    shutil.copytree(src_dir, original_dir)
    shutil.copytree(src_dir, final_dir)
    saved = json.load(open(os.path.join(sync, f"sync-native-{name}.json.copy1.sch.json"), encoding="utf-8"))
    for rel, text in saved.items():
        with open(os.path.join(final_dir, rel), "w", encoding="utf-8", newline="") as f:
            f.write(text)

    # 1. The project file holds the last Setup state of every page, under KiCad's keys
    steps = json.load(open(os.path.join(sync, f"sync-native-{name}.json"), encoding="utf-8"))["steps"][0]["sch"]["steps"]
    pages = [s for s in steps if s.get("do") == "setupState"][-1]["pages"]
    pro = json.load(open(os.path.join(final_dir, name + ".kicad_pro"), encoding="utf-8"))
    missing = []
    checked = 0
    for kiid, state in pages.items():
        base = pro
        for k in OWNERS[kiid]:
            base = base.get(k, {})
        for path, value in leaves(state):
            node = base
            for k in path:
                node = node.get(k) if isinstance(node, dict) else None
            checked += 1
            if node is None or not same(node, value):
                missing.append(f"{kiid} {'.'.join(OWNERS[kiid] + list(path))}: file {json.dumps(node)[:60]}, state {json.dumps(value)[:60]}")
    print(f"  project file: {checked - len(missing)}/{checked} settings as the last state")
    for m in missing[:8]:
        print(f"     {m}")
    failed |= bool(missing)

    # 2. ERC, KiCad's and ours, on the original and on the final files
    tallies = {}
    for label, d in (("original", original_dir), ("final", final_dir)):
        reports = {}
        for side in ("kicad-cli", "harness"):
            reports[side], err = erc(side, d, name)
            if err:
                print(f"  {label}: {err}")
                failed = True
        if None in reports.values():
            continue
        t = tally(reports["kicad-cli"])
        tallies[label] = t
        eq = reports["kicad-cli"] == reports["harness"]
        print(f"  {label:8} ERC: {sum(t.values())} violations ({sum(n for (k, s), n in t.items() if s == 'error')} errors), "
              f"harness {'==' if eq else '!='} kicad-cli")
        if not eq:
            failed = True
            th = tally(reports["harness"])
            print(f"     tallies differ: {dict((t - th) + (th - t))}"[:400])
    if len(tallies) == 2:
        changed = tallies["original"] != tallies["final"]
        print(f"  the settings changed ERC's report: {'yes' if changed else 'NO'}")
        if not changed:
            failed = True

print("ORACLE:", "FAIL" if failed else "PASS")
sys.exit(1 if failed else 0)
