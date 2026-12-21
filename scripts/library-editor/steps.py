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
        *graphics(),
        *properties(),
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


def draw(by, name, points, end="click", **more):
    """A shape drawn with the tool of this name: clicks at @a points (in mm), the last one as @a end says."""
    clicks = [{"op": "drawTool", "tool": name, **more}]
    for x, y in points:
        clicks += [{"op": "drawMotion", "x": x * MM, "y": y * MM}, {"op": "drawClick", "x": x * MM, "y": y * MM}]
    if end == "double":
        clicks[-1]["double"] = True
    elif end != "click":
        clicks.append({"op": "drawKey", "key": end})
    return tool(by, *clicks, {"op": "drawTool", "tool": ""})


def drag(by, start, to, mods=0):
    """The point under the pointer at @a start goes to @a to (mm)."""
    return tool(by, {"op": "pointMotion", "x": start[0] * MM, "y": start[1] * MM, "expect": {"/points/hovered": True}},
                {"op": "pointDown", "x": start[0] * MM, "y": start[1] * MM},
                {"op": "pointDrag", "x": to[0] * MM, "y": to[1] * MM, "mods": mods, "expect": {"/points/dragging": True}},
                {"op": "pointUp", "x": to[0] * MM, "y": to[1] * MM})


def click(x, y):
    return {"op": "click", "x": x * MM, "y": y * MM, "mods": 0}


