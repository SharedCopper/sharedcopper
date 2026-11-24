#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
# Summary of the schematic viewer comparison (app/test/sch-compare.mjs results.json, one per renderer):
# per colour class, the share of pixels drawn on one side only beyond 1 px: pooled over every sheet
# (pixel-weighted), and the median and max over the sheets where the class has at least MIN_PIXELS
# (a class with a handful of pixels on a sheet says nothing); per project, the worst sheet.
# Markdown on stdout.
#
#   python3 -I scripts/compare/sch-view-summary.py build/viewer/sch-browser/results.json [.../results.json ...]
import json
import statistics
import sys

MIN_PIXELS = 200


def pct(x):
    return f"{x * 100:.2f}%" if x is not None else "-"


def union(c):
    # pixels of the class on either side; mismatchBeyondTolerance = far / union
    far = c["oursOnlyFar"] + c["refOnlyFar"]
    m = c["mismatchBeyondTolerance"]
    return far / m if m else max(c["refPixels"], c["ourPixels"])


def stats(sheets, key, i):
    cs = [s[key]["classes"][i] for s in sheets if s.get(key)]
    big = [c["mismatchBeyondTolerance"] for c in cs if union(c) >= MIN_PIXELS]
    far = sum(c["oursOnlyFar"] + c["refOnlyFar"] for c in cs)
    total = sum(union(c) for c in cs)
    return (far / total if total else None, len(big), statistics.median(big) if big else None, max(big) if big else None)


for path in sys.argv[1:]:
    r = json.load(open(path))
    sheets = [s for p in r["projects"] for s in p.get("sheets", []) if "nosheet" in s]
    errors = [(p["stem"], p["error"]) for p in r["projects"] if "error" in p]
    errors += [(p["stem"], f'page {s["page"]}: {s["error"]}') for p in r["projects"] for s in p.get("sheets", []) if "error" in s]
    print(f"### {r['renderer']} ({r['browser']}, {r['dpi']} dpi): {len(r['projects'])} projects, {len(sheets)} sheets\n")
    for stem, e in errors:
        print(f"- ERROR {stem}: {e.splitlines()[0]}")
    if errors:
        print()
    if not sheets:
        continue
    names = [c["name"] for c in sheets[0]["nosheet"]["classes"]]
    have_vs = any(s.get("vs") for s in sheets)
    head = "| Colour class | pooled | sheets (≥ 200 px) | median | max |"
    print(head + (" vs other renderer: pooled | median |" if have_vs else ""))
    print("|---|---|---|---|---|" + ("---|---|" if have_vs else ""))
    for i, name in enumerate(names):
        pooled, n, med, mx = stats(sheets, "nosheet", i)
        row = f"| {name} | {pct(pooled)} | {n} | {pct(med)} | {pct(mx)} |"
        if have_vs:
            vp, _, vmed, _ = stats(sheets, "vs", i)
            row += f" {pct(vp)} | {pct(vmed)} |"
        print(row)

    def overall(key):
        ss = [s[key] for s in sheets if s.get(key)]
        far = sum(c["oursOnlyFar"] + c["refOnlyFar"] for s in ss for c in s["classes"])
        total = sum(union(c) for s in ss for c in s["classes"])
        vals = [s["mismatchBeyondTolerance"] for s in ss]
        return (far / total if total else None, len(vals), statistics.median(vals) if vals else None, max(vals) if vals else None)

    p, n, med, mx = overall("nosheet")
    row = f"| **all classes, no drawing sheet** | {pct(p)} | {n} | {pct(med)} | {pct(mx)} |"
    if have_vs:
        vp, _, vmed, _ = overall("vs")
        row += f" {pct(vp)} | {pct(vmed)} |"
    print(row)
    p, n, med, mx = overall("full")
    print(f"| **whole page, with the drawing sheet** | {pct(p)} | {n} | {pct(med)} | {pct(mx)} |" + (" | |" if have_vs else ""))
    print()
    print("| Project | sheets | worst sheet (no drawing sheet) | draw ms (median) |")
    print("|---|---|---|---|")
    for proj in r["projects"]:
        ss = [s for s in proj.get("sheets", []) if "nosheet" in s]
        if not ss:
            continue
        worst = max(ss, key=lambda s: s["nosheet"]["mismatchBeyondTolerance"])
        ms = statistics.median([s["full"]["renderMs"] for s in ss])
        print(f"| {proj['stem']} | {len(ss)} | page {worst['page']}: {pct(worst['nosheet']['mismatchBeyondTolerance'])} | {ms:.0f} |")
    print()
