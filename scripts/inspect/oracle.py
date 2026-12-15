#!/usr/bin/env python3
"""Board Statistics as KiCad computes them (scripts/inspect/smoke.sh). For each project, the board as the session
saved it at the end: the pristine kicad-cli's `pcb export stats --format json --units mm` with each set of the
dialog's options a stats step used gives the same report (without its metadata: date, generator, names) as our
core's last stats step with those options on the live board.

  oracle.py <kicad-cli> <oracle lib dir> <sync dir> <work dir> <project .kicad_pcb ...>
Exit 1 when one check fails."""
import json
import os
import shutil
import subprocess
import sys

cli, cli_lib, sync, work, boards = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5:]
failed = False

cfg = os.path.join(work, "cfg")
for v in (cfg, os.path.join(cfg, "10.99")):
    os.makedirs(v, exist_ok=True)
    open(os.path.join(v, "kicad_advanced"), "w").write("MaximumThreads=8\n")
    open(os.path.join(v, "fp-lib-table"), "w").write("(fp_lib_table\n  (version 7)\n)\n")
    open(os.path.join(v, "sym-lib-table"), "w").write("(sym_lib_table\n  (version 7)\n)\n")

FLAGS = {"excludeNoPads": "--exclude-footprints-without-pads", "subtractHoles": "--subtract-holes-from-board",
         "subtractHolesCopper": "--subtract-holes-from-copper"}


def first_difference(a, b, path=""):
    if type(a) is not type(b):
        return f"{path}: {a!r} vs {b!r}"
    if isinstance(a, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a or k not in b:
                return f"{path}/{k}: only in {'ours' if k in a else 'kicad-cli'}"
            d = first_difference(a[k], b[k], f"{path}/{k}")
            if d:
                return d
        return None
    if isinstance(a, list):
        if len(a) != len(b):
            return f"{path}: {len(a)} vs {len(b)} entries"
        for i, (x, y) in enumerate(zip(a, b)):
            d = first_difference(x, y, f"{path}[{i}]")
            if d:
                return d
        return None
    return None if a == b else f"{path}: {a!r} vs {b!r}"


for pcb in boards:
    name = os.path.basename(pcb)[: -len(".kicad_pcb")]
    print(f"== {name}")
    steps = json.load(open(os.path.join(sync, f"sync-native-{name}.json"), encoding="utf-8"))["steps"]
    by_options = {}
    for s in steps:
        if s.get("do") == "pcbInspect" and s.get("action") == "stats" and "stats" in s:
            by_options[json.dumps(s.get("options", {}), sort_keys=True)] = s["stats"]
    if not by_options:
        print("  no stats step")
        failed = True
        continue

    final_dir = os.path.join(work, name)
    shutil.copytree(os.path.dirname(pcb), final_dir)
    board = os.path.join(final_dir, name + ".kicad_pcb")
    shutil.copyfile(os.path.join(sync, f"sync-native-{name}.json.copy0.kicad_pcb"), board)
    # (a UTF-8 locale: the pristine kicad-cli writes "mm²" areas as "" under LC_ALL=C, which patch 0124 fixes)
    env = dict(os.environ, KICAD_CONFIG_HOME=cfg, LD_LIBRARY_PATH=cli_lib, LC_ALL="C.UTF-8")

    for i, (key, ours) in enumerate(sorted(by_options.items())):
        options = json.loads(key)
        out = os.path.join(final_dir, f"stats-{i}.json")
        args = [cli, "pcb", "export", "stats", "--format", "json", "--units", "mm", "-o", out]
        args += [flag for k, flag in FLAGS.items() if options.get(k)]
        r = subprocess.run(args + [board], capture_output=True, text=True, env=env)
        if not os.path.exists(out):
            print(f"  options {key}: kicad-cli exit {r.returncode}: {(r.stdout + r.stderr).strip()[-400:]}")
            failed = True
            continue
        theirs = json.load(open(out, encoding="utf-8"))
        theirs.pop("metadata", None)
        d = first_difference(ours, theirs)
        blank = [k for k, v in ours.get("board", {}).items() if v == ""]
        if d is None and blank:
            d = f"empty values: {', '.join(blank)}"
        total = theirs.get("components", {}).get("total", {}).get("total")
        print(f"  options {key}: {total} components, {len(theirs.get('drill_holes', []))} drill rows, "
              f"{'the same as kicad-cli' if d is None else 'DIFFER ' + d}")
        failed |= d is not None

print("ORACLE:", "FAIL" if failed else "PASS")
sys.exit(1 if failed else 0)