def graphics():
    """Drawing, edit points, text, the anchor, fields, and the clipboard, on a symbol of our own."""
    return [
        {"by": "a", "do": "new", "name": "Smoke Graphics", "reference": "U"},
        {"by": "a", "do": "show", "symbol": "Smoke Graphics"},
        {"by": "b", "do": "show", "symbol": "Smoke Graphics"},
        tool("a", {"op": "configure", "editable": True}),
        tool("b", {"op": "configure", "editable": True}),
        # Every tool, each arc mode, and each way to end a shape
        draw("a", "rectangle", [(-10.16, -7.62), (10.16, 7.62)]),
        draw("b", "circle", [(-5.08, 0), (-5.08, 2.54)]),
        draw("a", "ellipse", [(2.54, -5.08), (7.62, -2.54)]),
        draw("a", "arc", [(0, 0), (2.54, 0), (0, 2.54)], mode="center"),
        draw("b", "arc", [(12.7, 0), (17.78, 0), (15.24, 1.27)], mode="startEndMid"),
        draw("a", "arc", [(12.7, 5.08), (17.78, 5.08), (15.24, 10.16)], mode="startEndCenter"),
        draw("a", "arc", [(12.7, -5.08), (13.97, -7.62), (17.78, -5.08)], mode="startDirEnd"),
        draw("b", "ellipseArc", [(-20.32, 0), (-15.24, 0), (-17.78, 2.54), (-15.24, 0), (-20.32, 0)]),
        draw("a", "bezier", [(-20.32, 10.16), (-17.78, 7.62), (-15.24, 10.16), (-12.7, 12.7)], "finish"),
        draw("a", "lines", [(-2.54, 12.7), (0, 12.7), (0, 15.24), (2.54, 15.24)], "double"),
        draw("b", "polygon", [(-10.16, 17.78), (-5.08, 17.78), (-7.62, 22.86)], "finish"),
        # An arc's keys: the next mode, the other way round, the last point again; and Esc drops it, then the tool
        tool("a", {"op": "drawTool", "tool": "arc", "mode": "center", "x": 0, "y": 20 * MM, "expect": {"drawing": True}},
             {"op": "drawKey", "key": "cycle", "expect": {"arcMode": "startEndMid"}}, {"op": "drawKey", "key": "posture"},
             {"op": "drawClick", "x": 5.08 * MM, "y": 20 * MM}, {"op": "drawKey", "key": "back"},
             {"op": "drawKey", "key": "cancel", "expect": {"tool": "arc", "drawing": False}},
             {"op": "drawKey", "key": "cancel", "expect": {"tool": ""}}),
        # Someone draws a circle while a polygon is on its way: it goes on
        tool("a", {"op": "drawTool", "tool": "polygon"}, {"op": "drawClick", "x": 20.32 * MM, "y": 12.7 * MM},
             {"op": "drawClick", "x": 25.4 * MM, "y": 12.7 * MM, "expect": {"drawing": True}}),
        draw("b", "circle", [(30.48, 0), (30.48, 5.08)]),
        tool("a", {"op": "drawClick", "x": 25.4 * MM, "y": 17.78 * MM, "expect": {"drawing": True}}, {"op": "drawKey", "key": "finish"},
             {"op": "drawTool", "tool": ""}),
        # A text box asks for its text, or goes without one; a text follows the pointer, turned on the way
        tool("a", {"op": "drawTool", "tool": "textBox"}, {"op": "drawClick", "x": -30.48 * MM, "y": -10.16 * MM},
             {"op": "drawClick", "x": -20.32 * MM, "y": -5.08 * MM, "expect": {"needsText": True}},
             {"op": "drawText", "text": "Up to\n${VALUE}", "expect": {"needsText": False, "tool": "textBox"}},
             {"op": "drawClick", "x": 0, "y": 30.48 * MM}, {"op": "drawClick", "x": 10.16 * MM, "y": 35.56 * MM}, {"op": "drawText"},
             {"op": "drawTool", "tool": ""}),
        tool("b", {"op": "placeText", "x": 0, "y": 0, "text": "Note ~{EN}"}, {"op": "placeTo", "x": 0, "y": -12.6 * MM, "snap": True},
             {"op": "rotate", "clockwise": False}, {"op": "placeEnd"}),
        tool("b", {"op": "placeText", "x": 0, "y": 0, "text": "  "}, ok=False),
        # Edit points: a rectangle's corner, a line's (one added, one taken away), an arc in each mode, and Esc
        tool("a", click(-10.16, 5.08), {"op": "get", "expect": {"/points/dragging": False}}),
        drag("a", (10.16, 7.62), (12.7, 10.16)),
        tool("b", click(-1.27, 12.7)),
        tool("b", {"op": "corner", "what": "add", "x": -1.27 * MM, "y": 12.7 * MM}),
        drag("b", (0, 15.24), (0, 17.78), 1),
        tool("b", {"op": "corner", "what": "remove", "x": 0, "y": 17.78 * MM}),
        tool("b", {"op": "corner", "what": "remove", "x": 50 * MM, "y": 50 * MM}, ok=False),
        tool("a", {"op": "arcEdit", "mode": "endpoints"}, click(15.24, 1.27), {"op": "get", "expect": {"/points/arcEditMode": "endpoints"}}),
        drag("a", (17.78, 0), (17.78, 2.54)),
        tool("a", {"op": "pointMotion", "x": 17.78 * MM, "y": 2.54 * MM}, {"op": "pointDown", "x": 17.78 * MM, "y": 2.54 * MM},
             {"op": "pointDrag", "x": 25.4 * MM, "y": 10.16 * MM}, {"op": "pointCancel", "expect": {"/points/dragging": False}}),
        tool("a", {"op": "arcEdit", "mode": "center"}, {"op": "cancel"}),
        # Moving, turning, and the panel's properties
        tool("b", {"op": "cancel"}, {"op": "moveBegin", "x": -5.08 * MM, "y": 2.54 * MM}, {"op": "moveTo", "x": -5.08 * MM, "y": 0, "snap": True},
             {"op": "moveEnd"}),
        tool("b", click(-7.62, 17.78), {"op": "rotate", "clockwise": True}),
        tool("b", {"op": "mirror", "vertical": False}),
        tool("a", {"op": "anchor", "x": 2.6 * MM, "y": 0.1 * MM}),
        # The clipboard: here, into another symbol, plain text, and a copy that follows the pointer
        tool("a", {"op": "cancel"}, {"op": "dragStart", "x": -60 * MM, "y": -60 * MM, "mods": 0}, {"op": "areaEnd", "x": 60 * MM, "y": 60 * MM},
             {"op": "copy"}, {"op": "paste", "text": "$copied", "x": 0, "y": 0}, {"op": "moveTo", "x": 0, "y": 50.8 * MM, "snap": True},
             {"op": "moveEnd"}),
        tool("b", {"op": "paste", "text": "just words", "x": 0, "y": 0}, {"op": "moveTo", "x": 0, "y": -25.4 * MM, "snap": True}, {"op": "moveEnd"}),
        tool("b", {"op": "duplicate", "x": 0, "y": -25.4 * MM}, {"op": "moveTo", "x": 0, "y": -30.48 * MM, "snap": True}, {"op": "moveEnd"}),
        tool("b", {"op": "duplicate"}, {"op": "moveTo", "x": 0, "y": 0, "snap": True}, {"op": "moveCancel"}),
        tool("a", {"op": "cancel"}, {"op": "cut", "x": 0, "y": -30.48 * MM}),
        {"by": "a", "do": "undo"},
        {"by": "a", "do": "redo"},
        {"by": "a", "do": "show", "symbol": "Smoke Pins"},
        tool("a", {"op": "paste", "text": "$copied", "x": 0, "y": 0}, {"op": "moveTo", "x": 0, "y": -15.24 * MM, "snap": True}, {"op": "moveEnd"}),
        {"by": "a", "do": "copy", "symbol": "Smoke Graphics"},
        {"by": "a", "do": "paste", "text": "$copied"},
        {"by": "a", "do": "paste", "text": "no symbol", "ok": False},
        # Fields move, turn, and change; a derived symbol has nothing else of its own
        {"by": "b", "do": "new", "name": "Smoke Graphics Derived", "parent": "Smoke Graphics"},
        {"by": "a", "do": "show", "symbol": "Smoke Graphics Derived"},
        {"by": "b", "do": "show", "symbol": "Smoke Graphics Derived"},
        tool("a", {"op": "set", "field": "Reference"}, {"op": "moveBegin", "x": 0, "y": 0}, {"op": "moveTo", "x": 2.54 * MM, "y": -20.32 * MM, "snap": True},
             {"op": "moveEnd"}),
        tool("a", {"op": "rotate", "clockwise": True}),
        tool("b", {"op": "properties", "field": "Value"}, {"op": "setProperties", "field": "Value", "values": {"Text": "Derived value"}}),
        tool("b", {"op": "drawTool", "tool": "circle"}, ok=False),
        tool("b", {"op": "placeText", "x": 0, "y": 0, "text": "Mine"}, ok=False),
        tool("b", {"op": "anchor", "x": 0, "y": 0}, ok=False),
        tool("b", {"op": "paste", "text": "words", "x": 0, "y": 0}, ok=False),
        {"by": "a", "do": "undo"},
        {"by": "b", "do": "undo"},
        {"by": "b", "do": "redo"},
    ]


