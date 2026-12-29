#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""A canonical form of a converted board for comparing two imports of the same file: importers give
items random UUIDs, and KiCad's writer orders items that otherwise tie by UUID. Every UUID is replaced
by a hash of the item that holds it (with all UUIDs blanked), and sibling items are put in the order of
their own canonical text. Point lists keep their order.

User layers are named by their names.  --no-render-cache leaves out outline fonts' cached glyphs
(the web core picks a substitute font differently from Fontconfig).

  canon.py [--no-render-cache] <in.kicad_pcb> <out>
  canon.py --items <in> <out>    (items one after another, as import-graphics writes them)
"""
import hashlib
import re
import sys

# lists whose order among their siblings is the writer's choice, not data
UNORDERED = {"footprint", "segment", "arc", "via", "zone", "gr_line", "gr_arc", "gr_circle", "gr_rect", "gr_poly",
             "gr_curve", "gr_text", "gr_text_box", "fp_line", "fp_arc", "fp_circle", "fp_rect", "fp_poly", "fp_curve",
             "fp_text", "fp_text_box", "pad", "dimension", "target", "group", "image", "table", "generated", "property",
             "model", "barcode"}
UUID = re.compile(r"^\"?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\"?$")
# a random (version 4) UUID inside a string, e.g. a footprint path's sheet; name-based ones stay
RANDOM = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
TOKEN = re.compile(r'\(|\)|"(?:\\.|[^"\\])*"|[^\s()"]+')


def parse(text):
    stack = [[]]
    for t in TOKEN.findall(text):
        if t == "(":
            stack.append([])
        elif t == ")":
            done = stack.pop()
            stack[-1].append(done)
        else:
            stack[-1].append(t)
    return stack[0][0]


def ordered(node, texts):
    """The texts of node's children, those of unordered lists last and sorted (a group's members too)."""
    if node and node[0] == "members":
        return texts[:1] + sorted(texts[1:])
    loose = [not isinstance(c, str) and len(c) > 0 and c[0] in UNORDERED for c in node]
    return [t for t, u in zip(texts, loose) if not u] + sorted(t for t, u in zip(texts, loose) if u)


def blanked(node):
    if isinstance(node, str):
        return "U" if UUID.match(node) else RANDOM.sub("U4", node)
    return "(" + " ".join(ordered(node, [blanked(c) for c in node])) + ")"


def name_uuids(node, names):
    """uuid -> a name from the content of the list that declares it"""
    if isinstance(node, str):
        return
    for child in node:
        if not isinstance(child, str) and len(child) == 2 and child[0] == "uuid" and UUID.match(child[1]):
            names[child[1].strip('"')] = hashlib.sha256(blanked(node).encode()).hexdigest()[:16]
        else:
            name_uuids(child, names)


def canonical(node, names, depth):
    if isinstance(node, str):
        if UUID.match(node):
            return names.get(node.strip('"'), "U")
        return RANDOM.sub(lambda m: names.get(m.group(0), "U4"), node)
    texts = ordered(node, [canonical(c, names, depth + 1) for c in node])
    # one line per item at the top levels, so a difference reads as one
    return "(" + ("\n" + " " * depth if depth < 2 else " ").join(texts) + ")"


def by_name_user_layers(tree, drop_render_cache):
    """Name the user layers by what the importer called them (their numbering can follow the order a
    standard library iterates a map in: Allegro's is fixed by a patch, so it may differ from
    kicad-cli's), and leave out cached glyph outlines if asked."""
    names = {}
    for node in tree:
        if not isinstance(node, str) and node and node[0] == "layers":
            for entry in node[1:]:
                if len(entry) >= 4 and entry[1].startswith('"User.'):
                    names[entry[1]] = '"User:' + entry[3].strip('"') + '"'
                    entry[0], entry[1] = "U", names[entry[1]]
            users = sorted((e for e in node[1:] if e[0] == "U"), key=repr)
            node[1:] = [e for e in node[1:] if e[0] != "U"] + users

    def walk(node):
        out = []
        for c in node:
            if isinstance(c, str):
                out.append(names.get(c, c))
            elif not (drop_render_cache and c and c[0] == "render_cache"):
                out.append(walk(c))
        return out

    return walk(tree)


def items(source, out):
    tree = parse("(items " + open(source, encoding="utf-8").read() + ")")
    names = {}
    name_uuids(tree, names)
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        f.writelines(line + "\n" for line in sorted(canonical(c, names, 2) for c in tree[1:]))


def main():
    if sys.argv[1] == "--items":
        return items(*sys.argv[2:4])
    args = [a for a in sys.argv[1:] if a != "--no-render-cache"]
    source, out = args[0], args[1]
    tree = by_name_user_layers(parse(open(source, encoding="utf-8").read()), len(args) != len(sys.argv) - 1)
    names = {}
    name_uuids(tree, names)
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        f.write(canonical(tree, names, 0) + "\n")


if __name__ == "__main__":
    main()
