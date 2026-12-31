# SPDX-License-Identifier: AGPL-3.0-or-later
#
# A program that has kicad-cli make its files.

import json
import os
import shutil
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from kipy import KiCad

kicad = KiCad()
board = kicad.get_board()
folder = Path(board.get_project().path)
pcb, sch = folder / board.name, (folder / board.name).with_suffix(".kicad_sch")
cli = kicad.get_kicad_binary_path("kicad-cli")
print("found", cli, shutil.which("kicad-cli") == cli, os.access(cli, os.X_OK))


def run(*args, **options):
    return subprocess.run([cli, *map(str, args)], capture_output=True, text=True, **options)


def tried(name, *args):
    r = run(*args)
    print(name, r.returncode, r.stderr.strip())


print("version", run("version").stdout.strip() == kicad.get_version().full_version)

with tempfile.TemporaryDirectory() as t:
    out = Path(t)
    r = run("pcb", "export", "gerbers", "--no-protel-ext", "-l", "F.Cu,Edge.Cuts", "-o", out / "gerbers", pcb)
    print("gerbers", r.returncode, sorted(p.name.removeprefix(pcb.stem) for p in (out / "gerbers").iterdir()))
    print("said", r.stdout.count("Created file"))
    subprocess.check_call(["kicad-cli", "pcb", "export", "drill", "--format=excellon", "-u", "mm", "-o", f"{t}/drill/", str(pcb)])
    print("drill", "METRIC" in next((out / "drill").glob("*.drl")).read_text())
    run("pcb", "export", "pos", "--format", "csv", pcb, cwd=t)
    print("where it runs", [p.name.removeprefix(pcb.stem) for p in out.glob("*.csv")])

    copy = out / "a copy.kicad_pcb"
    board.save_as(str(copy), overwrite=True, include_project=False)
    pdf = f'"{cli}" pcb export pdf -l F.Cu -o "{t}/plot.pdf" "{copy}"'
    r = subprocess.run(pdf, shell=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    print("a copy", r.returncode, *([(out / "plot.pdf").read_bytes()[:5]] if (out / "plot.pdf").is_file() else [r.stdout, *out.rglob("*.pdf")]))
    commit = board.begin_commit()
    board.remove_items(next(iter(board.get_tracks())))
    board.push_commit(commit, "One less")
    tried("an old copy", "pcb", "export", "pdf", "-l", "F.Cu", "-o", out / "old.pdf", copy)

    def check(kind, file):
        report = out / f"{kind}.json"
        r = run("pcb" if kind == "drc" else "sch", kind, "--format", "json", "--severity-all", "--exit-code-violations", "-o", report, file)
        found = json.loads(report.read_text())
        n = len(found["violations"]) + len(found.get("unconnected_items", [])) if kind == "drc" else sum(len(s["violations"]) for s in found["sheets"])
        return kind, r.returncode == (5 if n else 0)

    with ThreadPoolExecutor() as pool:
        print("checks", *pool.map(check, ("drc", "erc"), (pcb, sch)))

    run("sch", "export", "netlist", "-o", out / "netlist.net", sch)
    run("sch", "export", "bom", "--fields", "Reference,Value", "-o", out / "bom.csv", sch)
    run("sch", "export", "pdf", "-b", "-o", out / "sheets.pdf", sch)
    run("sch", "export", "svg", "-o", out / "sheets", sch)
    print("netlist", (out / "netlist.net").read_text().startswith("(export"))
    print("parts", (out / "bom.csv").read_text().splitlines()[0])
    print("sheets", (out / "sheets.pdf").read_bytes()[:5], len(list((out / "sheets").glob("*.svg"))) > 0)
    r = run("pcb", "render", "-w", 320, "-h", 200, "--side", "bottom", "-o", out / "board.jpg", pcb)
    print("render", r.returncode, (out / "board.jpg").read_bytes()[:3] if r.returncode == 0 else r.stderr)

tried("option", "pcb", "export", "gerbers", "--no-such-thing", pcb)
tried("command", "gerber", "info", "x.gbr")
tried("no file", "pcb", "drc", "/tmp/none.kicad_pcb")
Path("other.kicad_pcb").write_text("(kicad_pcb)")
tried("another", "pcb", "drc", "other.kicad_pcb")
os.remove("other.kicad_pcb")
print("system", os.system("kicad-cli version") >> 8, os.system("git status") >> 8)
print("all tried")
