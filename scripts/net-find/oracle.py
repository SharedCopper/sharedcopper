#!/usr/bin/env python3
"""The net inspector's figures against the board file (scripts/net-find/smoke.sh). For each project, the last
"nets" step of copy a (after the final rename) against a count over the final saved board
(sync-native-<name>.json.copy0.kicad_pcb, every copy the same): the same nets, each with as many pads and vias,
and a routed length within 1 % (or 0.5 mm) of its tracks' and arcs' lengths summed (KiCad's path optimisations
at pads and vias move it a little either way; video's +3.3V: 167.59 mm against 167.38 mm) and not zero where the
net has tracks. kicad-cli has no net length report, so the count is this script's.

  oracle.py <sync dir> <project .kicad_pcb ...>
Exit 1 when one check fails."""
import json
import math
import os
import re
import sys
from collections import defaultdict

sync, boards = sys.argv[1], sys.argv[2:]
failed = False

TOKEN = re.compile(r'\(|\)|"(?:[^"\\]|\\.)*"|[^\s()"]+')


def parse(text):
    """The s-expression as nested lists; strings unquoted."""
    stack = [[]]
    for t in TOKEN.findall(text):
        if t == "(":
            stack.append([])
        elif t == ")":
            done = stack.pop()
            stack[-1].append(done)
        elif t.startswith('"'):
            stack[-1].append(re.sub(r'\\(.)', r'\1', t[1:-1]))
        else:
            stack[-1].append(t)
    return stack[0][0]


def child(node, name):
    return next((c for c in node if isinstance(c, list) and c and c[0] == name), None)


def children(node, name):
    return [c for c in node if isinstance(c, list) and c and c[0] == name]


def net_of(node):
    n = child(node, "net")
    return n[1] if n and len(n) > 1 else ""


def xy(node, name):
    c = child(node, name)
    return float(c[1]), float(c[2])


def arc_length(s, m, e):
    """The arc through start, mid and end."""
    ax, ay = s
    bx, by = m
    cx, cy = e
    d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
    if abs(d) < 1e-12:
        return math.dist(s, e)
    ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d
    uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d
    r = math.dist((ux, uy), s)
    a0, a1, a2 = (math.atan2(p[1] - uy, p[0] - ux) for p in (s, m, e))
    sweep = (a2 - a0) % (2 * math.pi)
    if (a1 - a0) % (2 * math.pi) > sweep:
        sweep = 2 * math.pi - sweep
    return r * sweep


def count(board):
    pads, vias, length = defaultdict(int), defaultdict(int), defaultdict(float)
    for fp in children(board, "footprint"):
        for pad in children(fp, "pad"):
            if net_of(pad):
                pads[net_of(pad)] += 1
    for v in children(board, "via"):
        if net_of(v):
            vias[net_of(v)] += 1
    for s in children(board, "segment"):
        if net_of(s):
            length[net_of(s)] += math.dist(xy(s, "start"), xy(s, "end"))
    for a in children(board, "arc"):
        if net_of(a):
            length[net_of(a)] += arc_length(xy(a, "start"), xy(a, "mid"), xy(a, "end"))
    return pads, vias, length


for pcb in boards:
    name = os.path.basename(pcb)[: -len(".kicad_pcb")]
    print(f"== {name}")
    steps = json.load(open(os.path.join(sync, f"sync-native-{name}.json"), encoding="utf-8"))["steps"]
    last = [s for s in steps if s.get("do") == "pcbInspect" and s.get("action") == "nets" and s.get("by") == "a"][-1]
    inspector = {n["name"]: n for n in last["inspector"]["nets"]}
    board = parse(open(os.path.join(sync, f"sync-native-{name}.json.copy0.kicad_pcb"), encoding="utf-8").read())
    pads, vias, length = count(board)

    # (every net a pad, via, track or zone uses)
    used = set(pads) | set(vias) | set(length) | {net_of(z) for z in children(board, "zone") if net_of(z)}
    names_same = set(inspector) == used
    print(f"  nets: inspector {len(inspector)}, board file {len(used)} {'(the same)' if names_same else 'DIFFER'}")
    if not names_same:
        failed = True
        print(f"     only in the inspector: {sorted(set(inspector) - used)[:10]}")
        print(f"     only in the file: {sorted(used - set(inspector))[:10]}")

    bad = []
    for n, row in inspector.items():
        raw_mm = length.get(n, 0.0)
        routed_mm = row["trackLength"] / 1e6
        if row["pads"] != pads.get(n, 0) or row["vias"] != vias.get(n, 0):
            bad.append(f"{n}: pads {row['pads']} vs {pads.get(n, 0)}, vias {row['vias']} vs {vias.get(n, 0)}")
        elif abs(routed_mm - raw_mm) > max(0.01 * raw_mm, 0.5) or (raw_mm > 0 and routed_mm <= 0):
            bad.append(f"{n}: routed {routed_mm:.4f} mm, the file's tracks {raw_mm:.4f} mm")
    print(f"  pads, vias and routed length per net: {'as the file' if not bad else f'{len(bad)} DIFFER'}")
    for b in bad[:10]:
        print(f"     {b}")
    failed |= bool(bad)

    renamed = "SC_KEPT" in inspector and "SC_KEPT" in used
    print(f"  the last rename (SC_KEPT) in the file: {'yes' if renamed else 'NO'}")
    failed |= not renamed

print("ORACLE:", "FAIL" if failed else "PASS")
sys.exit(1 if failed else 0)
