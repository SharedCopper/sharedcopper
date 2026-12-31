#!/usr/bin/env python3
"""Schematic Setup's settings as KiCad reads them (scripts/sch-setup/smoke.sh). For each project:
  1. the final files (the project as uploaded with the server copy's sheet files and project file) hold
     every page's last state under KiCad's own keys (schematic.*, erc.*, net_settings.*, the file's own), the
     root sheet file the net chains and embedded files; the pristine kicad-cli's XML netlist (`sch export
     python-bom`) of the final files gives every net the class, and lists the net chains, as our core's;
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
import xml.etree.ElementTree as ET
from collections import Counter

cli, cli_lib, harness, sync, work, boards = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5], sys.argv[6:]
failed = False

# Which settings object holds each page in the project file (the net chains and embedded files are the
# root sheet file's; the page settings are every sheet file's, and the drawing sheet's name the project's)
OWNERS = {"sch-formatting": ["schematic"], "annotation": ["schematic"], "symbol-parity": ["schematic"],
          "erc-severities": ["erc"], "erc-pin-map": ["erc"], "field-templates": [], "net-settings": ["net_settings"],
          "bus-aliases": [], "text-variables": [], "simulation": ["schematic", "ngspice"]}
SHEET_PAGES = ("net-chains", "embedded-files", "sch-page")
TITLE_KEYS = {"title": "title", "date": "date", "rev": "rev", "company": "company"}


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
    top = json.load(open(os.path.join(sync, f"sync-native-{name}.json"), encoding="utf-8"))["steps"]
    steps = [s for s in top if s.get("do") == "sch"][0]["sch"]["steps"]
    pages = [s for s in steps if s.get("do") == "setupState"][-1]["pages"]
    pro = json.load(open(os.path.join(final_dir, name + ".kicad_pro"), encoding="utf-8"))
    missing = []
    checked = 0
    for kiid, state in pages.items():
        if kiid in SHEET_PAGES:
            continue
        base = pro
        for k in OWNERS[kiid]:
            base = base.get(k, {})
        if kiid == "net-settings":
            # (the state keys the classes by name; the file lists them)
            base = dict(base, classes={c["name"]: c for c in base.get("classes", [])})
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

    # 1b. The root sheet file holds the net chains and embedded files of the last state
    root = open(os.path.join(final_dir, name + ".kicad_sch"), encoding="utf-8").read()
    sheet_missing = [f"net chain {c}" for c in pages["net-chains"]["chains"] if f'(net_chain "{c}"' not in root]
    files = pages["embedded-files"]["files"]
    sheet_missing += [f"embedded file {f}" for f in files if f'(name "{f}")' not in root]
    fonts = pages["embedded-files"]["embedded_fonts"]
    if ("(embedded_fonts yes)" in root) != fonts:
        sheet_missing.append(f"embedded_fonts {fonts}")

    # Every sheet file's paper and title block, and the project's drawing sheet
    page = pages["sch-page"]
    if pro.get("schematic", {}).get("page_layout_descr_file", "") != page["drawing_sheet"]:
        sheet_missing.append(f"drawing sheet {page['drawing_sheet']}")
    for rel, sheet in page["sheets"].items():
        text = open(os.path.join(final_dir, rel), encoding="utf-8").read()
        want = [f'(paper "{sheet["paper"]["type"]}"']
        for k, v in sheet["title_block"].items():
            quoted = json.dumps(v, ensure_ascii=False)
            if v:
                want.append(f"({TITLE_KEYS[k]} {quoted})" if k in TITLE_KEYS else f"(comment {k.split('_')[1]} {quoted})")
        sheet_missing += [f"{rel} {w}" for w in want if w not in text]
    print(f"  root sheet: {len(pages['net-chains']['chains'])} net chains, {len(files)} embedded files, "
          f"embedded fonts {'on' if fonts else 'off'}: {'as the last state' if not sheet_missing else 'MISSING ' + ', '.join(sheet_missing)}")
    failed |= bool(sheet_missing)

    # 1c. KiCad's XML netlist of the final files: each net's class and the net chains, as our core's
    ours = [s for s in top if s.get("do") == "bomXml"][-1]["result"]["text"]
    xml_out = os.path.join(final_dir, "netlist-kicad-cli.xml")
    env = dict(os.environ, KICAD_CONFIG_HOME=os.path.join(work, "cfg", "kicad-cli"), LD_LIBRARY_PATH=cli_lib)
    r = subprocess.run([cli, "sch", "export", "python-bom", "-o", xml_out, os.path.join(final_dir, name + ".kicad_sch")],
                       capture_output=True, text=True, env=env)
    if not os.path.exists(xml_out):
        print(f"  netlist: kicad-cli exit {r.returncode}: {(r.stdout + r.stderr).strip()[-300:]}")
        failed = True
    else:
        def classes(text):
            x = ET.fromstring(text)
            nets = {n.get("name"): n.get("class") for n in x.iter("net")}
            chains = sorted((c.get("name"), c.get("net_class"), c.get("net_chain_class")) for c in x.iter("net_chain"))
            return nets, chains
        theirs_nets, theirs_chains = classes(open(xml_out, encoding="utf-8").read())
        ours_nets, ours_chains = classes(ours)
        counts = Counter(theirs_nets.values())
        eq = theirs_nets == ours_nets and theirs_chains == ours_chains
        print(f"  netlist: {len(theirs_nets)} nets ({', '.join(f'{c} {n}' for c, n in sorted(counts.items(), key=str))}), "
              f"{len(theirs_chains)} chains; ours {'==' if eq else '!='} kicad-cli")
        if not eq:
            failed = True
            diff = {k: (ours_nets.get(k), theirs_nets.get(k)) for k in set(ours_nets) | set(theirs_nets) if ours_nets.get(k) != theirs_nets.get(k)}
            print(f"     nets differ (ours, kicad-cli): {dict(list(diff.items())[:6])}; chains {ours_chains} vs {theirs_chains}"[:600])
        # (a net's class is KiCad 10's effective one: "HighSpeed,Default" for a pattern's class on top)
        if not any("HighSpeed" in (c or "").split(",") for c in counts):
            print("     no net took the HighSpeed class")
            failed = True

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
