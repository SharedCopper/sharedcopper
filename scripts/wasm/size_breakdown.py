#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Where the bytes of a wasm module come from.

Reads the code section of <module.wasm> (size of every function body), names the functions with
the Emscripten symbol map (<module>.symbols, from --emit-symbol-map), and attributes each name to
the static archive that defines it (llvm-nm over the archives given). Prints totals per library
and per group (wx GUI, wx base, KiCad, third-party, system).

Usage: size_breakdown.py <module.wasm> <module.symbols> <llvm-nm> <archive.a>...
Functions not found in any archive (e.g. objects linked directly) are reported as "objects".
"""
import collections
import os
import subprocess
import sys

wasm_path, symbols_path, nm = sys.argv[1:4]
archives = sys.argv[4:]


def leb(data, pos):
    result = shift = 0
    while True:
        b = data[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        shift += 7
        if not b & 0x80:
            return result, pos


data = open(wasm_path, "rb").read()
pos = 8
imported_funcs = 0
bodies = []
data_bytes = 0
while pos < len(data):
    sid = data[pos]
    size, pos = leb(data, pos + 1)
    end = pos + size
    if sid == 2:  # imports
        count, p = leb(data, pos)
        for _ in range(count):
            for _ in range(2):  # module, field
                n, p = leb(data, p)
                p += n
            kind = data[p]
            p += 1
            if kind == 0:
                imported_funcs += 1
                _, p = leb(data, p)
            elif kind == 1:  # table
                p += 1
                flags, p = leb(data, p)
                _, p = leb(data, p)
                if flags & 1:
                    _, p = leb(data, p)
            elif kind == 2:  # memory
                flags, p = leb(data, p)
                _, p = leb(data, p)
                if flags & 1:
                    _, p = leb(data, p)
            elif kind == 3:  # global
                p += 2
            elif kind == 4:  # tag
                p += 1
                _, p = leb(data, p)
    elif sid == 10:  # code
        count, p = leb(data, pos)
        for _ in range(count):
            n, p2 = leb(data, p)
            bodies.append(p2 - p + n)
            p = p2 + n
    elif sid == 11:
        data_bytes = size
    pos = end

names = {}
for line in open(symbols_path, encoding="utf-8", errors="replace"):
    idx, _, name = line.rstrip("\n").partition(":")
    if idx.isdigit():
        names[int(idx)] = name

owner = {}
for a in archives:
    try:
        # Demangled, as the Emscripten symbol map is.
        out = subprocess.run([nm, "--defined-only", "--no-sort", "--demangle", a],
                             capture_output=True, text=True).stdout
    except OSError:
        continue
    lib = os.path.basename(a)
    for line in out.splitlines():
        parts = line.split(None, 2)
        if len(parts) == 3 and parts[1] in "TtWw":
            owner.setdefault(parts[2], lib)


def group(lib):
    if lib.startswith("libwx_baseu") or lib.startswith("libwxregex") or lib.startswith("libwxexpat"):
        return "wx base (strings, files, config, regex, xml)"
    if lib.startswith("libwx"):
        return "wx GUI (core, aui, html, propgrid, stc, gl, image codecs)"
    if lib in ("libc.a", "libc-mt.a", "libc++.a", "libc++-mt.a", "libc++abi.a", "libcompiler_rt.a",
               "libembind.a", "libmimalloc-mt.a", "libdlmalloc-mt.a") or lib.startswith(("libc++", "libc-", "libcompiler_rt", "libmimalloc", "libembind", "libstubs", "libsockets", "libGL")):
        return "system (libc, libc++, malloc, embind)"
    if lib in ("libprotobuf.a", "libfreetype.a", "libharfbuzz.a", "libcairo.a", "libpixman-1.a",
               "libzstd.a", "libz.a", "libpng16.a", "libboost_locale.a", "libsqlite3.a"):
        return "third-party dependencies"
    if lib == "objects":
        return "objects linked directly (registrars, harness)"
    return "KiCad"


per_lib = collections.Counter()
total = 0
for i, size in enumerate(bodies):
    name = names.get(i + imported_funcs, "")
    lib = owner.get(name, "objects")
    per_lib[lib] += size
    total += size

per_group = collections.Counter()
for lib, size in per_lib.items():
    per_group[group(lib)] += size

mb = lambda n: "%.2f MB" % (n / 1048576)
print(f"module {mb(len(data))}: code {mb(total)} in {len(bodies)} functions, data {mb(data_bytes)}")
print("\nby group:")
for g, size in per_group.most_common():
    print(f"  {g:58s} {mb(size):>10s} {100 * size / total:5.1f}%")
print("\ntop libraries:")
for lib, size in per_lib.most_common(25):
    print(f"  {lib:40s} {mb(size):>10s} {100 * size / total:5.1f}%")
