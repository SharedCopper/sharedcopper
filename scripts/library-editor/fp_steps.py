#!/usr/bin/env python3
"""The footprint libraries of scripts/library-editor/smoke.sh and an edit script for each
(core-harness/src/fp_edit_script.h).

  fp_steps.py <kicad source> <official footprint libraries (scripts/fplib/fetch.sh)> <out>
Writes <out>/libs/<library>.pretty and <out>/scripts/<library>.pretty.json."""
import json
import os
import re
import shutil
import sys

kicad, official, out = sys.argv[1:4]

# File versions from 2021 on (items without KIIDs, "tstamp"s), custom pads, zones, groups, tables, embedded files
FOLDERS = [
    "demos/cm5_minima/CM5IO.pretty",
    "demos/complex_hierarchy/complex_hierarchy.pretty",
    "demos/kit-dev-coldfire-xilinx_5213/kit-dev-coldfire.pretty",
    "demos/pic_programmer/libs/pic_programmer_fp.pretty",
    "demos/royalblue54L_feather/lib/footprints/RoyalBlue54L-Module.pretty",
    "demos/stickhub/footprints.pretty",
    "demos/tiny_tapeout/tinytapeout-kicad-libs/footprints/TinyTapeout.pretty",
    "demos/tiny_tapeout/tinytapeout-kicad-libs/footprints/ttlib.pretty",
    "qa/data/cli/fp_lib_test/Audio_Module.v9.pretty",
    "qa/data/downgrade/golden/current/metadata.pretty",
    "qa/data/libraries/Lifecycle_SMD.pretty",
    "qa/data/pcbnew/exchange_pad_changes.pretty",
    "qa/data/pcbnew/plugins/cadstar/lib/footprint-with-thermal-pad.pretty",
    "qa/data/pcbnew/plugins/eagle/lbr/SparkFun-GPS.pretty",
    "qa/data/pcbnew/plugins/easyedapro/LS2K0300Co-easyedapro.pretty",
]
OFFICIAL = ["Resistor_SMD", "Package_TO_SOT_THT"]


# 100 x 60 pixels, a checkerboard
PNG = (
    "iVBORw0KGgoAAAANSUhEUgAAAGQAAAA8CAIAAAAfXYiZAAAAgUlEQVR42u3YMQ0AMAgEQORUUxVXSXXUAelGCEdYf7ntP256a5/kp2UDFixYsG"
    "DBggULFqxyLBz/WViwYMGCBQsWLFiw6rFw6IawYMGCBQsWLFiwbPC6ISxYsGDBggULFixYNnjdEBYsWLBgwYIFCxYsHLohLFiwYMGCBQsWrEbZ"
    "B0hHs9OiXkD2AAAAAElFTkSuQmCC"
)
SILK, COPPER = 5, 0     # (their ids)


