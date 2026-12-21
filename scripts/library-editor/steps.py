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
        *pins(),
        *edits_of(base, "S99"),
    ]


MM = 1_000_000  # (events are in nm)


def tool(by, *events, **more):
    return {"by": by, "do": "tool", "events": list(events), **more}


def table(by, *todo, **more):
    return {"by": by, "do": "pinTable", "steps": list(todo), **more}


def pins():
    """The pin tools and the pin table, on a symbol of our own, while someone else has it on the canvas too."""
    first = {"name": "A", "number": "1", "length": 2.54 * MM, "orientation": 0, "type": 0, "shape": 0,
             "nameSize": 1.27 * MM, "numberSize": 1.27 * MM, "visible": True}
    csv = ("Number,Name,Electrical Type,Graphic Style,Orientation,X Position,Y Position,Length\n"
           "1,VCC,Power input,Line,Down,0 mm,-7.62 mm,2.54 mm\n"
           "8,GND,Power input,Line,Up,0 mm,7.62 mm,2.54 mm\n"
           "9,~{RESET},Input,Inverted,Right,-7.62 mm,0 mm,5.08 mm\n")
    return [
        {"by": "a", "do": "new", "name": "Smoke Pins", "reference": "U"},
        {"by": "a", "do": "show", "symbol": "Smoke Pins"},
        {"by": "b", "do": "show", "symbol": "Smoke Pins"},
        # Three pins: one placed, turned on the way, and two repeated from it
        tool("a", {"op": "newPin", "x": 0, "y": 0}, {"op": "placeBegin", "x": 0, "y": 0, "values": first},
             {"op": "placeTo", "x": -7.5 * MM, "y": 0.2 * MM, "snap": True}, {"op": "rotate", "clockwise": False},
             {"op": "rotate", "clockwise": True}, {"op": "placeEnd"}),
        tool("a", {"op": "repeat"}),
        tool("a", {"op": "repeat"}),
        tool("b", {"op": "repeat"}, ok=False),
        # A box selects: what is inside it, or (right to left) what it touches
        tool("a", {"op": "dragStart", "x": -20 * MM, "y": -20 * MM, "mods": 0}, {"op": "areaMove", "x": 10 * MM, "y": 10 * MM},
             {"op": "areaEnd", "x": 20 * MM, "y": 20 * MM}, {"op": "cancel"}),
        tool("b", {"op": "dragStart", "x": 20 * MM, "y": 20 * MM, "mods": 0}, {"op": "areaEnd", "x": -6 * MM, "y": -20 * MM}),
        # A double click asks for a pin's properties, and for nothing where there's nothing
        tool("a", {"op": "double", "at": "1", "dx": 1.27 * MM, "mods": 0, "expect": {"action": "properties"}}, {"op": "cancel"},
             {"op": "double", "x": 50 * MM, "y": 50 * MM, "mods": 0, "expect": {"selection": []}}),
        # A click selects; a drag moves, turned on its way; Esc puts it back
        tool("b", {"op": "click", "at": "1", "mods": 0}, {"op": "moveBegin", "at": "1"},
             {"op": "moveTo", "x": -10 * MM, "y": -5 * MM, "snap": True}, {"op": "moveEnd"}),
        tool("b", {"op": "set", "pins": ["2"]}, {"op": "moveBegin", "at": "2"}, {"op": "moveTo", "x": 5 * MM, "y": 5 * MM, "snap": True},
             {"op": "rotate", "clockwise": True}, {"op": "mirror", "vertical": False}, {"op": "moveEnd"}),
        tool("b", {"op": "moveBegin", "at": "3"}, {"op": "moveTo", "x": 5 * MM, "y": 5 * MM, "snap": False}, {"op": "moveCancel"}),
        tool("a", {"op": "set", "pins": ["1", "3"]}, {"op": "mirror", "vertical": True}),
        tool("a", {"op": "rotate", "clockwise": True}),
        tool("a", {"op": "swap"}),
        # Pin Properties, and one of the properties panel's
        tool("b", {"op": "pin", "pin": "1"},
             {"op": "setPin", "pin": "1", "values": {"length": 5.08 * MM, "type": 1, "shape": 1, "nameSize": 1 * MM,
                                                     "alternates": [{"name": "ALT", "type": 2, "shape": 0}]}}),
        tool("b", {"op": "setPin", "pin": "1", "values": {"length": -1}}, ok=False),
        tool("a", {"op": "properties", "pin": "2"}, {"op": "setProperties", "pin": "2", "values": {"Pin Name": "~{EN}"}}),
        tool("a", {"op": "set", "pins": ["1"]}, {"op": "push", "what": "length"}),
        tool("a", {"op": "push", "what": "nameSize"}),
        # Off the grid, and back on it
        tool("b", {"op": "setPin", "pin": "3", "values": {"x": 1.1 * MM, "y": 2.2 * MM}}),
        tool("b", {"op": "set", "pins": ["3"]}, {"op": "align"}),
        # Two pins in one place become one, and two again
        tool("a", {"op": "setPin", "pin": "3", "values": {"x": 10.16 * MM, "y": 0, "orientation": 1, "name": "S"}}),
        tool("a", {"op": "setPin", "pin": "2", "values": {"x": 10.16 * MM, "y": 0, "orientation": 1, "name": "S"}}),
        tool("a", {"op": "set", "pins": ["2", "3"]}, {"op": "stack"}),
        tool("b", {"op": "set", "pins": ["[2,3]"]}, {"op": "unstack"}),
        {"by": "b", "do": "undo"},
        {"by": "a", "do": "undo"},
        {"by": "a", "do": "redo"},
        {"by": "a", "do": "undo"},
        # The pin table: rows of one name, a number added to them, a value with a unit, a pin added, one deleted
        table("a", {"op": "open", "group": True, "column": 1, "ascending": True},
              {"op": "set", "cells": [{"of": "2-3", "column": 1, "value": "2, 3, 7"}]},
              {"op": "set", "cells": [{"of": "1", "column": 8, "value": "100 mil"}, {"of": "1", "column": 3, "value": "Power input"}]},
              {"op": "set", "cells": [{"of": "1", "column": 8, "value": "long"}]},
              {"op": "add"}, {"op": "set", "cells": [{"of": "last", "column": 1, "value": "12"}, {"of": "last", "column": 2, "value": "NC"}]},
              {"op": "view", "group": False, "column": 2, "ascending": False}, {"op": "remove", "of": ["7"]},
              {"op": "export", "shown": False}, {"op": "apply"}),
        # Someone else's changes while a table is open: theirs stay, and a pin they deleted stays deleted
        table("a", {"op": "open", "group": False}, {"op": "set", "cells": [{"of": "1", "column": 2, "value": "MINE"},
                                                                           {"of": "12", "column": 2, "value": "MINE TOO"}]}),
        tool("b", {"op": "setPin", "pin": "1", "values": {"type": 4}}),
        tool("b", {"op": "set", "pins": ["12"]}, {"op": "delete"}),
        table("a", {"op": "apply"}),
        table("b", {"op": "open", "group": False}, {"op": "import", "text": "nothing here", "replace": True}, ok=False),
        table("b", {"op": "import", "text": csv, "replace": True}, {"op": "export", "shown": True}, {"op": "apply"}),
        {"by": "b", "do": "undo"},
        {"by": "b", "do": "redo"},
        tool("a", {"op": "set", "pins": ["8", "9"]}, {"op": "delete"}),
        {"by": "a", "do": "undo"},
    ]


