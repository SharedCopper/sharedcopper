#!/usr/bin/env python3
"""The libraries of scripts/library-editor/smoke.sh and an edit script for each (core-harness/src/sym_edit_script.h).

  steps.py <kicad source> <official symbol libraries (scripts/symlib/fetch.sh)> <out>
Writes <out>/libs/<library> (a .kicad_sym file, or a .kicad_symdir folder) and <out>/scripts/<library>.json."""
import json
import os
import re
import shutil
import sys

kicad, official, out = sys.argv[1:4]

# Units, body styles, derived symbols, power symbols, drawing-only symbols, and file versions from 2023 on
FILES = [
    "demos/complex_hierarchy/complex_hierarchy.kicad_sym",
    "demos/interf_u/interf_u.kicad_sym",
    "demos/kit-dev-coldfire-xilinx_5213/kit-coldfire_schlib.kicad_sym",
    "demos/pic_programmer/pic_programmer.kicad_sym",
    "demos/video/libs/video_schlib.kicad_sym",
    "demos/cm5_minima/CM5IO.kicad_sym",
    "qa/data/eeschema/acme_power.kicad_sym",
    "qa/data/eeschema/issue19646/Library.kicad_sym",
    "qa/data/eeschema/issue25900_74xx.kicad_sym",
    "qa/data/eeschema/libs/4xxx.kicad_sym",
]
FOLDERS = ["Device", "74xx"]


def symbols(text):
    """The library's symbols: name -> its s-expression."""
    found, depth, start, i = {}, 0, 0, 0
    while i < len(text):
        c = text[i]
        if c == '"':
            i += 1
            while text[i] != '"':
                i += 2 if text[i] == "\\" else 1
        elif c == "(":
            depth += 1
            if depth == 2:
                start = i
        elif c == ")":
            if depth == 2 and (m := re.match(r'\(symbol\s+"((?:[^"\\]|\\.)*)"', text[start:i + 1])):
                found[m[1]] = text[start:i + 1]
            depth -= 1
        i += 1
    return found


def steps(name, parts):
    parents = {m[1] for t in parts.values() if (m := re.search(r'\(extends\s+"([^"]*)"\)', t))}
    # The symbol the edits are about: with a pin to change, and with symbols derived from it if the library has any
    # (not one whose name is escaped: the script finds a symbol by its name)
    usable = [n for n, t in parts.items() if "{" not in n and "\\" not in n and "(extends" not in t
              and "(in_bom no)" not in t and re.search(r'\(number\s+"\w+"', t)]
    if not usable:
        sys.exit(f"{name}: no symbol to edit")
    first = next((n for n in usable if n in parents), usable[0])
    pin = re.search(r'\(number\s+"(\w+)"', parts[first])[1]
    base = "Smoke Base"
    return first, [
        {"by": "a", "do": "new", "name": "Smoke Part", "reference": "IC"},
        {"by": "b", "do": "new", "name": "Smoke Part", "ok": False},
        {"by": "a", "do": "new", "name": "   ", "ok": False},
        {"by": "b", "do": "duplicate", "symbol": first},
        # ("/" is escaped in a symbol's name)
        {"by": "a", "do": "rename", "symbol": first, "name": "Smoke/Renamed"},
        {"by": "b", "do": "rename", "symbol": "Smoke/Renamed", "name": "Smoke Part", "ok": False},
        {"by": "b", "do": "undo"},
        {"by": "b", "do": "redo"},
        {"by": "a", "do": "undo"},
        {"by": "b", "do": "new", "name": "Smoke Derived", "parent": first},
        {"by": "a", "do": "rename", "symbol": first, "name": base},
        {"by": "a", "do": "replace", "symbol": base, "class": "SCH_PIN", "ref": pin,
         "from": f'(number "{pin}"', "to": '(number "S99"'},
        {"by": "b", "do": "replace", "symbol": base, "class": "LIB_SYMBOL", "from": "(in_bom yes)", "to": "(in_bom no)"},
        {"by": "b", "do": "replace", "symbol": "Smoke Part", "class": "SCH_FIELD", "ref": "Reference",
         "from": '"Reference" "IC"', "to": '"Reference" "Q"'},
        {"by": "a", "do": "delete", "symbol": base},
        {"by": "b", "do": "duplicate", "symbol": "Smoke Part"},
        {"by": "a", "do": "undo"},
        {"by": "a", "do": "redo"},
        {"by": "a", "do": "undo"},
        {"by": "a", "do": "undo"},
        {"by": "a", "do": "redo"},
    ]


os.makedirs(os.path.join(out, "libs"))
os.makedirs(os.path.join(out, "scripts"))
libraries = {}
for f in FILES:
    name = os.path.basename(f)
    shutil.copyfile(os.path.join(kicad, f), os.path.join(out, "libs", name))
    with open(os.path.join(kicad, f), encoding="utf-8") as fd:
        libraries[name] = symbols(fd.read())
for f in FOLDERS:
    name = f + ".kicad_symdir"
    os.mkdir(os.path.join(out, "libs", name))
    libraries[name] = {}
    with open(os.path.join(official, "libs", f + ".json"), encoding="utf-8") as fd:
        bundle = json.load(fd)["symbols"]
    for symbol, text in bundle.items():
        with open(os.path.join(out, "libs", name, symbol + ".kicad_sym"), "w", encoding="utf-8", newline="\n") as fd:
            fd.write(text)
        libraries[name].update(symbols(text))
for name, parts in libraries.items():
    first, todo = steps(name, parts)
    with open(os.path.join(out, "scripts", name + ".json"), "w", encoding="utf-8") as fd:
        json.dump({"steps": todo}, fd, indent=1)
    print(f"{name}: {len(parts)} symbols, editing {first}", file=sys.stderr)
