# Bottom-side check

Does SharedCopper's placement mapping (`docs/design/idx-reference.md` §4.4: a
bottom part's matrix is R(θ)·diag(1, −1) with KiCad's displayed θ, no 180°
offset) put parts where KiCad itself does, once the add-in has built them in
SolidWorks? A required step of the add-in's tests (`plans/mcad-sync.md`).

| File | What | Made by |
| --- | --- | --- |
| `SC_CHIRAL_L.step` | An L, 4 × 3 × 1 mm, with a 2 mm tab at the tip of its foot. Chiral, so a wrong mirror or rotation shows. | `SwHarness chiral SC_CHIRAL_L.step` (hidden SolidWorks) |
| `bottom-side.kicad_pcb` | U1–U3 on the bottom at 0°, 30°, 90°; U4–U6 on top at the same angles, as a control. | KiCad's Python: `<KiCad>\bin\python.exe make_board.py bottom-side.kicad_pcb` |
| `bottom-side.kicad.step` | KiCad's own STEP export of the board. | `kicad-cli pcb export step --subst-models -o bottom-side.kicad.step bottom-side.kicad_pcb` |
| `bottom-side.mcad.json` | The board as the core's neutral MCAD model (`server/src/mcad/model.ts`): outline, thickness, footprints with KiCad's angle, side, courtyard and 3D model. | `<KiCad>\bin\python.exe mcad_model.py bottom-side.kicad_pcb > bottom-side.mcad.json` |
| `bottom-side.idx` | SharedCopper's IDX 4.5 baseline of it, by the server's own writer. | `node baseline.ts bottom-side.mcad.json bottom-side.idx` |
| `renders/` | The add-in's assembly in SolidWorks: top, bottom (from below, so mirrored left to right) and from below at an angle. | `SwHarness bottom` |

Run it (hidden SolidWorks; from `mcad/solidworks`):

```
bin\harness\Debug\SwHarness.exe bottom test\bottom-side\bottom-side.idx <work dir>
python -I test\bottom-side\step_placements.py test\bottom-side\bottom-side.kicad.step --check test\bottom-side\bottom-side.kicad_pcb --sw <work dir>\sw-placements.json --sw-step <work dir>\bottom-side.sw.step
```

`SwHarness bottom` makes `SC_CHIRAL_L.SLDPRT` in the work dir (the add-in places
a SolidWorks part named like the IDX 3D model when it finds one), imports the
baseline, and writes where SolidWorks put each part's tab centre, the assembly as
STEP, and the pictures. `step_placements.py` compares four things per part: the
tab in KiCad's STEP, where the mapping puts it, where the add-in placed it in
SolidWorks, and the same part in SolidWorks' own STEP export (matched by
position: SolidWorks names no instances), plus which way each local Z points.

2026-12-10, KiCad 10.0.8, SolidWorks 2026 SP4.1: all six pass.

| Ref | Side | θ | Tab, KiCad STEP (x, y) | Tab, SharedCopper mapping | Tab, SolidWorks (add-in) | In SolidWorks' STEP | Local Z | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| U1 | bottom | 0° | (11.5, -9) | (11.5, -9) | (11.5, -9) | (11.5, -9) | down / down / down | pass |
| U2 | bottom | 30° | (20.799, -8.384) | (20.799, -8.384) | (20.799, -8.384) | (20.799, -8.384) | down / down / down | pass |
| U3 | bottom | 90° | (29, -8.5) | (29, -8.5) | (29, -8.5) | (29, -8.5) | down / down / down | pass |
| U4 | top | 0° | (11.5, -23) | (11.5, -23) | (11.5, -23) | (11.5, -23) | up / up / up | pass |
| U5 | top | 30° | (21.799, -22.116) | (21.799, -22.116) | (21.799, -22.116) | (21.799, -22.116) | up / up / up | pass |
| U6 | top | 90° | (31, -20.5) | (31, -20.5) | (31, -20.5) | (31, -20.5) | up / up / up | pass |

The angle is the one in the board file and pcbnew's API (`GetOrientationDegrees`);
bottom parts were flipped first and then given their angle. `mcad_model.py`
stands in for the core's `McadExport` (built on sentinel, not here): what is under
test is the server's writer (`placementMatrix`) and the add-in's import.
