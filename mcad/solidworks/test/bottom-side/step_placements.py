"""Where each part of a STEP assembly lands.

  python -I step_placements.py <file.step>                      placements as JSON
  python -I step_placements.py <kicad.step> --check <board.kicad_pcb> [--sw <sw-placements.json>] [--sw-step <sw.step>]
      compare KiCad's STEP with SharedCopper's mapping (idx-reference.md §4.4):
      a part at KiCad (x, y) and displayed angle θ sits at (x, -y), with matrix
      R(θ) on top and R(θ)·diag(1, -1, -1) on the bottom, no 180° offset; with
      --sw, also where the add-in put each part in SolidWorks (SwHarness bottom);
      with --sw-step, SolidWorks' own STEP export of that assembly, matched by
      position (SolidWorks names no instances).

Follows NEXT_ASSEMBLY_USAGE_OCCURRENCE links from the root, composing each
ITEM_DEFINED_TRANSFORMATION, and prints for each leaf its origin, local X and Z
axes, and where the chiral part's tab centre (1.5, -1.0, 1.5 mm, model space)
lands.

Lengths in mm (KiCad writes mm, SolidWorks metres). Stdlib only; enough of STEP
for what OpenCascade (KiCad) and SolidWorks write. They order a transformation's
two placements differently; the child's own representation says which is which.
"""
import json
import re
import sys

TAB = (1.5, -1.0, 1.5)
UNIT = [1.0]  # mm per length unit of the file being read


def parse(path):
    text = open(path, encoding="utf-8", errors="replace").read()
    data = text[text.index("DATA;") + 5:]
    ents = {}
    for m in re.finditer(r"#(\d+)\s*=\s*(.*?);\s*(?=#\d+\s*=|ENDSEC)", data, re.S):
        ents[int(m.group(1))] = " ".join(m.group(2).split())
    return ents


def refs(s):
    return [int(x) for x in re.findall(r"#(\d+)", s)]


def args_of(body, name):
    m = re.search(name + r"\s*\((.*)\)", body)
    return m.group(1) if m else None


def vec(ents, i):
    return [float(x) for x in re.search(r"\(\s*'[^']*'\s*,\s*\(([^)]*)\)", ents[i]).group(1).split(",")]


def unit(v):
    n = sum(x * x for x in v) ** 0.5
    return [x / n for x in v]


def cross(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def length_unit(ents):
    for b in ents.values():
        if "LENGTH_UNIT" in b:
            if ".MILLI." in b:
                return 1.0
            if ".CENTI." in b:
                return 10.0
            if "SI_UNIT" in b and ".METRE." in b:
                return 1000.0
            if "INCH" in b.upper():
                return 25.4
    return 1.0


def axis(ents, i):
    """AXIS2_PLACEMENT_3D -> 4x4 matrix (columns: x, y, z, origin in mm)."""
    r = refs(ents[i])
    o = [v * UNIT[0] for v in vec(ents, r[0])]
    z = unit(vec(ents, r[1])) if len(r) > 1 else [0, 0, 1]
    x = unit(vec(ents, r[2])) if len(r) > 2 else [1, 0, 0]
    x = unit([x[k] - sum(x[j] * z[j] for j in range(3)) * z[k] for k in range(3)])
    y = cross(z, x)
    return [[x[0], y[0], z[0], o[0]], [x[1], y[1], z[1], o[1]], [x[2], y[2], z[2], o[2]], [0, 0, 0, 1]]


def mul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]


def inv(m):
    r = [[m[j][i] for j in range(3)] for i in range(3)]
    t = [-sum(r[i][k] * m[k][3] for k in range(3)) for i in range(3)]
    return [r[0] + [t[0]], r[1] + [t[1]], r[2] + [t[2]], [0, 0, 0, 1]]


def apply(m, p):
    return [round(sum(m[i][k] * p[k] for k in range(3)) + m[i][3], 4) for i in range(3)]


def kicad_footprints(board):
    """Reference -> (x, y, displayed angle, bottom?) from a .kicad_pcb."""
    text = open(board, encoding="utf-8").read()
    found = {}
    for chunk in re.split(r"\n\t\(footprint ", text)[1:]:
        layer = re.search(r'\(layer "([FB])\.Cu"\)', chunk).group(1)
        at = re.search(r"\n\t\t\(at ([-\d.]+) ([-\d.]+)(?: ([-\d.]+))?\)", chunk)
        ref = re.search(r'\(property "Reference" "([^"]+)"', chunk).group(1)
        found[ref] = (float(at.group(1)), float(at.group(2)), float(at.group(3) or 0), layer == "B")
    return found


def predicted(x, y, theta, bottom, p):
    """SharedCopper's mapping applied to model point p."""
    import math
    c, s = math.cos(math.radians(theta)), math.sin(math.radians(theta))
    px, py, pz = p
    if bottom:
        py, pz = -py, -pz  # diag(1, -1, -1)
    return [round(x + c * px - s * py, 4), round(-y + s * px + c * py, 4), pz]


