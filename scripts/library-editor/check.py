#!/usr/bin/env python3
"""scripts/library-editor/smoke.sh's comparisons.

  check.py inputs <out>   the libraries KiCad reads: oracle/in (as they came, and "edited-": after the edits) for the
                          pinned kicad-cli, kicad10/in (exported for 10.0) for KiCad 10.0.8
  check.py check <out>    everything (smoke.sh says what); exit 1 when something differs"""
import difflib
import json
import os
import re
import shutil
import sys
from collections import Counter

what, out = sys.argv[1:3]
libs = sorted(os.listdir(os.path.join(out, "libs")))


def read(path):
    with open(path, "rb") as fd:
        return fd.read()


def tree(*path):
    """A library's files by name: a file's one, or a folder's."""
    path = os.path.join(out, *path)
    if os.path.isfile(path):
        return {os.path.basename(path): read(path)}
    return {f: read(os.path.join(path, f)) for f in sorted(os.listdir(path))} if os.path.isdir(path) else {}


def result(side, lib):
    path = os.path.join(out, side, lib, "result.json")
    empty = {"ok": False, "error": "no result", "steps": [], "files": {}}
    return {**empty, "error": "", **json.loads(read(path))} if os.path.exists(path) else empty


def edited(r):
    return {f: text.encode() for f, text in r["files"].items()}


def write(path, lib, files):
    """A library's files where a KiCad reads them."""
    if lib.endswith((".kicad_symdir", ".pretty")):
        os.makedirs(path)
        for f, data in files.items():
            with open(os.path.join(path, f), "wb") as fd:
                fd.write(data)
    elif files:
        with open(path, "wb") as fd:
            fd.write(next(iter(files.values())))


def newer(files):
    """The footprints that 10.0 can't hold: the export keeps each in a file of its own format."""
    return {f for f, data in files.items() if f.endswith(".kicad_mod") and b"(version 20261031)" in data[:200]}


if what == "inputs":
    for d in ("oracle", "kicad10"):
        os.makedirs(os.path.join(out, d, "in"))
    for lib in libs:
        src, dst = os.path.join(out, "libs", lib), os.path.join(out, "oracle", "in", lib)
        if os.path.isdir(src):
            shutil.copytree(src, dst)
        else:
            shutil.copyfile(src, dst)
        write(os.path.join(out, "oracle", "in", "edited-" + lib), lib, edited(result("native", lib)))
        v10 = tree("native", lib, "v10")
        old = {f: data for f, data in v10.items() if f not in newer(v10)}
        if old:
            write(os.path.join(out, "kicad10", "in", lib), lib, old)
    sys.exit(0)

failed = False


def check(name, problem):
    """@a problem: what is wrong ("": nothing)."""
    global failed
    failed = failed or bool(problem)
    print(f"FAIL {name}: {problem}" if problem else f"ok   {name}")


def released(files):
    """Without what KiCad 10 always writes its own way: its version, no empty unit (the pinned KiCad writes one), and
    another order of a unit's equal-looking items (two arcs, say)."""
    lines = re.compile(rb'^\t\(generator_version "[^"]*"\)\n|^\t+\(symbol "[^\n]*_\d+_\d+"\)\n', re.M)
    items = re.compile(rb"(?:^\t{3}\([^\n]*\n(?:^\t{4,}[^\n]*\n)*(?:^\t{3}\)\n)?)+", re.M)
    item = re.compile(rb"^\t{3}\([^\n]*\n(?:^\t{4,}[^\n]*\n)*(?:^\t{3}\)\n)?", re.M)
    return {f: items.sub(lambda m: b"".join(sorted(item.findall(m[0]))), lines.sub(b"", data)) for f, data in files.items()}


UUID = re.compile(rb'"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"')


