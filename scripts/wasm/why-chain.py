#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Debug helper: from a wasm-ld --why-extract file (scripts/wasm/why-extract.sh), print the chain of
archive members that led to extracting a given member.
  why-chain.py build/wasm/why-extract.txt sch_edit_frame.cpp.o [more members...]"""
import sys

rows = [l.rstrip("\n").split("\t") for l in open(sys.argv[1]) if "\t" in l]
by_extracted = {}
for r in rows[1:]:
    if len(r) >= 3:
        by_extracted.setdefault(r[1], (r[0], r[2]))


def short(m):
    return m.rsplit("/", 1)[-1]


for want in sys.argv[2:]:
    key = next((k for k in by_extracted if k.endswith("(" + want + ")")), None)
    print("== " + want)
    seen = set()
    while key and key not in seen:
        seen.add(key)
        ref, sym = by_extracted[key]
        print("   %s  <-  %s  via %s" % (short(key), short(ref), sym[:120]))
        key = ref if ref in by_extracted else None
