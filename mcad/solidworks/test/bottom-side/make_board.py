"""Build the bottom-side check board with KiCad's own Python (pcbnew).

  "<KiCad>/bin/python.exe" make_board.py <out.kicad_pcb>

A 40 x 30 mm board with an L-shaped, chiral part (SC_CHIRAL_L.step, made by
`SwHarness chiral`) on the bottom at 0, 30 and 90 degrees (U1-U3, y = 10) and,
as a control, on the top at the same angles (U4-U6, y = 22). Each bottom part is
flipped first and then given its angle, so the file and KiCad's properties
dialog show exactly that angle.
"""
import sys

import pcbnew

MM = pcbnew.FromMM
# Model outline (mm, Y up, as in Fixtures.LOutline). Footprint Y points down.
L_OUTLINE = [(-2, -1.5), (2, -1.5), (2, -0.5), (-1, -0.5), (-1, 1.5), (-2, 1.5)]
ANGLES = [0, 30, 90]


def footprint(board, ref):
    fp = pcbnew.FOOTPRINT(board)
    fp.SetFPID(pcbnew.LIB_ID("SharedCopperTest", "SC_CHIRAL_L"))
    fp.SetReference(ref)
    fp.SetValue("SC_CHIRAL_L")
    for layer in (pcbnew.F_CrtYd, pcbnew.F_Fab):
        shape = pcbnew.PCB_SHAPE(fp, pcbnew.SHAPE_T_POLY)
        shape.SetLayer(layer)
        shape.SetWidth(MM(0.05))
        shape.SetPolyPoints([pcbnew.VECTOR2I(MM(x), MM(-y)) for x, y in L_OUTLINE])
        fp.Add(shape)
    # Pad 1 under the tab, pad 2 at the top of the L's stem.
    for number, (x, y) in (("1", (1.5, -1.0)), ("2", (-1.5, 1.0))):
        pad = pcbnew.PAD(fp)
        pad.SetNumber(number)
        pad.SetAttribute(pcbnew.PAD_ATTRIB_SMD)
        pad.SetShape(pcbnew.PAD_SHAPE_RECT)
        pad.SetSize(pcbnew.VECTOR2I(MM(0.8), MM(0.8)))
        pad.SetLayerSet(pad.SMDMask())
        pad.SetPosition(pcbnew.VECTOR2I(MM(x), MM(-y)))
        pad.SetFPRelativePosition(pcbnew.VECTOR2I(MM(x), MM(-y)))
        fp.Add(pad)
    model = pcbnew.FP_3DMODEL()
    model.m_Filename = "${KIPRJMOD}/SC_CHIRAL_L.step"
    fp.Models().push_back(model)
    return fp


def flip(fp):
    centre = fp.GetPosition()
    try:  # KiCad 9+
        fp.Flip(centre, pcbnew.FLIP_DIRECTION_TOP_BOTTOM)
    except (AttributeError, TypeError):
        fp.Flip(centre, False)


def main(out):
    board = pcbnew.BOARD()
    edge = pcbnew.PCB_SHAPE(board, pcbnew.SHAPE_T_RECT)
    edge.SetLayer(pcbnew.Edge_Cuts)
    edge.SetWidth(MM(0.1))
    edge.SetStart(pcbnew.VECTOR2I(0, 0))
    edge.SetEnd(pcbnew.VECTOR2I(MM(40), MM(30)))
    board.Add(edge)

    n = 1
    for bottom, y in ((True, 10), (False, 22)):
        for i, angle in enumerate(ANGLES):
            fp = footprint(board, f"U{n}")
            n += 1
            fp.SetPosition(pcbnew.VECTOR2I(MM(10 + 10 * i), MM(y)))
            board.Add(fp)
            if bottom:
                flip(fp)
            fp.SetOrientationDegrees(angle)
    board.Save(out)
    for fp in board.GetFootprints():
        print(fp.GetReference(), "bottom" if fp.IsFlipped() else "top",
              round(fp.GetOrientationDegrees(), 3), pcbnew.ToMM(fp.GetPosition().x), pcbnew.ToMM(fp.GetPosition().y))


if __name__ == "__main__":
    main(sys.argv[1])