def check(kicad, board, sw=None, sw_step=None):
    sys.stdout.reconfigure(encoding="utf-8")
    fps = kicad_footprints(board)

    def near(a, b):
        return abs(a[0] - b[0]) < 1e-3 and abs(a[1] - b[1]) < 1e-3

    def xy(p):
        return f"({p[0]:g}, {p[1]:g})"

    head = "| Ref | Side | θ | Tab, KiCad STEP (x, y) | Tab, SharedCopper mapping |"
    if sw is not None:
        head += " Tab, SolidWorks (add-in) |"
    if sw_step is not None:
        head += " In SolidWorks' STEP |"
    head += " Local Z | Result |"
    print(head)
    print("|" + " --- |" * (head.count("|") - 1))
    ok = True
    # SolidWorks' own STEP names no instances: its chiral parts, matched by where their tab is
    sw_leaves = [p for p in (sw_step or []) if "CHIRAL" in (p["product"] or "").upper()]
    for ref in sorted(fps, key=lambda r: (not fps[r][3], fps[r][2])):
        x, y, theta, bottom = fps[ref]
        leaf = next(p for p in kicad if f"/{ref}/" in p["path"] + "/")
        want = predicted(x, y, theta, bottom, TAB)
        got = leaf["tab"]
        zs = [leaf["z"]]
        good = near(got, want)
        row = f"| {ref} | {'bottom' if bottom else 'top'} | {theta:g}° | {xy(got)} | {xy(want)} |"
        if sw is not None:
            s = next((p for p in sw if p["ref"] == ref), None)
            good = good and s is not None and near(s["tab"], got) and s.get("model", False)
            row += f" {xy(s['tab']) if s else 'missing'} |"
            if s:
                zs.append(s["z"])
        if sw_step is not None:
            m = next((p for p in sw_leaves if near(p["tab"], got)), None)
            good = good and m is not None
            row += f" {xy(m['tab']) if m else 'not found'} |"
            if m:
                zs.append(m["z"])
        good = good and all((z[2] < 0) == bottom for z in zs)
        ok = ok and good
        print(row + f" {' / '.join('down' if z[2] < 0 else 'up' for z in zs)} | {'pass' if good else 'FAIL'} |")
    return ok


def placements(path):
    ents = parse(path)
    UNIT[0] = length_unit(ents)
    # NAUO: parent PD -> [(child PD, NAUO id, name)]
    children, parents = {}, set()
    for i, b in ents.items():
        a = args_of(b, "NEXT_ASSEMBLY_USAGE_OCCURRENCE")
        if a and b.startswith("NEXT_ASSEMBLY_USAGE_OCCURRENCE"):
            names = re.findall(r"'([^']*)'", a)
            r = refs(a)
            children.setdefault(r[0], []).append((r[1], i, names[1] if len(names) > 1 else names[0]))
            parents.add(r[1])
    # NAUO -> transform, via PRODUCT_DEFINITION_SHAPE and CONTEXT_DEPENDENT_SHAPE_REPRESENTATION
    pds_of = {refs(args_of(b, "PRODUCT_DEFINITION_SHAPE"))[0]: i
              for i, b in ents.items() if b.startswith("PRODUCT_DEFINITION_SHAPE")}
    # A product definition's shape representation (SHAPE_DEFINITION_REPRESENTATION of its PDS)
    rep_of_pd = {}
    for i, b in ents.items():
        if b.startswith("SHAPE_DEFINITION_REPRESENTATION"):
            pds, rep = refs(args_of(b, "SHAPE_DEFINITION_REPRESENTATION"))[:2]
            rep_of_pd[refs(args_of(ents[pds], "PRODUCT_DEFINITION_SHAPE"))[0]] = rep
    xf_of_pds = {}
    for i, b in ents.items():
        if b.startswith("CONTEXT_DEPENDENT_SHAPE_REPRESENTATION"):
            rel, pds = refs(args_of(b, "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION"))
            rep1, rep2 = refs(args_of(ents[rel], "REPRESENTATION_RELATIONSHIP"))[:2]
            idt = refs(args_of(ents[rel], "REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION"))[0]
            a1, a2 = refs(args_of(ents[idt], "ITEM_DEFINED_TRANSFORMATION"))[:2]
            xf_of_pds[pds] = (rep1, rep2, axis(ents, a1), axis(ents, a2))

    def xf(nauo, child):
        """The child's placement in its parent. Item 1 is in rep 1, item 2 in rep 2: the child is the one whose
        representation is its own (OpenCascade writes the child first, SolidWorks the parent)."""
        t = xf_of_pds.get(pds_of.get(nauo))
        if t is None:
            return None
        rep1, rep2, m1, m2 = t
        return mul(m1, inv(m2)) if rep_of_pd.get(child) == rep2 else mul(m2, inv(m1))

    pd_name = {}
    for i, b in ents.items():
        if b.startswith("PRODUCT_DEFINITION ") or b.startswith("PRODUCT_DEFINITION("):
            form = refs(b)[0]
            prod = refs(ents[form])[-1]
            pd_name[i] = re.findall(r"'([^']*)'", ents[prod])[0]

    eye = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
    out = []

    def walk(pd, m, path):
        kids = children.get(pd, [])
        if not kids:
            o = apply(m, (0, 0, 0))
            out.append({
                "path": "/".join(path), "product": pd_name.get(pd),
                "origin": o,
                "x": [round(v - w, 4) for v, w in zip(apply(m, (1, 0, 0)), o)],
                "z": [round(v - w, 4) for v, w in zip(apply(m, (0, 0, 1)), o)],
                "tab": apply(m, TAB),
            })
        for child, nauo, name in kids:
            walk(child, mul(m, xf(nauo, child) or eye), path + [name])

    for root in [pd for pd in children if pd not in parents]:
        walk(root, eye, [pd_name.get(root, "?")])
    return out


def main(argv):
    opts = {argv[i]: argv[i + 1] for i in range(1, len(argv) - 1, 2)}
    out = placements(argv[0])
    if "--check" in opts:
        sw = json.load(open(opts["--sw"], encoding="utf-8")) if "--sw" in opts else None
        sw_step = placements(opts["--sw-step"]) if "--sw-step" in opts else None
        return 0 if check(out, opts["--check"], sw, sw_step) else 1
    json.dump(out, sys.stdout, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