def graphics():
    """The drawing tools in a footprint, its anchor, and a pad edited as shapes, where nothing else is."""
    y0 = -90_000_000

    def at(kind, x, y):
        return [kind, x * 1_000_000, y0 + y * 1_000_000]

    def draw(by, tool, *events, layer=SILK, **more):
        return {"by": by, "do": "draw", "tool": tool, "layer": layer, "events": list(events), **more}

    def two(by, tool, row, **more):
        return draw(by, tool, at("click", 0, row), at("click", 4, row + 3), changes=1, **more)

    undone = [{"by": "a", "do": "undo"}, {"by": "a", "do": "redo"}]
    return [
        # Two lines in one go, and no constraint between them
        draw("a", "line", at("click", 0, 0), at("click", 5, 0), at("click", 5, 4), ["action", "cancel"], changes=2),
        *undone,
        two("b", "rectangle", 10),
        two("a", "circle", 20),
        two("b", "ellipse", 30),
        draw("a", "arc", at("click", 0, 40), at("click", 4, 40), at("click", 0, 44), changes=1),
        draw("b", "bezier", at("click", 0, 50), at("click", 2, 52), at("click", 6, 50), at("click", 5, 48), changes=1),
        draw("a", "polygon", at("click", 10, 0), at("click", 14, 0), at("click", 14, 4), ["action", "closeOutline"], changes=1, ends=True),
        draw("b", "text", at("click", 20, 0), ["dialog", {"text": "Smoke ${REFERENCE}"}], at("click", 20, 1), changes=1),
        draw("a", "textBox", at("click", 20, 10), at("click", 30, 14), ["dialog", {"text": "a box"}], changes=1),
        draw("b", "table", at("click", 20, 20), at("click", 40, 30), ["dialog", {}], changes=1),
        draw("a", "alignedDimension", at("click", 20, 40), at("click", 30, 40), at("click", 30, 44), changes=1),
        draw("b", "leader", at("click", 40, 0), at("click", 44, 4), ["dialog", {}], ),
        draw("a", "image", at("click", 50, 0), ["image", PNG], at("click", 50, 1), changes=1),
        draw("b", "point", at("click", 60, 0), changes=1),
        {"by": "b", "do": "undo"},
        *undone,
        {"by": "a", "do": "ruleArea", "outline": [[90_000_000, y0], [94_000_000, y0], [94_000_000, y0 + 4_000_000]],
         "settings": {"ruleArea": True, "name": "SMOKE area", "layers": [0, 2], "keepout": {"tracks": True, "vias": True}}, "changes": 1},
        *undone,
        # (on a layer that isn't copper too)
        {"by": "b", "do": "ruleArea", "ref": "SMOKE area", "settings": {"layers": [0, 4, SILK], "keepout": {"pads": True}}, "changes": 1},
        {"by": "a", "do": "move", "items": [["ZONE", "SMOKE area"]], "dx": 500_000, "dy": 0, "changes": 1},
        # Everything in it moves the other way
        draw("a", "anchor", at("click", 1, 1), ends=True),
        {"by": "a", "do": "undo"},
        # A plain pad gets a shape: a rectangle on it, then its shape as graphics again, and back
        {"by": "a", "do": "place", "tool": "padSmd", "at": [70_000_000, y0], "changes": 1},
        {"by": "a", "do": "set", "items": "placed", "values": {"Pad Number": "S98"}, "changes": 1},
        {"by": "b", "do": "padShapes", "ref": "S98", "editing": True},
        {"by": "b", "do": "padShapes", "editing": False},
        {"by": "a", "do": "padShapes", "ref": "S98", "editing": True},
        draw("a", "rectangle", at("click", 70, 0), at("click", 74, 3), layer="pad", changes=1),
        draw("b", "circle", at("click", 80, 0), at("click", 81, 0), layer=COPPER, changes=1),
        {"by": "a", "do": "padShapes", "atLeast": 2, "editing": False},
        {"by": "a", "do": "padShapes", "ok": False},
        # (More than two if the pad had a shape already.) An undo of that gives it its shape back: it comes apart again
        {"by": "a", "do": "padShapes", "ref": "S98", "atLeast": 2, "editing": True},
        {"by": "a", "do": "undo", "editing": False},
        {"by": "a", "do": "padShapes", "ref": "S98", "atLeast": 2, "editing": True},
        {"by": "a", "do": "padShapes", "atLeast": 2, "editing": False},
        {"by": "a", "do": "padShapes", "ref": "S98", "editing": True},
        {"by": "b", "do": "move", "items": [["PAD", "S98"]], "dx": 100_000, "dy": 0, "changes": 1, "editing": False},
        {"by": "a", "do": "undo"},
        draw("a", "circle", at("click", 90, 0), at("click", 91, 0), changes=1, editing=False),
    ]