def edits_of(symbol, pin):
    """The same on a symbol with whatever units, body styles, and pins it has."""
    return [
        {"by": "a", "do": "show", "symbol": symbol},
        {"by": "b", "do": "show", "symbol": symbol},
        tool("a", {"op": "configure"}, {"op": "set", "pins": [pin]}, {"op": "moveBegin", "at": pin},
             {"op": "moveTo", "at": pin, "dx": -2.54 * MM, "snap": True}, {"op": "moveEnd", "anyway": True}),
        tool("b", {"op": "set", "pins": [pin]}, {"op": "rotate", "clockwise": False}),
        tool("b", {"op": "configure", "syncPins": False}, {"op": "setPin", "pin": pin, "values": {"name": "Alone", "length": 7.62 * MM}}),
        tool("a", {"op": "setPin", "pin": pin, "values": {"name": "Together"}}),
        table("b", {"op": "open", "group": True}, {"op": "view", "group": False, "unit": 1}, {"op": "add"}, {"op": "apply"}),
        {"by": "a", "do": "undo"},
        {"by": "b", "do": "undo"},
        {"by": "b", "do": "redo"},
        # Both have it on the canvas when it goes, and comes back
        {"by": "a", "do": "delete", "symbol": symbol},
        {"by": "a", "do": "undo"},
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
