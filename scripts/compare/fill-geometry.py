#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Compare the zone fills of two .kicad_pcb files geometrically.

For every zone (by uuid) and layer, the filled polygons are parsed and each ring is put in a
canonical form (rotated to start at its smallest point). Reports, per differing zone, whether the
fills are the same rings in another order / starting point ("order only"), or really different
point sets, with the point counts and the bounding box of the points that differ.

Usage: fill-geometry.py <a.kicad_pcb> <b.kicad_pcb>"""
import re
import sys

ZONE = re.compile(r"\n\t\(zone\n")
UUID = re.compile(r'\(uuid "([0-9a-f-]+)"\)')
FP = re.compile(r"\(filled_polygon\s+\(layer \"([^\"]+)\"\)(.*?)\n\t\t\)", re.S)
XY = re.compile(r"\(xy ([-\d.]+) ([-\d.]+)\)")


def zones(path):
    text = open(path, encoding="utf-8").read()
    out = {}
    parts = ZONE.split(text)[1:]
    for part in parts:
        m = UUID.search(part)
        key = m.group(1) if m else "?"
        polys = {}
        for layer, body in FP.findall(part):
            ring = tuple((float(x), float(y)) for x, y in XY.findall(body))
            if ring:
                i = ring.index(min(ring))
                ring = ring[i:] + ring[:i]
            polys.setdefault(layer, []).append(ring)
        out[key] = polys
    return out


a, b = zones(sys.argv[1]), zones(sys.argv[2])
same = diff = 0
for key in sorted(set(a) | set(b)):
    pa, pb = a.get(key, {}), b.get(key, {})
    for layer in sorted(set(pa) | set(pb)):
        ra, rb = pa.get(layer, []), pb.get(layer, [])
        if ra == rb:
            same += 1
            continue
        diff += 1
        if sorted(ra) == sorted(rb):
            print(f"zone {key[:8]} {layer}: order only ({len(ra)} rings)")
            continue
        sa = {p for r in ra for p in r}
        sb = {p for r in rb for p in r}
        only = sa ^ sb
        xs = [p[0] for p in only] or [0]
        ys = [p[1] for p in only] or [0]
        print(f"zone {key[:8]} {layer}: rings {len(ra)} vs {len(rb)}, points {len(sa)} vs {len(sb)}, "
              f"{len(sa - sb)} only in a, {len(sb - sa)} only in b, "
              f"bbox x {min(xs):.3f}..{max(xs):.3f} y {min(ys):.3f}..{max(ys):.3f}")
print(f"{same} zone layers identical, {diff} differ")
