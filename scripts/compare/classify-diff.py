#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Classify the hunks of a unified diff between two .kicad_pcb files:
 - 'numeric': same tokens except numbers, all within --tol mm
 - 'uuid'   : only uuid values differ
 - 'shape'  : anything else (e.g. a fill polygon with a different outline)
Usage: classify-diff.py <file.diff> [--tol 1e-6]"""
import re, sys
tol = float(sys.argv[sys.argv.index("--tol") + 1]) if "--tol" in sys.argv else 1e-6
num = re.compile(r"-?\d+\.?\d*(?:e-?\d+)?")
uid = re.compile(r'"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"')
hunks, cur = [], None
for line in open(sys.argv[1], errors="replace"):
    if line.startswith("@@"):
        cur = {"-": [], "+": []}; hunks.append(cur)
    elif cur is not None and line[:1] in "-+" and not line.startswith(("---", "+++")):
        cur[line[0]].append(line[1:].rstrip("\n"))
kinds = {"numeric": 0, "uuid": 0, "shape": 0}
maxd = 0.0
for h in hunks:
    a, b = "\n".join(h["-"]), "\n".join(h["+"])
    if uid.sub("U", a) == uid.sub("U", b):
        kinds["uuid"] += 1; continue
    if num.sub("N", a) == num.sub("N", b):
        d = max((abs(float(x) - float(y)) for x, y in zip(num.findall(a), num.findall(b))), default=0)
        if d <= tol:
            kinds["numeric"] += 1; maxd = max(maxd, d); continue
    kinds["shape"] += 1
print(f"{sys.argv[1]}: hunks={len(hunks)} {kinds} max_numeric_delta_mm={maxd:g}")
