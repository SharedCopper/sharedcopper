#!/usr/bin/env python3
"""KiCad's own BOM exports vs the core's (scripts/fields-table/smoke.sh): for each step of the steps file
tagged "oracle" ("original": the project as uploaded; "final": the server copy's files after the last
step), run the pristine kicad-cli (`sch export bom` with the step's options as kicad-cli flags, or `sch
export python-bom`) and compare its file with the text the step exported (native and wasm).

  oracle.py <kicad-cli> <steps.json> <sync dir> <work dir> <project .kicad_pcb ...>
Exit 1 when one differs."""
import json
import os
import re
import shutil
import subprocess
import sys

cli, steps_path, sync, work, boards = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5:]
steps = json.load(open(steps_path, encoding="utf-8"))["steps"]
failed = False


def normalize_xml(text):
    # The XML header's date, source path and tool version differ by run, copy and build; a package's
    # units' timestamps are in (unit, UUID) order in ours (KiCad patch 0043), in R-tree order in stock
    # kicad-cli's
    text = re.sub(r"<date>[^<]*</date>", "<date/>", text)
    text = re.sub(r"<source>[^<]*</source>", "<source/>", text)
    text = re.sub(r"<tool>[^<]*</tool>", "<tool/>", text)
    return re.sub(r"<tstamps>([^<]*)</tstamps>", lambda m: "<tstamps>" + " ".join(sorted(m.group(1).split())) + "</tstamps>", text)


def run_cli(step, project_dir, name, out):
    sch = os.path.join(project_dir, name + ".kicad_sch")
    if step["do"] == "bomXml":
        args = [cli, "sch", "export", "python-bom", "-o", out, sch]
    else:
        args = [cli, "sch", "export", "bom", "-o", out]
        for k, v in step.get("options", {}).items():
            if isinstance(v, bool):
                if k == "sort-asc":
                    args += ["--sort-asc", "true" if v else "false"]
                elif v:
                    args.append("--" + k)
            else:
                args += ["--" + k, v]
        args.append(sch)
    r = subprocess.run(args, capture_output=True, text=True)
    if r.returncode != 0 or not os.path.exists(out):
        return None, f"kicad-cli exit {r.returncode}: {(r.stdout + r.stderr).strip()[-400:]}"
    return open(out, encoding="utf-8", newline="").read(), None


for pcb in boards:
    name = os.path.basename(pcb)[: -len(".kicad_pcb")]
    src_dir = os.path.dirname(pcb)
    print(f"== {name}")
    # The final files: the project as uploaded with the server copy's sheet files and project file
    final_dir = os.path.join(work, name, "final")
    shutil.copytree(src_dir, final_dir)
    saved = json.load(open(os.path.join(sync, f"sync-native-{name}.json.copy1.sch.json"), encoding="utf-8"))
    for rel, text in saved.items():
        with open(os.path.join(final_dir, rel), "w", encoding="utf-8", newline="") as f:
            f.write(text)
    results = {side: json.load(open(os.path.join(sync, f"sync-{side}-{name}.json"), encoding="utf-8"))["steps"] for side in ("native", "wasm")}
    for i, step in enumerate(steps):
        if "oracle" not in step:
            continue
        project_dir = src_dir if step["oracle"] == "original" else final_dir
        out = os.path.join(work, name, f"step{i}.{'xml' if step['do'] == 'bomXml' else 'csv'}")
        want, err = run_cli(step, project_dir, name, out)
        ours = {side: results[side][i].get("result", {}).get("text") for side in results}
        if err:
            print(f"  {i:2} {step['do']} {step['oracle']}: {err}")
            failed = True
            continue
        cmp = (lambda t: normalize_xml(t)) if step["do"] == "bomXml" else (lambda t: t)
        same = {side: t is not None and cmp(t) == cmp(want) for side, t in ours.items()}
        # Rows whose values compare equal but are written differently ("4.7K", "4K7") sort in the
        # standard library's order in stock kicad-cli; ours breaks those ties by reference (KiCad
        # patch 0069): the same rows, another order among them
        tie = {side: not same[side] and t is not None and step["do"] == "bom" and sorted(t.splitlines()) == sorted(want.splitlines())
               for side, t in ours.items()}
        lines = want.count("\n")
        label = json.dumps(step.get("options", {}))[:90]
        mark = lambda side: "==" if same[side] else "== (but for 0069's ties)" if tie[side] else "!="
        print(f"  {i:2} {step['do']:<6} {step['oracle']:<8} {lines:4} lines {label}: native {mark('native')} kicad-cli, wasm {mark('wasm')} kicad-cli")
        if ours["native"] != ours["wasm"]:
            print("     native != wasm")
            failed = True
        if not all(same[s] or tie[s] for s in same):
            failed = True
            t = ours["native"] or ""
            a, b = cmp(t).splitlines(), cmp(want).splitlines()
            for j, (x, y) in enumerate(zip(a, b)):
                if x != y:
                    print(f"     line {j + 1}: ours {x[:200]!r}")
                    print(f"     {' ' * len(str(j + 1))}       kicad-cli {y[:200]!r}")
                    break
            else:
                print(f"     lengths: ours {len(a)} lines, kicad-cli {len(b)}")

print("ORACLE:", "FAIL" if failed else "PASS")
sys.exit(1 if failed else 0)