def props(by, symbol, op, expect=None, ok=True, **more):
    """One step about a symbol as a whole; "set"'s changes are the keywords."""
    step = {"op": op, "changes": more} if op == "set" else {"op": op, **more}
    return {"by": by, "do": "properties", "symbol": symbol, "step": step, **({"expect": expect} if expect else {}),
            **({} if ok else {"ok": False})}


def properties():
    """Symbol Properties, units and body styles, derived symbols, and the Symbol Checker, on a symbol of our own."""
    p, renamed, d, d2 = "Smoke Properties", "Smoke/Properties", "Smoke Child", "Smoke Grandchild"
    soic = {"name": "SOIC", "footprint": "Package_SO:SOIC-8_3.9x4.9mm_P1.27mm", "pads": {"1": "[4,5]"}}
    return [
        {"by": "a", "do": "new", "name": p, "reference": "U"},
        {"by": "a", "do": "show", "symbol": p},
        {"by": "b", "do": "show", "symbol": p},
        tool("a", {"op": "configure", "editable": True}, {"op": "newPin", "x": -5.08 * MM, "y": 0},
             {"op": "placeBegin", "x": -5.08 * MM, "y": 0, "values": {"number": "1", "name": "IN"}},
             {"op": "placeTo", "x": -5.08 * MM, "y": 0, "snap": True}, {"op": "placeEnd"}),
        draw("a", "rectangle", [(-2.54, -2.54), (2.54, 2.54)]),
        props("a", p, "get", {"/units": 1, "/bodyStyles": "single", "/interchangeable": True, "/fields/0/name": "Reference", "/parent": None}),
        props("a", p, "set"),
        # Fields: changed, added, put in order, taken away; names that can't be
        props("b", p, "set", {"/fields/5/name": "MPN", "/fields/6/name": "Rating"}, fields={
            "set": [{"field": "Datasheet", "text": "https://example.com/a.pdf"}, {"field": "Reference", "text": "IC", "nameShown": True}],
            "add": [{"name": "MPN", "text": "AB-1"}, {"name": "Rating", "text": "5 V", "visible": True}]}),
        props("a", p, "set", {"/fields/5/name": "Rating", "/fields/6/name": "Part number"}, fields={
            "set": [{"field": "MPN", "name": "Part number"}], "order": ["Rating", "Part number"]}),
        props("a", p, "set", fields={"add": [{"name": "rating", "text": "again"}]}, ok=False),
        props("a", p, "set", fields={"add": [{"name": " ", "text": "nameless"}]}, ok=False),
        props("a", p, "set", fields={"set": [{"field": "Reference", "text": "1"}]}, ok=False),
        props("b", p, "set", {"/fields/5/name": "Part number"}, fields={"remove": ["Rating"]}),
        # Units and body styles, which copy what is drawn, and take it along
        props("a", p, "set", {"/units": 3, "/unitNames": {"2": "Second"}, "/interchangeable": False}, units=3, unitNames={"2": "Second"},
              interchangeable=False),
        props("a", p, "set", unitNames={"2": "a"}, ok=False),
        {"by": "b", "do": "show", "symbol": p, "unit": 3},
        props("a", p, "set", {"/units": 2}, units=2),
        {"by": "a", "do": "undo"},
        {"by": "a", "do": "redo"},
        props("b", p, "set", {"/bodyStyles": "demorgan"}, bodyStyles="demorgan"),
        props("b", p, "set", {"/bodyStyles": "custom", "/bodyStyleNames": ["Wide", "Tall", "Flat"]}, bodyStyles="custom",
              bodyStyleNames=["Wide", "Tall", "Flat"]),
        props("b", p, "set", bodyStyles="custom", bodyStyleNames=["Wide"], ok=False),
        {"by": "a", "do": "show", "symbol": p, "unit": 2, "bodyStyle": 3},
        props("b", p, "set", {"/bodyStyles": "single"}, bodyStyles="single"),
        # The rest
        props("a", p, "set", {"/keywords": "smoke test", "/filters": ["SOIC*", "TSSOP*"], "/power": "local", "/showPinNames": False,
                              "/pinNamesInside": False, "/excludeFromBOM": True, "/duplicatePinsAreJumpers": True, "/jumperGroups": ["1"]},
              keywords="smoke test", filters=["SOIC*", " ", "TSSOP*"], power="local", showPinNames=False, showPinNumbers=False,
              pinNamesInside=False, excludeFromSim=True, excludeFromBOM=True, excludeFromBoard=True, excludeFromPosFiles=True,
              duplicatePinsAreJumpers=True, jumperGroups=["1"]),
        props("a", p, "check"),
        props("a", p, "set", jumperGroups=["1, 77"], ok=False),
        props("b", p, "set", {"/pinNameOffset": 1 * MM, "/power": ""}, power="", pinNamesInside=True, pinNameOffset=1 * MM),
        props("b", p, "set", {"/pinMaps/0/name": "SOIC", "/pinMaps/0/pads": {"1": "[4,5]"}},
              pinMaps=[soic, {"name": "same", "footprint": "", "pads": {"1": "1"}}]),
        props("b", p, "set", pinMaps=[{"name": "x", "footprint": "", "pads": {}}, {"name": "x", "footprint": "", "pads": {}}], ok=False),
        props("b", p, "set", pinMaps=[{**soic, "footprint": "no library"}], ok=False),
        props("a", p, "set", {"/embedded/files/note.txt/size": 5}, embedded={"fonts": True, "add": [{"name": "note.txt", "data": "aGVsbG8="}]}),
        props("a", p, "file", {"/data": "aGVsbG8="}, name="note.txt"),
        # Symbols derived from it, and from that one
        {"by": "a", "do": "new", "name": d, "parent": p},
        {"by": "a", "do": "new", "name": d2, "parent": d},
        {"by": "a", "do": "show", "symbol": d2},
        {"by": "b", "do": "show", "symbol": d2},
        props("b", d, "get", {"/parent/name": p, "/units": 2, "/keywordsFrom/name": p, "/filtersFrom": p, "/pinMapsFrom": p}),
        props("b", d, "set", fields={"set": [{"inherited": "Part number", "text": "AB-2"}]}, keywords="child"),
        props("a", d2, "get", {"/keywordsFrom": {"name": d, "text": "child"}}),
        props("a", p, "set", name=d, ok=False),
        {"by": "b", "do": "properties", "symbol": p, "step": {"op": "set", "changes": {"name": renamed}}},
        props("a", d, "get", {"/parent/name": renamed}),
        props("a", d2, "set", {"/parent/name": renamed}, parent=renamed),
        props("a", d, "set", parent=d, ok=False),
        props("a", renamed, "inherited", ok=False),
        props("a", d2, "inherited"),
        props("a", d2, "update", fields=["Datasheet", "Part number", "Footprint"], text=True, emptyText=True, visibility=True, effects=True,
              positions=True, removeExtra=True),
        props("b", d2, "flatten", {"/parent": None, "/units": 2, "/embedded/files/note.txt/size": 5, "/keywords": "smoke test"}),
        props("b", d2, "flatten", ok=False),
        {"by": "b", "do": "undo"},
        {"by": "b", "do": "redo"},
        props("a", d2, "check"),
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
