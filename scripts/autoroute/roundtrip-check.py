# Compare a board before and after a session import (scripts/autoroute/smoke.sh): every footprint
# where it was; every track and via kept (same UUID) except stubs shorter than 1 um, which routers
# drop. Prints a summary; exit 1 if anything else changed.
import math
import re
import sys


def items(path):
    text = open(path, encoding="utf-8").read()
    routes = {}
    for m in re.finditer(r'\((segment|via|arc)\s(.*?)\(uuid "([^"]+)"\)', text, re.S):
        routes[m.group(3)] = (m.group(1), " ".join(m.group(2).split()))
    fps = {}
    # A footprint's placement: "(at x y r)", or "(transform (translate x y) (rotate r) ...)" as
    # KiCad master writes it: whatever follows its uuid up to its first other attribute
    for m in re.finditer(r'\(footprint "[^"]*"\s+\(layer "[^"]*"\)\s+\(uuid "([^"]+)"\)\s*(.*?)\s*\((?:descr|tags|property|path|attr|fp_|pad|sheet)', text, re.S):
        fps[m.group(1)] = " ".join(m.group(2).split())
    return routes, fps


def length(desc):
    s = re.search(r"\(start ([-\d.]+) ([-\d.]+)\)", desc)
    e = re.search(r"\(end ([-\d.]+) ([-\d.]+)\)", desc)
    if not s or not e:
        return math.inf
    return math.hypot(float(s.group(1)) - float(e.group(1)), float(s.group(2)) - float(e.group(2)))


before, fps_before = items(sys.argv[1])
after, fps_after = items(sys.argv[2])
gone = [k for k in before if k not in after]
stubs = [k for k in gone if before[k][0] == "segment" and length(before[k][1]) < 0.001]
moved = [k for k in fps_before if fps_after.get(k) != fps_before[k]]
print(f"  {len(before)} tracks/vias before, {len(after)} after; {len(gone)} gone ({len(stubs)} stubs < 1 um); "
      f"{len(fps_before)} footprints, {len(moved)} moved")
for k in [k for k in gone if k not in stubs][:5]:
    print("  replaced:", before[k])
sys.exit(0 if len(gone) == len(stubs) and not moved and fps_before else 1)
