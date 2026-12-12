# Bottom-side check

Does SharedCopper's placement mapping (`docs/design/idx-reference.md` §4.4: a
bottom part's matrix is R(θ)·diag(1, −1) with KiCad's displayed θ, no 180°
offset) put parts where KiCad itself does?

| File | What | Made by |
| --- | --- | --- |
| `SC_CHIRAL_L.step` | An L, 4 × 3 × 1 mm, with a 2 mm tab at the tip of its foot. Chiral, so a wrong mirror or rotation shows. | `SwHarness chiral SC_CHIRAL_L.step` (hidden SolidWorks) |
| `bottom-side.kicad_pcb` | U1–U3 on the bottom at 0°, 30°, 90°; U4–U6 on top at the same angles, as a control. | KiCad's Python: `<KiCad>\bin\python.exe make_board.py bottom-side.kicad_pcb` |
| `bottom-side.kicad.step` | KiCad's own STEP export of the board. | `kicad-cli pcb export step --subst-models -o bottom-side.kicad.step bottom-side.kicad_pcb` |

Check KiCad's STEP against the mapping (stdlib Python, no CAD needed):

```
python -I step_placements.py bottom-side.kicad.step --check bottom-side.kicad_pcb
```

KiCad 10.0.8, 2026-12-10: all six parts pass. The angle is the one in the
board file and pcbnew's API (`GetOrientationDegrees`); bottom parts were
flipped first and then given their angle.

Still to do: import SharedCopper's baseline IDX of this board into SolidWorks
and compare the same tab positions, with renders.