def properties():
    """Footprint Properties, Cleanup Graphics and the Footprint Checker."""
    def of(by, values, has=None, **more):
        return {"by": by, "do": "properties", "op": "set", "with": {"changes": values}, **({"has": has} if has else {}), **more}

    def same(by, values, **more):
        return of(by, values, values, **more)

    def cleanup(by, dry, finds, **options):
        return {"by": by, "do": "properties", "op": "cleanup", "with": {"dryRun": dry, **options}, "finds": finds}

    def model(file, **more):
        return {"file": file, "show": True, "opacity": 1.0, "offset": [0.0, 0.0, 0.0], "scale": [1.0, 1.0, 1.0],
                "rotation": [0.0, 0.0, 0.0], **more}

    def field(name, text):
        return {"name": name, "text": text, "layer": SILK, "width": 1_000_000, "height": 1_000_000, "thickness": 150_000,
                "x": 2_000_000, "y": 0}

    undone = [{"by": "a", "do": "undo"}, {"by": "a", "do": "redo"}]
    again = [{"by": "b", "do": "undo"}, {"by": "b", "do": "redo"}]
    y0 = 90_000_000
    box = [[0, y0], [4_000_000, y0], [4_000_000, y0 + 3_000_000], [0, y0 + 3_000_000]]
    edges = [{"by": "a", "do": "draw", "tool": "line", "layer": SILK, "changes": 1,
              "events": [["click", *box[i]], ["click", *box[(i + 1) % 4]], ["action", "cancel"]]} for i in range(4)]
    user = list(range(39, 39 + 2 * 45, 2))      # User.1 to User.45
    return [
        same("a", {"description": 'smoke, "quoted"', "keywords": "one two", "height": 1_200_000}, changes=1),
        *undone,
        same("b", {"type": "tht", "boardOnly": True, "excludeFromPosFiles": True, "excludeFromBOM": True, "excludeFromSim": True, "dnp": True}, changes=1),
        same("a", {"type": "", "boardOnly": False}, changes=1),
        same("b", {"clearance": 200_000, "solderMaskMargin": -50_000, "solderPasteMargin": 10_000, "solderPasteRatio": -5.0,
                   "zoneConnection": "thermal", "allowMissingCourtyard": True, "allowSolderMaskBridges": True}, changes=1),
        *again,
        same("a", {"clearance": None, "solderMaskMargin": None, "solderPasteMargin": None, "solderPasteRatio": None, "zoneConnection": "none"}, changes=1),
        of("a", {"clearance": -1}, ok=False),
        # Fields: one changed and one added, two that trade names, and what can't be
        of("b", {"fields": [{"of": "Reference", "visible": False, "height": 1_500_000}, field("Smoke 1", "one")]},
           {"fields": {"Reference": {"visible": False, "height": 1_500_000}, "Smoke 1": {"text": "one", "x": 2_000_000}}}, changes=2),
        *again,
        of("a", {"fields": [field("Smoke 2", "two")]}, changes=1),
        of("a", {"fields": [{"of": "Smoke 1", "name": "Smoke 2"}, {"of": "Smoke 2", "name": "Smoke 1"}]},
           {"fields": {"Smoke 2": {"text": "one"}, "Smoke 1": {"text": "two"}}}, changes=2),
        *undone,
        of("b", {"fields": [{"of": "Smoke 1", "name": "Smoke 2"}]}, ok=False),
        of("b", {"fields": [{"of": "Smoke 1", "name": " "}]}, ok=False),
        of("b", {"fields": [{"of": "Smoke 1", "height": 0}]}, ok=False),
        of("b", {"fields": [{"of": "Smoke 1", "thickness": 900_000}]}, ok=False),
        of("b", {"removedFields": ["Value"]}, ok=False),
        of("b", {"removedFields": ["Smoke 1"]}, {"fields": {"Smoke 1": None}}, changes=1),
        *again,
        # Embedded files: one goes with the field that named it
        of("a", {"embedded": {"fonts": True, "add": [{"name": "smoke.png", "data": PNG}, {"name": "smoke.step", "data": PNG}]}}, changes=1),
        of("a", {"fields": [{"of": "Smoke 2", "text": "kicad-embed://smoke.png"}]}, changes=1),
        {"by": "a", "do": "properties", "op": "file", "with": {"name": "smoke.png"}},
        of("b", {"fields": [{"of": "Smoke 2", "text": ""}]}, changes=2),
        {"by": "a", "do": "properties", "op": "file", "with": {"name": "smoke.png"}, "ok": False},
        same("b", {"models": [model("kicad-embed://smoke.step", opacity=0.5, offset=[1.5, -2.25, 0.1], scale=[1.0, 1.0, 2.0], rotation=[0.0, 90.0, -45.0]),
                              model("${KICAD10_3DMODEL_DIR}/Smoke.3dshapes/a.step", show=False)]}, changes=1),
        *again,
        of("a", {"models": [{"file": " "}]}, ok=False),
        same("a", {"models": []}, changes=1),
        same("a", {"body": {"height": 1_100_000, "standoff": 100_000, "layer": "fab", "color": "", "material": "metal", "show": True,
                            "offset": [0.0, 0.0, 0.5], "scale": [1.0, 1.0, 1.0], "rotation": [0.0, 0.0, 90.0]}}, changes=1),
        of("b", {"body": {"standoff": 2_000_000}}, ok=False),
        of("b", {"body": {"color": "#FF0000FF", "layer": "pads"}}, changes=1),
        same("b", {"body": None}, changes=1),
        # Layers and pad groups
        same("a", {"privateLayers": user[:1]}, changes=1),
        of("b", {"stackup": {"copper": 3, "user": []}}, ok=False),
        same("b", {"stackup": {"copper": 32, "user": user}}, changes=1),
        of("a", {"stackup": None, "privateLayers": []}, {"stackup": None}, changes=1),
        of("a", {"jumperGroups": ["S99, no-such-pad"]}, ok=False),
        same("a", {"duplicatePadsAreJumpers": True, "netTieGroups": ["S98, S99"]}, changes=1),
        *undone,
        # Four lines are a rectangle
        *edges,
        cleanup("a", True, ["lines_to_rect"], rectangles=True, redundant=True),
        cleanup("a", False, ["lines_to_rect"], rectangles=True, redundant=True),
        *undone,
        cleanup("b", True, [], rectangles=True, redundant=True),
        cleanup("b", False, [], pads=True),
        same("b", {"allowMissingCourtyard": False}, changes=1),
        {"by": "a", "do": "properties", "op": "check"},
        same("b", {"description": "", "netTieGroups": []}, changes=1),
    ]


