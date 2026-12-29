#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""A canonical form of a converted project, all its files in one text, for comparing two conversions of the same
design (canon.py has the reasons for a board's). KiCad's schematic side walks sets of pointers too, so where a program's
memory lies decides:

 - which item gets which UUID, and in what order alike items are written;
 - which of a library symbol's variants keeps its name, and the numbers the others get ("R_1", "R_2"): all of them are
   named by what they are instead;
 - which of two opposite corners a rectangle starts from;
 - the pin's name in a power symbol that several nets of an EasyEDA Pro design share (the net is the symbol's value);
 - the last fraction of a micrometer of a zone's fill, which is cut in the order of the items around it: a fill is its
   number of points and its area here (scripts/zones compares fills point by point).

A sheet's UUID is in other files' paths, so all files share one table of names. *.kicad_prl (a view's state) and *.pro
(the KiCad 5 file a conversion started from, which only the command line leaves there) are left out.

  canon-project.py <directory> <out>
"""
import hashlib
import importlib.util
import pathlib
import re
import sys

spec = importlib.util.spec_from_file_location("canon", pathlib.Path(__file__).with_name("canon.py"))
canon = importlib.util.module_from_spec(spec)
spec.loader.exec_module(canon)
canon.UNORDERED |= {"wire", "bus", "bus_entry", "bus_alias", "junction", "no_connect", "label", "global_label",
                    "hierarchical_label", "netclass_flag", "directive_label", "text", "text_box", "rule_area", "polyline",
                    "rectangle", "circle", "bezier", "symbol", "sheet", "pin", "path", "project"}
DESIGN = {".kicad_sch", ".kicad_sym", ".kicad_mod", ".kicad_pcb"}


def quoted(text):
    return text.strip('"')


def corners(node):
    """Rectangles from their lower left corner."""
    for child in node:
        if not isinstance(child, str):
            corners(child)
    if not node or node[0] != "rectangle":
        return
    ends = {c[0]: c for c in node[1:] if not isinstance(c, str) and c and c[0] in ("start", "end")}
    if len(ends) == 2:
        xs, ys = (sorted((ends["start"][i], ends["end"][i]), key=float) for i in (1, 2))
        ends["start"][1:], ends["end"][1:] = [xs[0], ys[0]], [xs[1], ys[1]]


def power_pins(node):
    """No names on the pins of power symbols."""
    def blank(part):
        for child in part:
            if not isinstance(child, str) and child:
                if child[0] == "name" and part[0] == "pin":
                    child[1] = '""'
                blank(child)

    for child in node:
        if not isinstance(child, str) and child:
            if child[0] == "symbol" and any(not isinstance(c, str) and c and c[0] == "power" for c in child):
                blank(child)
            else:
                power_pins(child)


def fill_sizes(tree):
    for zone in tree:
        if isinstance(zone, str) or not zone or zone[0] != "zone":
            continue
        for fill in zone:
            if isinstance(fill, str) or not fill or fill[0] != "filled_polygon":
                continue
            for i, part in enumerate(fill):
                if not isinstance(part, str) and part[0] == "pts" and all(p[0] == "xy" for p in part[1:]):
                    at = [(float(p[1]), float(p[2])) for p in part[1:]]
                    area = sum(at[k - 1][0] * at[k][1] - at[k][0] * at[k - 1][1] for k in range(len(at))) / 2
                    fill[i] = ["pts", str(len(at)), f"{area:.2f}"]


def renamed(node, old, new):
    """The library symbol @a node, and its units ("R_1_0_1"), under another name."""
    node[1] = f'"{new}"'
    for child in node[2:]:
        if not isinstance(child, str) and child and child[0] == "symbol" and quoted(child[1]).startswith(old + "_"):
            child[1] = f'"{new}{quoted(child[1])[len(old):]}"'


def symbols_by_content(tree):
    """Name the variants of a sheet's library symbols by what they are."""
    held = next((c for c in tree if not isinstance(c, str) and c and c[0] == "lib_symbols"), [])
    # (a variant has no library in its name; "lib:R" has units named "R_0_1")
    numbered = {n: re.fullmatch(r"(.*)_\d+", n) for n in (quoted(node[1]) for node in held[1:]) if ":" not in n}
    bases = {m[1] for m in numbered.values() if m}
    names = {}
    for node in held[1:]:
        full = quoted(node[1])
        short = full.split(":", 1)[-1]
        base = numbered[full][1] if numbered.get(full) else short
        if base not in bases:
            continue
        renamed(node, short, base)
        names[full] = f"{base}#{hashlib.sha256(canon.blanked(node).encode()).hexdigest()[:12]}"
        renamed(node, base, names[full])
    # (two that are the same are one)
    seen = set()
    held[:] = [n for n in held if isinstance(n, str) or not (n[1] in seen or seen.add(n[1]))]
    for item in tree:
        if isinstance(item, str) or not item or item[0] != "symbol":
            continue
        fields = {c[0]: c for c in item[1:] if not isinstance(c, str) and c and c[0] in ("lib_name", "lib_id")}
        used = quoted((fields.get("lib_name") or fields["lib_id"])[1])
        item[:] = [c for c in item if c is not fields.get("lib_name")]
        item.insert(1, ["lib_name", f'"{names.get(used, used)}"'])


def main():
    directory, out = pathlib.Path(sys.argv[1]), sys.argv[2]
    files = sorted(p for p in directory.rglob("*") if p.is_file() and p.suffix not in (".kicad_prl", ".pro"))
    trees, names = {}, {}
    for path in files:
        if path.suffix not in DESIGN:
            continue
        tree = canon.parse(path.read_text(encoding="utf-8"))
        if path.suffix == ".kicad_pcb":
            tree = canon.by_name_user_layers(tree, False)
            fill_sizes(tree)
        corners(tree)
        power_pins(tree)
        if path.suffix == ".kicad_sch":
            symbols_by_content(tree)
        trees[path] = tree
        canon.name_uuids(tree, names)
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        for path in files:
            f.write(f"== {path.relative_to(directory).as_posix()}\n")
            if path in trees:
                f.write(canon.canonical(trees[path], names, 0) + "\n")
            elif path.suffix in (".kicad_pro", ".kicad_dru") or path.name.endswith("-lib-table"):
                text = path.read_text(encoding="utf-8")
                f.write(canon.RANDOM.sub(lambda m: names.get(m.group(0), "U4"), text) + "\n")
            else:
                f.write(hashlib.sha256(path.read_bytes()).hexdigest() + "\n")


if __name__ == "__main__":
    main()
