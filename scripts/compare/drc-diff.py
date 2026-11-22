#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Show what differs between two kicad-cli-style DRC JSON reports (date/version/source ignored).
Usage: drc-diff.py <a.json> <b.json>"""
import json, sys
def load(p):
    d = json.load(open(p))
    out = []
    for key in ("violations", "unconnected_items"):
        for v in d.get(key, []):
            out.append(json.dumps(v, sort_keys=True))
    return out
a, b = load(sys.argv[1]), load(sys.argv[2])
sa, sb = set(a), set(b)
print(f"only in a: {len(sa - sb)}  only in b: {len(sb - sa)}")
for x in sorted(sa - sb)[:2]:
    print("A:", x[:600])
for x in sorted(sb - sa)[:2]:
    print("B:", x[:600])