def steps(names, texts):
    """Whole footprints, and items changed as an op of a page's would."""
    # The one the edits are about: with a pad that has a number of its own
    first = next((n for n in names if re.search(r'\(pad\s+"?\w', texts[n])), names[0])
    pad = (re.search(r'\(pad\s+"?(\w+)', texts[first]) or [None, ""])[1]
    base = "Smoke Base"
    todo = [
        {"by": "a", "do": "new", "name": "Smoke Part"},
        {"by": "b", "do": "new", "name": "Smoke Part", "ok": False},
        {"by": "b", "do": "new", "name": "smoke PART", "ok": False},
        {"by": "a", "do": "new", "name": "   ", "ok": False},
        {"by": "a", "do": "new", "name": "Smoke/Part", "ok": False},
        {"by": "b", "do": "duplicate", "footprint": first},
        {"by": "a", "do": "rename", "footprint": first, "name": "Smoke-Renamed"},
        {"by": "b", "do": "rename", "footprint": "Smoke-Renamed", "name": "Smoke Part", "ok": False},
        {"by": "b", "do": "undo"},
        {"by": "b", "do": "redo"},
        {"by": "a", "do": "undo"},
        {"by": "a", "do": "copy", "footprint": first},
        {"by": "a", "do": "paste", "text": "$copied"},
        {"by": "b", "do": "paste", "text": "no footprint", "ok": False},
        {"by": "a", "do": "rename", "footprint": first, "name": base},
        {"by": "a", "do": "show", "footprint": base},
        {"by": "b", "do": "show", "footprint": base},
        {"by": "b", "do": "replace", "footprint": "Smoke Part", "class": "PCB_FIELD", "ref": "Reference",
         "from": '"REF**"', "to": '"Q**"'},
        {"by": "b", "do": "replace", "footprint": "Smoke Part", "class": "FOOTPRINT", "from": '(layer "F.Cu"',
         "to": '(descr "smoke")(layer "F.Cu"'},
        # A new name of its own case is no other footprint's
        {"by": "b", "do": "rename", "footprint": "Smoke Part", "name": "SMOKE part"},
    ]
    if pad:
        todo += [
            {"by": "a", "do": "replace", "footprint": base, "class": "PAD", "ref": pad, "from": f'(pad "{pad}"', "to": '(pad "S99"'},
            {"by": "b", "do": "group", "footprint": base, "name": "pads"},
            {"by": "a", "do": "remove", "footprint": base, "class": "PAD", "ref": "S99"},
            {"by": "b", "do": "remove", "footprint": base, "class": "PCB_GROUP"},
            {"by": "a", "do": "undo"},
            {"by": "b", "do": "undo"},
        ]
        # As the board page's tools edit it (both show it): one item, its texts, everything
        mine = [["PAD", "S99"]]
        todo += [
            {"by": "a", "do": "move", "items": mine, "dx": 1270000, "dy": -635000, "changes": 1},
            {"by": "b", "do": "move", "items": mine, "dx": 100000, "dy": 0, "turn": 90, "changes": 1},
            {"by": "b", "do": "move", "items": mine, "dx": 100000, "dy": 0, "cancel": True, "changes": 0},
            {"by": "a", "do": "undo"},
            {"by": "a", "do": "redo"},
            # In the panel: a pad moves alone (on a board its footprint does)
            {"by": "b", "do": "set", "items": mine, "values": {"Position X": 3000000, "Position Y": -1000000}, "changes": 1},
            {"by": "b", "do": "undo"},
            {"by": "a", "do": "move", "items": [["PCB_FIELD", "Reference"]], "dx": 0, "dy": 500000, "changes": 1},
            {"by": "b", "do": "turn", "items": [["PAD", ""], ["PCB_SHAPE", ""], ["PCB_TEXT", ""]], "angle": 90},
            {"by": "a", "do": "flip", "items": [["PAD", ""], ["PCB_SHAPE", ""]]},
            {"by": "b", "do": "undo"},
            {"by": "b", "do": "erase", "items": [["PAD", "S99"], ["PCB_FIELD", "Value"]]},
            {"by": "a", "do": "erase", "items": [["PCB_SHAPE", ""], ["PCB_TEXT", ""]]},
            {"by": "b", "do": "undo"},
            {"by": "b", "do": "redo"},
            {"by": "a", "do": "undo"},
        ]
        # Pads: a new one of each kind, turned and flipped on the way; the pad table; new numbers along a line
        far = 60_000_000
        table = [
            {"op": "open"},
            {"op": "set", "cells": [
                {"of": "S99", "column": 3, "value": "1.5+0.25"},
                {"of": "S99", "column": 5, "value": "60mil"},
                {"of": "S99", "column": 1, "value": "SMD"},
                {"of": "S99", "column": 7, "value": "0.5"},
                {"of": "S99", "column": 1, "value": "Through-hole"},
                {"of": "S99", "column": 2, "value": "Oval"},
                {"of": "S99", "column": 9, "value": "2"},
            ]},
            {"op": "set", "cells": [{"of": "S99", "column": 6, "value": "wide"}]},
            {"op": "add"},
            {"op": "set", "cells": [{"of": "last", "column": 0, "value": "T1"}]},
            {"op": "view", "column": 3, "ascending": False},
        ]
        everything = [[c, ""] for c in ("PAD", "PCB_SHAPE", "PCB_TEXT", "PCB_FIELD", "ZONE")]
        rows = "Number,Type,Pos X,Pos Y,Size X,Size Y\nI1,SMD,1,2,3,4\nI2,Through-hole,5,6,7,8"
        todo += [
            {"by": "b", "do": "undo"},
            {"by": "a", "do": "place", "tool": "padTht", "at": [far, far], "changes": 1},
            {"by": "b", "do": "place", "tool": "padSmd", "at": [far + 2_540_000, far], "actions": ["rotateCcw", "flip"], "changes": 1},
            {"by": "b", "do": "place", "tool": "padSmd", "at": [far + 2_540_000, 2 * far], "changes": 1},
            {"by": "b", "do": "handle", "items": "placed", "dx": -635_000, "dy": -1_270_000, "changes": 1},
            {"by": "b", "do": "undo"},
            {"by": "b", "do": "undo"},
            {"by": "a", "do": "place", "tool": "padNpth", "at": [far + 5_080_000, far], "changes": 1},
            {"by": "a", "do": "place", "tool": "padPaste", "at": [far + 7_620_000, far], "changes": 1},
            {"by": "b", "do": "place", "tool": "pad", "at": [far + 10_160_000, far], "changes": 1},
            {"by": "a", "do": "pasteItems", "items": mine, "at": [0, far], "to": [2_540_000, far], "changes": 1},
            {"by": "b", "do": "pasteItems", "items": mine, "mode": "increment", "at": [0, far], "to": [5_080_000, far], "changes": 2},
            {"by": "a", "do": "pasteItems", "items": mine, "mode": "duplicate", "at": [0, far], "to": [0, far], "cancel": True, "changes": 0},
            {"by": "b", "do": "undo"},
            {"by": "a", "do": "undo"},
            {"by": "b", "do": "pasteItems", "items": everything, "at": [0, far], "to": [0, 2 * far]},
            {"by": "b", "do": "undo"},
            {"by": "b", "do": "renumber", "from": [far + 12_000_000, far], "to": [far - 2_000_000, far], "prefix": "N", "start": 5, "step": 2},
            {"by": "a", "do": "undo"},
            {"by": "b", "do": "undo"},
            {"by": "a", "do": "padTable", "steps": [*table, {"op": "apply"}], "changes": 2},
            {"by": "b", "do": "undo"},
            {"by": "a", "do": "undo"},
            {"by": "a", "do": "redo"},
            {"by": "b", "do": "padTable", "steps": [
                {"op": "open"}, {"op": "export"}, {"op": "import", "text": "$csv", "replace": True}, {"op": "apply"}]},
            {"by": "b", "do": "padTable", "steps": [{"op": "open"}, {"op": "import", "text": rows}, {"op": "apply"}], "changes": 2},
            {"by": "b", "do": "padTable", "steps": [{"op": "open"}, {"op": "remove", "of": ["I1", "I2"]}, {"op": "apply"}], "changes": 2},
        ]
        todo += graphics() + properties()
    todo += [
        {"by": "a", "do": "delete", "footprint": base},
        {"by": "b", "do": "duplicate", "footprint": "SMOKE part"},
        {"by": "a", "do": "undo"},
        {"by": "a", "do": "redo"},
        {"by": "a", "do": "undo"},
        # The files changed somewhere else: nothing, a text, a footprint's file taken away, and one with another name
        {"by": "s", "do": "reload", "ops": 0},
        {"by": "s", "do": "reload", "files": {"SMOKE part.kicad_mod": [['"Q**"', '"IC**"']]}, "ops": 1},
        {"by": "s", "do": "reload", "files": {"SMOKE part_copy.kicad_mod": None}, "ops": 1},
        {"by": "s", "do": "reload", "rename": {"SMOKE part.kicad_mod": "Smoke Elsewhere.kicad_mod"}},
        {"by": "a", "do": "undo"},
        {"by": "a", "do": "show", "footprint": ""},
    ]
    # Down to the last one, which stays
    if len(names) < 3:
        left = [f"{first}_copy", "Smoke Elsewhere", *[n for n in names if n != first]]
        todo += [{"by": "b", "do": "delete", "footprint": n} for n in left]
    return first, todo


