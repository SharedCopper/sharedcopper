// SPDX-License-Identifier: AGPL-3.0-or-later
// The board the tests of the commands on a selection work on (board-commands-smoke.mjs, app/test/board-commands.mjs):
// three footprints on two sheets, a routed connection, and lines, rectangles, and a polygon whose places are known. An
// item's number is the end of its KIID.

export const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const seg = (n, x1, y1, x2, y2, layer = "F.SilkS") =>
  `(gr_line (start ${x1} ${y1}) (end ${x2} ${y2}) (stroke (width 0.2) (type solid)) (layer "${layer}") (uuid "${id(n)}"))`;
const rect = (n, x1, y1, x2, y2, extra = "", layer = "F.SilkS") =>
  `(gr_rect (start ${x1} ${y1}) (end ${x2} ${y2}) (stroke (width 0.2) (type solid)) (fill no) ${extra} (layer "${layer}") (uuid "${id(n)}"))`;
const track = (n, x1, y1, x2, y2, net = 1, layer = "F.Cu") =>
  `(segment (start ${x1} ${y1}) (end ${x2} ${y2}) (width 0.25) (layer "${layer}") (net ${net}) (uuid "${id(n)}"))`;
const via = (n, x, y, net = 1) => `(via (at ${x} ${y}) (size 0.8) (drill 0.4) (layers "F.Cu" "B.Cu") (net ${net}) (uuid "${id(n)}"))`;
const footprint = (n, ref, x, y, net1, net2, path) => `(footprint "test:R" (layer "F.Cu") (uuid "${id(n)}") (at ${x} ${y})
  (property "Reference" "${ref}" (at 0 -2 0) (layer "F.SilkS") (uuid "${id(n + 1)}") (effects (font (size 1 1) (thickness 0.15))))
  (property "Value" "1k" (at 0 2 0) (layer "F.Fab") (uuid "${id(n + 2)}") (effects (font (size 1 1) (thickness 0.15))))
  (path "/${path}")
  (pad "1" smd rect (at -1 0) (size 1 1) (layers "F.Cu" "F.Mask") (net ${net1[0]} "${net1[1]}") (uuid "${id(n + 3)}"))
  (pad "2" smd rect (at 1 0) (size 1 1) (layers "F.Cu" "F.Mask") (net ${net2[0]} "${net2[1]}") (uuid "${id(n + 4)}")))`;
const A_NET = [1, "/A"], B_NET = [2, "/B"], C_NET = [3, "/C"];

export const board = `(kicad_pcb (version 20240108) (generator "test") (general (thickness 1.6)) (paper "A4")
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (36 "B.SilkS" user) (37 "F.SilkS" user) (38 "B.Mask" user) (39 "F.Mask" user)
    (44 "Edge.Cuts" user) (46 "B.CrtYd" user) (47 "F.CrtYd" user) (48 "B.Fab" user) (49 "F.Fab" user) (40 "Dwgs.User" user))
  (setup (pad_to_mask_clearance 0))
  (net 0 "") (net 1 "/A") (net 2 "/B") (net 3 "/C")
  ${footprint(100, "R1", 20, 20, A_NET, B_NET, "11111111-1111-4111-8111-000000000001/11111111-1111-4111-8111-0000000000a1")}
  ${footprint(110, "R2", 40, 20, B_NET, C_NET, "11111111-1111-4111-8111-000000000001/11111111-1111-4111-8111-0000000000a2")}
  ${footprint(120, "R3", 60, 20, A_NET, C_NET, "11111111-1111-4111-8111-000000000002/11111111-1111-4111-8111-0000000000a3")}
  ${track(200, 21, 20, 30, 20, 2)} ${track(201, 30, 20, 30, 30, 2)} ${via(202, 30, 30, 2)} ${track(203, 30, 30, 39, 30, 2, "B.Cu")}
  ${track(210, 20, 60, 40, 60, 1)}
  ${seg(300, 100, 20, 110, 20)} ${seg(301, 110, 20, 110, 30)}
  ${seg(310, 100, 40, 105, 40)} ${seg(311, 110, 45, 110, 50)}
  ${seg(320, 100, 60, 110, 60)} ${seg(321, 110.5, 60, 110.5, 70)}
  ${rect(400, 130, 20, 140, 30)} ${rect(401, 135, 25, 145, 35)} ${rect(402, 137, 27, 139, 29)}
  ${rect(410, 130, 50, 140, 60)} ${rect(411, 150, 50, 160, 60, "(locked yes)")}
  ${seg(420, 130, 70, 140, 70)} ${seg(421, 140, 70, 140, 80)} ${seg(422, 140, 80, 130, 80)} ${seg(423, 130, 80, 130, 70)}
  (gr_poly (pts (xy 170 20) (xy 175 20.1) (xy 180 20) (xy 180 30) (xy 170 30)) (stroke (width 0.2) (type solid)) (fill no) (layer "F.SilkS") (uuid "${id(430)}"))
  (gr_text "ABC" (at 170 50) (layer "F.SilkS") (uuid "${id(440)}") (effects (font (size 1 1) (thickness 0.15)) (justify left)))
)`;
