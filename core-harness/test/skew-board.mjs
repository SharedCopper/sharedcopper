// SPDX-License-Identifier: AGPL-3.0-or-later
// A board for the skew tests (pcb-skew-smoke.mjs, app/test/track-skew.mjs): from J1 (left) to U1 (right) a differential pair
// D_P and D_N, whose N track has a detour of a known length, two tracks A and B that aren't a pair, the second with the
// same detour, and LOOSE, which ends at no pad.

/** How much longer the detour is than the way it replaces, nm. */
export const DETOUR = Math.round((2 * Math.SQRT2 - 2) * 1e6);

const NETS = ["", "/D_P", "/D_N", "/A", "/B", "/LOOSE"];

/**
 * @param {{ source?: string, back?: boolean }} options `source`: what U1's pad on D_P also has; `back`: the pair runs on
 *   the back, from a via in each pad, with a stub from the pad's middle to it
 */
export function skewBoard({ source = "", back = false } = {}) {
  let n = 0;
  const uuid = () => `22222222-2222-4222-8222-${String(++n).padStart(12, "0")}`;
  const pad = (num, y, net, more = "") =>
    `(pad "${num}" smd rect (at 0 ${y}) (size 0.2 0.2) (layers "F.Cu") (net ${net} "${NETS[net]}") ${more} (uuid "${uuid()}"))`;
  const part = (ref, x, pads) => `(footprint "test:P" (layer "F.Cu") (uuid "${uuid()}") (at ${x} 10)
    (property "Reference" "${ref}" (at 0 -2 0) (layer "F.SilkS") (uuid "${uuid()}") (effects (font (size 1 1) (thickness 0.15))))
    ${pads.join("\n")})`;
  const track = (net, points, layer = "F.Cu") =>
    points.slice(1).map((b, i) =>
      `(segment (start ${points[i].join(" ")}) (end ${b.join(" ")}) (width 0.1) (layer "${layer}") (net ${net}) (uuid "${uuid()}"))`).join("\n");
  const via = (net, x, y) => `(via (at ${x} ${y}) (size 0.15) (drill 0.08) (layers "F.Cu" "B.Cu") (net ${net}) (uuid "${uuid()}"))`;
  const pairTrack = (net, y, points) => {
    const [from, to] = back ? [10.02, 39.98] : [10, 40];
    const way = track(net, [[from, y], ...points, [to, y]], back ? "B.Cu" : "F.Cu");
    return back ? [way, via(net, from, y), via(net, to, y), track(net, [[10, y], [from, y]]), track(net, [[40, y], [to, y]])].join("\n") : way;
  };
  return `(kicad_pcb (version 20240108) (generator "test") (general (thickness 1.6)) (paper "A4")
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (37 "F.SilkS" user) (44 "Edge.Cuts" user))
  (setup (pad_to_mask_clearance 0))
  ${NETS.map((name, i) => `(net ${i} "${name}")`).join(" ")}
  ${part("J1", 10, [pad(1, 0, 1), pad(2, 0.3, 2), pad(3, 5, 3), pad(4, 6, 4), pad(5, 9, 5)])}
  ${part("U1", 40, [pad(1, 0, 1, source), pad(2, 0.3, 2), pad(3, 5, 3), pad(4, 6, 4)])}
  ${pairTrack(1, 10, [])}
  ${pairTrack(2, 10.3, [[20, 10.3], [21, 11.3], [22, 10.3]])}
  ${track(3, [[10, 15], [40, 15]])}
  ${track(4, [[10, 16], [24, 16], [25, 17], [26, 16], [40, 16]])}
  ${track(5, [[10, 19], [30, 19]])}
)`;
}
