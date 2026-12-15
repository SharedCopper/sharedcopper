#!/usr/bin/env python3
"""The DRC panel's exclusions as KiCad reads them (scripts/drc/smoke.sh). For each project, the final drc step's
files (the board as the session saves it, the board's project file with the exclusion set): the pristine
kicad-cli's DRC (`pcb drc --format json --units mm --severity-all`) on them lists as many excluded violations as our
core's report of the same files, and as the last pcbDrc run on the live board.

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


def write_project(directory, name, text):
    """The project file KiCad gets, as a download writes it: SharedCopper's key taken out, its custom rules as
    <name>.kicad_dru."""
    doc = json.loads(text)
    rules = doc.pop("sharedcopper", {}).get("design_rules")
    with open(os.path.join(directory, name + ".kicad_pro"), "w", encoding="utf-8", newline="") as f:
        f.write(json.dumps(doc, indent=2) + "\n")
    if rules:
        with open(os.path.join(directory, name + ".kicad_dru"), "w", encoding="utf-8", newline="") as f:
            f.write(rules)
    return doc


def excluded(report):
    return sum(1 for k in ("violations", "unconnected_items", "schematic_parity")
               for v in report.get(k, []) if v.get("excluded"))


for pcb in boards:
    name = os.path.basename(pcb)[: -len(".kicad_pcb")]
    print(f"== {name}")
    steps = json.load(open(os.path.join(sync, f"sync-native-{name}.json"), encoding="utf-8"))["steps"]
    drc_step = [s for s in steps if s.get("do") == "drc"][-1]
    panel = [s for s in steps if s.get("do") == "pcbDrc" and s.get("action") == "run"][-1]["drc"]

    final_dir = os.path.join(work, name)
    shutil.copytree(os.path.dirname(pcb), final_dir)
    shutil.copyfile(os.path.join(sync, f"sync-native-{name}.json.copy0.kicad_pcb"), os.path.join(final_dir, name + ".kicad_pcb"))
    doc = write_project(final_dir, name, drc_step["projectFile"])
    held = doc.get("board", {}).get("design_settings", {}).get("drc_exclusions", [])
    out = os.path.join(final_dir, "drc-kicad-cli.json")
    env = dict(os.environ, KICAD_CONFIG_HOME=cfg, LD_LIBRARY_PATH=cli_lib)
    r = subprocess.run([cli, "pcb", "drc", "--format", "json", "--units", "mm", "--severity-all", "-o", out,
                        os.path.join(final_dir, name + ".kicad_pcb")], capture_output=True, text=True, env=env)
    if not os.path.exists(out):
        print(f"  kicad-cli exit {r.returncode}: {(r.stdout + r.stderr).strip()[-400:]}")
        failed = True
        continue
    theirs = excluded(json.load(open(out, encoding="utf-8")))
    ours = excluded(drc_step["report"])
    live = panel.get("excluded")
    comments = sorted(e.get("comment", "") for e in held if isinstance(e, dict))
    ok = theirs == ours == live and theirs > 0
    print(f"  project file: {len(held)} exclusions, comments {comments}")
    print(f"  excluded violations: kicad-cli {theirs}, ours on the same files {ours}, the panel's last run {live}"
          f" {'(the same)' if ok else 'DIFFER'}")
    failed |= not ok

print("ORACLE:", "FAIL" if failed else "PASS")
sys.exit(1 if failed else 0)
