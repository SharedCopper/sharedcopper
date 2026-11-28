#!/usr/bin/env python3
"""Our core's plot and netlist jobs (core-harness/src/sch_exports.h) against the pristine pinned kicad-cli's, on the
same files (scripts/sch-exports/smoke.sh). The final files are the project as uploaded with the server copy's sheet
files and project file after the smoke's collaborative edits, loaded fresh as the server's export job loads its
snapshot.

  oracle.py prepare <kicad-cli> <oracle lib dir> <core-harness> <exports.json> <sync dir> <work dir> <.kicad_pcb ...>
      the final files; kicad-cli's files (cli-<i>/) and the native harness's (native-<i>/, `core-harness sch export`)
      for every export; <work>/jobs.tsv lists the same jobs for the wasm harness (wasm-<i>/)
  oracle.py compare <exports.json> <work dir> <.kicad_pcb ...>
      native == wasm byte for byte, but for what carries the time, the tool's version and the input's path (dates,
      `(tool ...)`, `(source ...)`, OrcadPCB2's header, CadStar's .TIM, Allegro's "! Source:", a PDF's
      /CreationDate, /ModDate, /Producer, /Title and /ID) and a DXF's numbers past nine digits (libm); and both
      == kicad-cli as export_compare.canonical() reads them (what is drawn, in any order: KiCad patches 0078-0080
      fix the order stock KiCad leaves to the R-tree and the standard library)
Exit 1 when one check fails."""
import json
import os
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "lib"))
from export_compare import files_in, same, timeless  # noqa: E402

FLAGS = ["black-and-white", "exclude-drawing-sheet", "draw-hop-over", "exclude-pdf-property-popups",
         "exclude-pdf-hierarchical-links", "exclude-pdf-metadata", "no-background-color", "no-antialias"]


def label(e):
    o = e["options"]
    return f"{e['kind']} {o.get('format', '')} {' '.join(k for k in o if k != 'format')}".strip()


def projects(boards):
    for pcb in boards:
        yield os.path.basename(pcb)[: -len(".kicad_pcb")], pcb


mode = sys.argv[1]

if mode == "prepare":
    cli, cli_lib, harness, exports_file, sync, work, boards = sys.argv[2:8] + [sys.argv[8:]]
    exports = json.load(open(exports_file, encoding="utf-8"))
    cfg = os.path.join(work, "cfg")
    for v in (cfg, os.path.join(cfg, "10.99")):
        os.makedirs(v, exist_ok=True)
        open(os.path.join(v, "fp-lib-table"), "w").write("(fp_lib_table\n  (version 7)\n)\n")
        open(os.path.join(v, "sym-lib-table"), "w").write("(sym_lib_table\n  (version 7)\n)\n")
    jobs = []
    failed = False
    for name, pcb in projects(boards):
        final_dir = os.path.join(work, name, "final")
        shutil.copytree(os.path.dirname(pcb), final_dir)
        saved = json.load(open(os.path.join(sync, f"sync-native-{name}.json.copy1.sch.json"), encoding="utf-8"))
        for rel, text in saved.items():
            with open(os.path.join(final_dir, rel), "w", encoding="utf-8", newline="") as f:
                f.write(text)
        sch = os.path.join(final_dir, name + ".kicad_sch")
        for i, e in enumerate(exports):
            o = e["options"]
            cli_dir, native_dir = os.path.join(work, name, f"cli-{i}"), os.path.join(work, name, f"native-{i}")
            os.makedirs(cli_dir)
            os.makedirs(native_dir)
            if e["kind"] == "netlist":
                args = [cli, "sch", "export", "netlist", "--format", o.get("format", "kicadsexpr"), "-o", cli_dir + "/", sch]
            else:
                fmt = o.get("format", "pdf")
                args = [cli, "sch", "export", fmt] + [f"--{k}" for k in FLAGS if o.get(k)]
                if o.get("pages"):
                    args += ["--pages", o["pages"]]
                if fmt == "png" and "dpi" in o:
                    args += ["--dpi", str(o["dpi"])]
                args += ["-o", os.path.join(cli_dir, name + ".pdf") if fmt == "pdf" else cli_dir, sch]
            r = subprocess.run(args, capture_output=True, text=True, env=dict(os.environ, KICAD_CONFIG_HOME=cfg, LD_LIBRARY_PATH=cli_lib),
                               cwd=final_dir)
            if r.returncode:
                print(f"  {name} {label(e)}: kicad-cli exit {r.returncode}: {(r.stdout + r.stderr).strip()[-300:]}")
                failed = True
            env = {k: v for k, v in os.environ.items() if k != "LD_LIBRARY_PATH"}
            env["KICAD_CONFIG_HOME"] = cfg
            r = subprocess.run([harness, "sch", "export", sch, e["kind"], json.dumps(o), native_dir], capture_output=True, text=True, env=env)
            if r.returncode:
                print(f"  {name} {label(e)}: native harness exit {r.returncode}: {(r.stdout + r.stderr).strip()[-300:]}")
                failed = True
            jobs.append("\t".join([sch, e["kind"], json.dumps(o), os.path.join(work, name, f"wasm-{i}")]))
    open(os.path.join(work, "jobs.tsv"), "w").write("\n".join(jobs) + "\n")
    sys.exit(1 if failed else 0)

exports_file, work, boards = sys.argv[2], sys.argv[3], sys.argv[4:]
exports = json.load(open(exports_file, encoding="utf-8"))
failed = False
for name, pcb in projects(boards):
    print(f"== {name}")
    for i, e in enumerate(exports):
        sides = {s: files_in(os.path.join(work, name, f"{s}-{i}")) for s in ("cli", "native", "wasm")}
        names = {s: sorted(f) for s, f in sides.items()}
        same_names = names["cli"] == names["native"] == names["wasm"] and names["cli"]
        differ = {s: [f for f in sides["cli"] if f in sides[s] and not same(f, sides[s][f], sides["cli"][f])]
                  for s in ("native", "wasm")}
        # (native and wasm byte for byte, but a DXF's numbers to nine digits: libm's last digit)
        nw = [f for f in sides["native"] if f in sides["wasm"]
              and not (same(f, sides["native"][f], sides["wasm"][f]) if f.endswith(".dxf")
                       else timeless(f, sides["native"][f]) == timeless(f, sides["wasm"][f]))]
        ok = bool(same_names) and not differ["native"] and not differ["wasm"] and not nw
        size = sum(len(d) for d in sides["native"].values())
        print(f"  {label(e):60} {len(sides['native'])} file(s), {size} bytes: "
              + ("native == wasm == kicad-cli" if ok else
                 f"DIFFERS (names {'same' if same_names else names}, native/cli {len(differ['native'])}, wasm/cli {len(differ['wasm'])}, native/wasm {len(nw)})"))
        if not ok:
            failed = True
            for s, other, files in (("native", "cli", differ["native"]), ("wasm", "cli", differ["wasm"]), ("native", "wasm", nw)):
                for f in files[:1]:
                    a, b = timeless(f, sides[s][f]), timeless(f, sides[other][f])
                    at = next((j for j in range(min(len(a), len(b))) if a[j] != b[j]), min(len(a), len(b)))
                    print(f"     {s} vs {other} {f}: {len(a)} vs {len(b)} bytes, first difference at {at}: "
                          f"{a[max(0, at - 50):at + 50]!r} vs {b[max(0, at - 50):at + 50]!r}"[:500])

print("ORACLE:", "FAIL" if failed else "PASS")
sys.exit(1 if failed else 0)