def unidentified(files, source):
    """@a files without UUIDs, when items of the library as it came have none, or two of them the same one: each KiCad
    gives those one of its own, and sorts equal-looking items by it. (files, the UUIDs that each keeps from @a source:
    a file copied from another gets new ones, all of them)"""
    own = {f: re.findall(rb'\(uuid "?([0-9a-f-]{36})"?\)', data) for f, data in source.items()}
    count = Counter(u for ids in own.values() for u in ids)
    block = re.compile(rb"^\t{1,2}\([^\n]*\n(?:^\t{3,}[^\n]*\n)*(?:^\t{1,2}\)\n)?", re.M)
    kept = {f: set(UUID.findall(files.get(f, b""))) & set(ids) for f, ids in own.items() if all(count[u] == 1 for u in ids)}
    return {f: b"".join(sorted(block.findall(UUID.sub(b'""', data)))) for f, data in files.items()}, kept


def differ(a, b):
    """What is different between two libraries' files ("": nothing)."""
    if not a or not b:
        return f"no files ({len(a)} and {len(b)})"
    if len(a) == len(b) == 1:  # (one file, whatever its name)
        a, b = {"library": next(iter(a.values()))}, {"library": next(iter(b.values()))}
    if a.keys() != b.keys():
        return f"{len(a)} files and {len(b)}: {sorted(a.keys() ^ b.keys())[:6]} in one only"
    for f in a:
        if a[f] != b[f]:
            lines = difflib.unified_diff(a[f].decode().splitlines(), b[f].decode().splitlines(), "ours", "theirs", lineterm="", n=1)
            return f"{f}: " + (" | ".join(line.strip() for _, line in zip(range(14), lines)) or "line endings")
    return ""


LAST = re.compile(rb"\(pts(\s+)(\(xy [^()]*\))((?:\s+\(xy [^()]*\))+?)\s+\2(?=\s*\))")


def outlines(files):
    """The files without an outline's last point where it repeats the first: we keep that point, as the file has it, and KiCad
    drops it when it turns a footprint's shape (board_text() in scripts/lib/common.sh)."""
    return {f: LAST.sub(rb"(pts\1\2\3", data) for f, data in files.items()}


def same(a, b, lib):
    """differ() for a library written as it came."""
    problem = differ(a, b)
    if problem and lib.endswith(".pretty"):
        source = tree("libs", lib)
        (a, kept), (b, others) = unidentified(a, source), unidentified(b, source)
        problem = differ(a, b) or ("" if kept == others else "not the same UUIDs of the source are kept")
    return problem


for lib in libs:
    native, wasm = result("native", lib), result("wasm", lib)
    want = len(json.loads(read(os.path.join(out, "scripts", lib + ".json")))["steps"])
    bad = [f"{i + 1} {s['by']} {s['do']}: {s.get('error', '')} {s.get('differs', '')}" for i, s in enumerate(native["steps"]) if not s["ok"]]
    good = native["ok"] and len(native["steps"]) == want
    check(f"{lib}: {want} steps converge", "" if good else f"{native['error']} {native.get('fidelity', '')} {bad[:4]}")
    first = [(s, w) for s, w in zip(native["steps"], wasm["steps"]) if s != w][:1]
    check(f"{lib}: edited the same by native and wasm", "" if native == wasm and native["steps"] else f"{wasm['error']} {first}")
    now, v10 = tree("native", lib, "now"), tree("native", lib, "v10")
    check(f"{lib}: written the same by native and wasm", same(now, tree("wasm", lib, "now"), lib))
    check(f"{lib}: written as kicad-cli writes it", same(outlines(now), outlines(tree("oracle", "out", lib)), lib))
    check(f"{lib}: edited, then read by kicad-cli and written the same", differ(outlines(edited(native)), outlines(tree("oracle", "out", "edited-" + lib))))
    check(f"{lib}: exported for KiCad 10.0 the same by native and wasm", same(v10, tree("wasm", lib, "v10"), lib))
    old = {f: data for f, data in v10.items() if f not in newer(v10)}
    if old or not v10:
        check(f"{lib}: the export read by KiCad 10.0.8 and written the same", differ(released(old), released(tree("kicad10", "out", lib))))
    else:
        print(f"--   {lib}: 10.0 can't hold any of its footprints, so none is exported for it")
sys.exit(1 if failed else 0)
