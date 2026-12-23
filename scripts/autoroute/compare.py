# SPDX-License-Identifier: AGPL-3.0-or-later
"""Sum up scripts/autoroute/compare.sh's runs: python3 compare.py <its output directory>"""

import collections
import json
import math
import re
import sys

out = sys.argv[1]
runs = ["before", "freerouting", "sharedcopper"]
rows = collections.OrderedDict()
types = {}
for run in runs:
    with open(f"{out}/{run}.kicad_pcb", encoding="utf-8") as f:
        pcb = f.read()
    with open(f"{out}/{run}.drc.json", encoding="utf-8") as f:
        drc = json.load(f)
    length = 0.0
    for m in re.finditer(r"\(segment\s+\(start (\S+) (\S+)\)\s+\(end (\S+) (\S+)\)", pcb):
        x1, y1, x2, y2 = map(float, m.groups())
        length += math.hypot(x2 - x1, y2 - y1)
    seconds = ""
    if run != "before":
        with open(f"{out}/{run}.json", encoding="utf-8") as f:
            seconds = f"{json.load(f)['ms'] / 1000:.0f}"
    errors = sum(v["severity"] == "error" for v in drc["violations"])
    rows[run] = {
        "unconnected items": len(drc["unconnected_items"]),
        "vias": len(re.findall(r"^\t\(via\b", pcb, re.M)),
        "tracks": len(re.findall(r"^\t\(segment\b", pcb, re.M)),
        "track length, mm": round(length),
        "DRC violations": len(drc["violations"]),
        "  of them errors": errors,
        "routing time, s": seconds,
    }
    types[run] = collections.Counter(f"{v['type']} ({v['severity']})" for v in drc["violations"])

print(f"{'':44}" + "".join(f"{r:>14}" for r in runs))
for key in rows["before"]:
    print(f"{key:44}" + "".join(f"{rows[r][key]!s:>14}" for r in runs))
print("\nDRC violations by type")
for t in sorted(set().union(*types.values())):
    print(f"{t:44}" + "".join(f"{types[r][t]:>14}" for r in runs))
