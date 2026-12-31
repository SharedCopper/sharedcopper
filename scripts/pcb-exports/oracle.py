#!/usr/bin/env python3
"""Our core's board export jobs (core-harness/src/pcb_exports.h) against the pristine pinned kicad-cli's, on the
same boards (scripts/pcb-exports/smoke.sh), loaded fresh as the server's export job loads its snapshot.

  oracle.py prepare <kicad-cli> <oracle lib dir> <core-harness> <exports.json> <work dir> <.kicad_pcb ...>
      a copy of each board's folder; kicad-cli's files (cli-<i>/: `pcb export <command>` run in that folder with no
      -o, so every file has kicad-cli's own name) and the native harness's (native-<i>/, `core-harness export`) for
      every export; <work>/jobs.tsv lists the same jobs for the wasm harness (wasm-<i>/)
  oracle.py compare <exports.json> <work dir> <.kicad_pcb ...>
      the same file names and exit codes everywhere; native == wasm byte for byte, but for what carries the time,
      the tool's version and the input's path (export_compare.timeless()); both == kicad-cli as
      export_compare.canonical() reads them (what is drawn or listed, in any order)
Exit 1 when one check fails."""
import json
import os
import re
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "lib"))
from export_compare import files_in, first_difference, same, timeless  # noqa: E402

REPEATED = re.compile(r"\(pts(\s+)(\(xy [^()]*\))((?:\s+\(xy [^()]*\))+?)\s+\2(?=\s*\))")


def label(e):
    o = e["options"]
    return f"{e['command']} " + " ".join(k if v is True else f"{k}={v}" for k, v in o.items())


def cli_args(e):
    args = []
    for k, v in e["options"].items():
        if v is True:
            args.append(f"--{k}")
        elif v is not False:
            args += [f"--{k}", str(v)]
    return args


def boards(paths):
    for pcb in paths:
        yield os.path.basename(pcb)[: -len(".kicad_pcb")], pcb


mode = sys.argv[1]

if mode == "prepare":
    cli, cli_lib, harness, exports_file, work, paths = sys.argv[2:7] + [sys.argv[7:]]
    exports = json.load(open(exports_file, encoding="utf-8"))
    cfg = os.path.join(work, "cfg")
    for v in (cfg, os.path.join(cfg, "10.99")):
        os.makedirs(v, exist_ok=True)
        open(os.path.join(v, "fp-lib-table"), "w").write("(fp_lib_table\n  (version 7)\n)\n")
        open(os.path.join(v, "sym-lib-table"), "w").write("(sym_lib_table\n  (version 7)\n)\n")
    jobs, codes, failed = [], {}, False
    for name, pcb in boards(paths):
        final_dir = os.path.join(work, name, "final")
        shutil.copytree(os.path.dirname(pcb), final_dir)
        board = os.path.join(final_dir, os.path.basename(pcb))
        # (without an outline's last point where it repeats the first: we keep it, as the file has it; KiCad drops it
        # when it turns a footprint's shape)
        with open(board, encoding="utf-8", newline="") as f:
            text = f.read()
        with open(board, "w", encoding="utf-8", newline="") as f:
            f.write(REPEATED.sub(r"(pts\1\2\3", text))
        for i, e in enumerate(exports):
            cli_dir, native_dir = os.path.join(work, name, f"cli-{i}"), os.path.join(work, name, f"native-{i}")
            os.makedirs(cli_dir)
            os.makedirs(native_dir)
            r = subprocess.run([cli, "pcb", "export", e["command"]] + cli_args(e) + [board], capture_output=True, text=True,
                               env=dict(os.environ, KICAD_CONFIG_HOME=cfg, LD_LIBRARY_PATH=cli_lib), cwd=cli_dir)
            codes[f"{name} {i} cli"] = r.returncode
            if r.returncode:
                print(f"  {name} {label(e)}: kicad-cli exit {r.returncode}: {(r.stdout + r.stderr).strip()[-300:]}")
            env = {k: v for k, v in os.environ.items() if k != "LD_LIBRARY_PATH"}
            env["KICAD_CONFIG_HOME"] = cfg
            r = subprocess.run([harness, "export", board, e["command"], json.dumps(e["options"]), native_dir],
                               capture_output=True, text=True, env=env)
            codes[f"{name} {i} native"] = r.returncode
            if r.returncode:
                print(f"  {name} {label(e)}: native harness exit {r.returncode}: {(r.stdout + r.stderr).strip()[-300:]}")
            jobs.append("\t".join([board, e["command"], json.dumps(e["options"]), os.path.join(work, name, f"wasm-{i}")]))
    open(os.path.join(work, "jobs.tsv"), "w").write("\n".join(jobs) + "\n")
    json.dump(codes, open(os.path.join(work, "codes.json"), "w"), indent=1)
    sys.exit(0)

exports_file, work, paths = sys.argv[2], sys.argv[3], sys.argv[4:]
exports = json.load(open(exports_file, encoding="utf-8"))
codes = json.load(open(os.path.join(work, "codes.json"), encoding="utf-8"))
codes.update(json.load(open(os.path.join(work, "codes-wasm.json"), encoding="utf-8")))
failed = False
for name, pcb in boards(paths):
    print(f"== {name}")
    for i, e in enumerate(exports):
        sides = {s: files_in(os.path.join(work, name, f"{s}-{i}")) for s in ("cli", "native", "wasm")}
        names = {s: sorted(f) for s, f in sides.items()}
        exits = {s: codes.get(f"{name} {i} {s}") for s in ("cli", "native", "wasm")}
        same_exits = exits["cli"] == exits["native"] == exits["wasm"] == 0
        same_names = names["cli"] == names["native"] == names["wasm"] and bool(names["cli"])
        differ = {s: [f for f in sides["cli"] if f in sides[s] and not same(f, sides[s][f], sides["cli"][f])]
                  for s in ("native", "wasm")}
        nw = [f for f in sides["native"] if f in sides["wasm"]
              and not (same(f, sides["native"][f], sides["wasm"][f]) if f.endswith(".dxf")
                       else timeless(f, sides["native"][f]) == timeless(f, sides["wasm"][f]))]
        ok = same_exits and same_names and not differ["native"] and not differ["wasm"] and not nw
        size = sum(len(d) for d in sides["native"].values())
        print(f"  {label(e)[:70]:70} {len(sides['native'])} file(s), {size} bytes: "
              + ("native == wasm == kicad-cli" if ok else
                 f"DIFFERS (exits {exits}, names {'same' if same_names else names}, native/cli {differ['native'][:3]}, "
                 f"wasm/cli {differ['wasm'][:3]}, native/wasm {nw[:3]})"))
        if not ok:
            failed = True
            for s, other, files in (("native", "cli", differ["native"]), ("wasm", "cli", differ["wasm"]), ("native", "wasm", nw)):
                for f in files[:1]:
                    print(f"     {s} vs {other} {f}: {first_difference(f, sides[s][f], sides[other][f], other == 'cli')}"[:700])

print("ORACLE:", "FAIL" if failed else "PASS")
sys.exit(1 if failed else 0)