os.makedirs(os.path.join(out, "libs"))
os.makedirs(os.path.join(out, "scripts"))
libraries = {}
for f in FOLDERS:
    name = os.path.basename(f)
    if name in libraries:
        sys.exit(f"two libraries named {name}")
    os.mkdir(os.path.join(out, "libs", name))
    libraries[name] = {}
    for file in sorted(os.listdir(os.path.join(kicad, f))):
        if file.endswith(".kicad_mod"):
            shutil.copyfile(os.path.join(kicad, f, file), os.path.join(out, "libs", name, file))
            with open(os.path.join(kicad, f, file), encoding="utf-8") as fd:
                libraries[name][file[: -len(".kicad_mod")]] = fd.read()
for f in OFFICIAL:
    name = f + ".pretty"
    os.mkdir(os.path.join(out, "libs", name))
    with open(os.path.join(official, "libs", f + ".json"), encoding="utf-8") as fd:
        libraries[name] = json.load(fd)["footprints"]
    for footprint, text in libraries[name].items():
        with open(os.path.join(out, "libs", name, footprint + ".kicad_mod"), "w", encoding="utf-8", newline="\n") as fd:
            fd.write(text)
for name, texts in libraries.items():
    first, todo = steps(list(texts), texts)
    with open(os.path.join(out, "scripts", name + ".json"), "w", encoding="utf-8") as fd:
        json.dump({"steps": todo}, fd, indent=1)
    print(f"{name}: {len(texts)} footprints, editing {first}", file=sys.stderr)
