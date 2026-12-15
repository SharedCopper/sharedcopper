#!/usr/bin/env python3
"""Compare two boards after Update PCB from Schematic, KiCad's (oracle) and ours, footprint by
footprint: library id, value, side, position, rotation, fields, pad nets and attributes, and the
board's net names. UUIDs are not compared (KiCad gives new library items random ones).

One difference is known and only reported: the pinned KiCad marks a footprint "Do not place" when
the update keeps it (no library footprint to replace it with, or replacement off) while the schematic
asks for another footprint (the bug patch 0111 fixes, kicad#26297). So KiCad's side may have an extra
"dnp" attribute on a footprint whose library id isn't the netlist's.

  compare.py <kicad board> <our board> [<kicad api output> <our sync json> [<netlist>]]
Exit 1 if they differ (known differences aside)."""
import json
import re
import sys


def parse(text):
    """KiCad s-expression -> nested lists of strings."""
    tokens = re.finditer(r'\(|\)|"(?:[^"\\]|\\.)*"|[^\s()"]+', text)
    stack = [[]]
    for t in tokens:
        v = t.group(0)
        if v == "(":
            stack.append([])
        elif v == ")":
            node = stack.pop()
            stack[-1].append(node)
        else:
            stack[-1].append(v[1:-1].replace('\\"', '"') if v.startswith('"') else v)
    return stack[0][0]


def kids(node, name):
    return [c for c in node[1:] if isinstance(c, list) and c and c[0] == name]


def kid(node, name):
    k = kids(node, name)
    return k[0] if k else None


def footprints(path):
    board = parse(open(path, encoding="utf-8").read())
    out = {}
    for fp in kids(board, "footprint"):
        props = {p[1]: p[2] for p in kids(fp, "property") if len(p) > 2}
        at = kid(fp, "at")
        tf = kid(fp, "transform")
        if not at and tf:  # the file format since KiCad 10.99 places footprints with a transform
            tr, rot = kid(tf, "translate"), kid(tf, "rotate")
            at = ["at", *(tr[1:] if tr else []), *([rot[1]] if rot and float(rot[1]) else [])]
        pads = {}
        for pad in kids(fp, "pad"):
            net = kid(pad, "net")
            name = (net[-1] if net and len(net) > 1 else "") if net else ""
            pads.setdefault(pad[1], set()).add(name)
        attr = kid(fp, "attr")
        ref = props.get("Reference", "?")
        out.setdefault(ref, []).append({
            "lib": fp[1],
            "layer": (kid(fp, "layer") or [None, None])[1],
            "at": [round(float(x), 4) for x in at[1:]] if at else None,
            "fields": {k: v for k, v in props.items()},
            "pads": {k: sorted(v) for k, v in sorted(pads.items())},
            "attr": attr[1:] if attr else [],
        })
    nets = sorted({n[-1] for n in kids(board, "net") if len(n) > 1} - {""})
    return out, nets


a, anets = footprints(sys.argv[1])
b, bnets = footprints(sys.argv[2])
# The footprint the schematic asks for, by reference (KiCad's netlist)
wanted = {}
if len(sys.argv) > 5:
    for comp in kids(kid(parse(open(sys.argv[5], encoding="utf-8").read()), "components") or ["components"], "comp"):
        ref, fpid = kid(comp, "ref"), kid(comp, "footprint")
        if ref and fpid:
            wanted[ref[1]] = fpid[1]
diffs = []
known = []
for ref in sorted(set(a) | set(b)):
    if ref not in a:
        diffs.append(f"{ref}: only ours")
        continue
    if ref not in b:
        diffs.append(f"{ref}: only KiCad's")
        continue
    if len(a[ref]) != len(b[ref]):
        diffs.append(f"{ref}: {len(a[ref])} vs {len(b[ref])} footprints")
        continue
    for x, y in zip(a[ref], b[ref]):
        kept = ref in wanted and wanted[ref] != x["lib"]
        for k in x:
            if k == "attr" and kept and x[k] != y[k] and [v for v in x[k] if v != "dnp"] == y[k]:
                known.append(f"{ref}.attr: KiCad adds dnp to a kept footprint the schematic swaps (patch 0111)")
            elif x[k] != y[k]:
                diffs.append(f"{ref}.{k}: KiCad {json.dumps(x[k])[:200]} ours {json.dumps(y[k])[:200]}")
if anets != bnets:
    diffs.append(f"nets: only KiCad's {sorted(set(anets) - set(bnets))[:10]}, only ours {sorted(set(bnets) - set(anets))[:10]}")

counts = ""
if len(sys.argv) > 4:
    api = open(sys.argv[3], encoding="utf-8").read()
    k = {f: int(m.group(1)) for f in ("error_count", "warning_count", "new_footprint_count") for m in [re.search(rf"{f}: (\d+)", api)] if m}
    ours = json.load(open(sys.argv[4], encoding="utf-8"))["steps"][0]["result"]
    counts = f" KiCad errors/warnings/new {k.get('error_count', 0)}/{k.get('warning_count', 0)}/{k.get('new_footprint_count', 0)}," \
             f" ours {ours.get('errors')}/{ours.get('warnings')}/{ours.get('newFootprints')};"
    if (k.get("error_count", 0), k.get("warning_count", 0), k.get("new_footprint_count", 0)) != (ours.get("errors"), ours.get("warnings"), ours.get("newFootprints")):
        diffs.append("report counts differ")

print(f"{len(a)} footprints, {len(anets)} nets;{counts} {'identical' if not diffs else f'{len(diffs)} differences'}"
      f"{f', {len(known)} known' if known else ''}")
for d in diffs[:30]:
    print("  " + d)
for d in known[:5]:
    print("  known: " + d)
if len(known) > 5:
    print(f"  known: ... {len(known) - 5} more")
sys.exit(1 if diffs else 0)
