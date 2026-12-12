"""The bottom-side board as SharedCopper's neutral MCAD model (server/src/mcad/model.ts), from KiCad's own Python.

  "<KiCad>/bin/python.exe" mcad_model.py bottom-side.kicad_pcb > bottom-side.mcad.json

What the core's McadExport gives for this board (core-harness/src/mcad.h), enough of it for the check: the board
outline and thickness, a plain stackup, and each footprint's KIID, reference, position, angle as KiCad shows it,
side, courtyard on its side and 3D model. KiCad frame: nanometres, Y down. No holes, copper or keepouts (the
check is about placements). baseline.ts writes it as the server's IDX baseline.
"""
import json
import sys

import pcbnew


def paths(polyset):
    """A SHAPE_POLY_SET as model.ts Regions (corners only: this board has no arcs)."""
    out = []
    for i in range(polyset.OutlineCount()):
        outline = polyset.Outline(i)
        outer = [[outline.CPoint(k).x, outline.CPoint(k).y] for k in range(outline.PointCount())]
        holes = []
        for h in range(polyset.HoleCount(i)):
            hole = polyset.Hole(i, h)
            holes.append([[hole.CPoint(k).x, hole.CPoint(k).y] for k in range(hole.PointCount())])
        out.append({"outer": outer, "holes": holes})
    return out


def main(path):
    board = pcbnew.LoadBoard(path)
    outline = pcbnew.SHAPE_POLY_SET()
    board.GetBoardPolygonOutlines(outline, False)
    thickness = board.GetDesignSettings().GetBoardThickness()
    cu = 35000
    components = []
    for fp in board.GetFootprints():
        bottom = fp.IsFlipped()
        fp.BuildCourtyardCaches()
        court = fp.GetCourtyard(pcbnew.B_CrtYd if bottom else pcbnew.F_CrtYd)
        if court.OutlineCount() == 0:
            court = fp.GetBoundingHull()
        models = []
        for m in fp.Models():
            models.append({
                "file": m.m_Filename,
                "offset": [m.m_Offset.x, m.m_Offset.y, m.m_Offset.z],
                "rot": [m.m_Rotation.x, m.m_Rotation.y, m.m_Rotation.z],
                "scale": [m.m_Scale.x, m.m_Scale.y, m.m_Scale.z],
                "show": bool(m.m_Show),
            })
        components.append({
            "kiid": fp.m_Uuid.AsString(),
            "ref": fp.GetReference(),
            "value": fp.GetValue(),
            "fpid": fp.GetFPIDAsString(),
            "x": fp.GetPosition().x,
            "y": fp.GetPosition().y,
            "rot": round(fp.GetOrientationDegrees(), 6),
            "side": "bottom" if bottom else "top",
            "locked": bool(fp.IsLocked()),
            "dnp": False,
            "outline": paths(court),
            "models": models,
            "fp": "",
        })
    model = {
        "board": {"thickness": thickness, "outline": paths(outline), "valid": True, "edgeItems": []},
        "stackup": [
            {"name": "F.Cu", "type": "copper", "layer": "F.Cu", "thickness": cu},
            {"name": "dielectric 1", "type": "dielectric", "thickness": thickness - 2 * cu, "material": "FR4"},
            {"name": "B.Cu", "type": "copper", "layer": "B.Cu", "thickness": cu},
        ],
        "components": components,
        "holes": [],
        "copper": [],
        "keepouts": [],
    }
    json.dump(model, sys.stdout, indent=1)


if __name__ == "__main__":
    main(sys.argv[1])
