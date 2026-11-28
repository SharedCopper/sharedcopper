#!/usr/bin/env python3
"""Find and Replace's result as KiCad reads it (scripts/sch-find/smoke.sh). For each project, the final files
(the project as uploaded with the server copy's sheet files) through the pristine kicad-cli's XML netlist
(`sch export python-bom`): its nets (names and classes) and components' references equal our core's XML of
the same state (the smoke's last step), and the replaced power net is there (GND_A).

  oracle.py <kicad-cli> <oracle lib dir> <sync dir> <work dir> <project .kicad_pcb ...>
Exit 1 when one check fails."""
import json
import os
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET

cli, cli_lib, sync, work, boards = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5:]
failed = False

cfg = os.path.join(work, "cfg")
for v in (cfg, os.path.join(cfg, "10.99")):
    os.makedirs(v, exist_ok=True)
    open(os.path.join(v, "fp-lib-table"), "w").write("(fp_lib_table\n  (version 7)\n)\n")
    open(os.path.join(v, "sym-lib-table"), "w").write("(sym_lib_table\n  (version 7)\n)\n")


def summary(text):
    x = ET.fromstring(text)
    nets = {n.get("name"): n.get("class") for n in x.iter("net")}
    refs = sorted(c.get("ref") for c in x.iter("comp"))
    return nets, refs


for pcb in boards:
    name = os.path.basename(pcb)[: -len(".kicad_pcb")]
    print(f"== {name}")
    final_dir = os.path.join(work, name)
    shutil.copytree(os.path.dirname(pcb), final_dir)
    saved = json.load(open(os.path.join(sync, f"sync-native-{name}.json.copy1.sch.json"), encoding="utf-8"))
    for rel, text in saved.items():
        with open(os.path.join(final_dir, rel), "w", encoding="utf-8", newline="") as f:
            f.write(text)
    top = json.load(open(os.path.join(sync, f"sync-native-{name}.json"), encoding="utf-8"))["steps"]
    ours = [s for s in top if s.get("do") == "bomXml"][-1]["result"]["text"]
    out = os.path.join(final_dir, "netlist-kicad-cli.xml")
    env = dict(os.environ, KICAD_CONFIG_HOME=cfg, LD_LIBRARY_PATH=cli_lib)
    r = subprocess.run([cli, "sch", "export", "python-bom", "-o", out, os.path.join(final_dir, name + ".kicad_sch")],
                       capture_output=True, text=True, env=env)
    if not os.path.exists(out):
        print(f"  kicad-cli exit {r.returncode}: {(r.stdout + r.stderr).strip()[-300:]}")
        failed = True
        continue
    theirs_nets, theirs_refs = summary(open(out, encoding="utf-8").read())
    ours_nets, ours_refs = summary(ours)
    eq = theirs_nets == ours_nets and theirs_refs == ours_refs
    # (the power symbols' net is GND_A now; a hidden power pin named GND still makes a GND net of its own)
    replaced = "GND_A" in theirs_nets
    print(f"  netlist: {len(theirs_nets)} nets, {len(theirs_refs)} components; ours {'==' if eq else '!='} kicad-cli; "
          f"GND_A: {'yes' if replaced else 'NO'}")
    if not eq:
        diff = sorted(set(theirs_nets.items()) ^ set(ours_nets.items()))[:8]
        print(f"     differ: {diff}; refs {sorted(set(theirs_refs) ^ set(ours_refs))[:8]}")
    failed |= not eq or not replaced

print("ORACLE:", "FAIL" if failed else "PASS")
sys.exit(1 if failed else 0)
