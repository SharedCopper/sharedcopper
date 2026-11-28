#!/usr/bin/env python3
"""Board Setup's shared pages as KiCad reads them (scripts/board-setup/smoke.sh). For each project:
  1. the board's project file at the end (the drc step's) holds the net classes, assignments and text variables
     as the last piecesState, and so does the schematic's (both editors' copies of the one .kicad_pro);
  2. DRC: our core's after the steps, as the server's DRC job runs it (the drc step: the board as the session saves
     it, loaded with the board's project file) equals the pristine kicad-cli's (`pcb drc --format json --units mm
     --severity-all`) on those two files, and differs from kicad-cli's on the original files (the changes took
     effect).

  oracle.py <kicad-cli> <oracle lib dir> <sync dir> <work dir> <project .kicad_pcb ...>
Exit 1 when one check fails."""
import json
import os
import shutil
import subprocess
import sys
from collections import Counter

cli, cli_lib, sync, work, boards = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5:]
failed = False

cfg = os.path.join(work, "cfg")
for v in (cfg, os.path.join(cfg, "10.99")):
    os.makedirs(v, exist_ok=True)
    open(os.path.join(v, "kicad_advanced"), "w").write("MaximumThreads=8\n")
    open(os.path.join(v, "fp-lib-table"), "w").write("(fp_lib_table\n  (version 7)\n)\n")
    open(os.path.join(v, "sym-lib-table"), "w").write("(sym_lib_table\n  (version 7)\n)\n")


def same(a, b):
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool) and not isinstance(b, bool):
        return abs(a - b) <= 1e-9 * max(1.0, abs(a), abs(b))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(same(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(same(x, y) for x, y in zip(a, b))
    return a == b


def pieces_of(pro):
    """The shared pieces as the core's state has them (project_pieces.h): the classes keyed by name."""
    ns = pro.get("net_settings", {})
    return {
        "net-settings": {
            "classes": {c["name"]: c for c in ns.get("classes", [])},
            "netclass_patterns": ns.get("netclass_patterns"),
            "net_chain_classes": ns.get("net_chain_classes", {}),
        },
        "text-variables": {"text_variables": pro.get("text_variables", {})},
    }


def drc(directory, name):
    out = os.path.join(directory, "drc-kicad-cli.json")
    env = dict(os.environ, KICAD_CONFIG_HOME=cfg, LD_LIBRARY_PATH=cli_lib)
    r = subprocess.run([cli, "pcb", "drc", "--format", "json", "--units", "mm", "--severity-all", "-o", out,
                        os.path.join(directory, name + ".kicad_pcb")], capture_output=True, text=True, env=env)
    if not os.path.exists(out):
        return None, f"kicad-cli exit {r.returncode}: {(r.stdout + r.stderr).strip()[-400:]}"
    return json.load(open(out, encoding="utf-8")), None


def canonical(report):
    """The report without its order; a type at DRC_ENGINE's limit (ERROR_LIMIT 199, EXTENDED_ERROR_LIMIT 499: the
    first ones its threads find) as its count, as the drc step keeps it."""
    out = {"at_limit": dict(report.get("at_limit", {}))}
    for k in ("violations", "unconnected_items", "schematic_parity"):
        items = report.get(k, [])
        counts = Counter(v.get("type") for v in items)
        kept = []
        for v in items:
            if counts[v.get("type")] in (199, 499):
                out["at_limit"][v.get("type")] = counts[v.get("type")]
            else:
                kept.append(json.dumps(v, sort_keys=True))
        out[k] = sorted(kept)
    return out


def tally(report):
    return Counter(v.get("type") for v in report.get("violations", []))


for pcb in boards:
    name = os.path.basename(pcb)[: -len(".kicad_pcb")]
    print(f"== {name}")
    steps = json.load(open(os.path.join(sync, f"sync-native-{name}.json"), encoding="utf-8"))["steps"]
    last = [s for s in steps if s.get("do") == "piecesState"][-1]["pieces"]
    drc_step = [s for s in steps if s.get("do") == "drc"][-1]
    board_pro = json.loads(drc_step["projectFile"])

    # 1. Both copies of the project file hold the last state of the shared pieces
    sch_files = json.load(open(os.path.join(sync, f"sync-native-{name}.json.copy0.sch.json"), encoding="utf-8"))
    sch_pro = json.loads(sch_files[name + ".kicad_pro"])
    for label, pro in (("board", board_pro), ("schematic", sch_pro)):
        held = pieces_of(pro)
        bad = [k for k in last if not same(held[k], last[k])]
        print(f"  {label} project file: {', '.join(sorted(last))} {'as the last state' if not bad else 'DIFFER: ' + ', '.join(bad)}")
        if bad:
            failed = True
            for k in bad:
                print(f"     {k}: file {json.dumps(held[k])[:300]}")
                print(f"     {' ' * len(k)}  state {json.dumps(last[k])[:300]}")

    # 2. DRC: ours as the server runs it == kicad-cli's on the same files; != kicad-cli's on the original files
    original_dir = os.path.join(work, name, "original")
    final_dir = os.path.join(work, name, "final")
    shutil.copytree(os.path.dirname(pcb), original_dir)
    shutil.copytree(os.path.dirname(pcb), final_dir)
    shutil.copyfile(os.path.join(sync, f"sync-native-{name}.json.copy0.kicad_pcb"), os.path.join(final_dir, name + ".kicad_pcb"))
    with open(os.path.join(final_dir, name + ".kicad_pro"), "w", encoding="utf-8", newline="") as f:
        f.write(drc_step["projectFile"])
    theirs, err = drc(final_dir, name)
    before, err0 = drc(original_dir, name)
    if err or err0:
        print(f"  DRC: {err or err0}")
        failed = True
        continue
    ours = drc_step["report"]
    a, b = canonical(ours), canonical(theirs)
    eq = a == b
    t, t0 = tally(theirs), tally(before)
    limit = f" (at KiCad's limit, compared by count: {json.dumps(b['at_limit'], sort_keys=True)})" if b["at_limit"] else ""
    print(f"  DRC after the steps: {sum(t.values())} violations, {len(theirs.get('unconnected_items', []))} unconnected{limit}; "
          f"ours {'==' if eq else '!='} kicad-cli")
    if not eq:
        failed = True
        if a["at_limit"] != b["at_limit"]:
            print(f"     at the limit: ours {a['at_limit']}, kicad-cli {b['at_limit']}")
        for k in ("violations", "unconnected_items", "schematic_parity"):
            only_ours, only_theirs = set(a[k]) - set(b[k]), set(b[k]) - set(a[k])
            if only_ours or only_theirs:
                print(f"     {k}: {len(only_ours)} only ours, {len(only_theirs)} only kicad-cli")
                for x in sorted(only_ours)[:2]:
                    print(f"       ours: {x[:400]}")
                for x in sorted(only_theirs)[:2]:
                    print(f"       kicad-cli: {x[:400]}")
    changed = canonical(before) != canonical(theirs)
    delta = {k: t[k] - t0[k] for k in set(t) | set(t0) if t[k] != t0[k]}
    print(f"  the net classes changed DRC's report: {'yes ' + json.dumps(delta, sort_keys=True) if changed else 'NO'}")
    if not changed:
        failed = True

print("ORACLE:", "FAIL" if failed else "PASS")
sys.exit(1 if failed else 0)
