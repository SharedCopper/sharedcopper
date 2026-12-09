# Decoupling links: which part a bypass cap belongs to

## Goal

When placing parts, show which IC (and which pin) each bypass capacitor belongs to, without opening
the schematic. Asked 2026-11-24 ("C2 for U1 or U2 on the shared VCC bus").

## Decisions (user, 2026-11-24; don't re-ask)

- Source of truth: a footprint field, `Decouples` = `U1` (or `U1:7` for a pin). Round-trips through
  KiCad (Update PCB keeps PCB-only fields unless "Remove fields not in symbol" is ticked:
  `board_netlist_updater.cpp`, `m_removeExtraFields`); can also be set on the symbols in eeschema.
- Behind one seam ("which part does this cap belong to?"): `DECOUPLING_SOURCE`, one backend
  (`FIELD_DECOUPLING_SOURCE`).
- Schematic proximity feeds the field: a "suggest from schematic" pass the user confirms. Signals,
  strongest first: a drawn box (rectangle, text box, rule area) around the cap holding one candidate,
  the sheet, then distance to the candidate's supply pins. The user mentioned boxes explicitly.
- Drawn as its own overlay line (not the ratsnest): dashed, own colour, cap centre to the IC's pin on
  the cap's supply net. The ratsnest stays KiCad's.
- Small caps (< 1 µF) go next to individual pins: without a pin in the field, each IC's small caps
  are matched one-to-one to its supply pins (least total distance); bulk caps point at the nearest
  supply pin.

## Design

- Core `core-harness/src/decoupling.{h,cpp}`: the seam, link resolution (ground nets by name, pin
  matching), `DECOUPLING_VIEW_ITEM` on `LAYER_UI_START + 3` (overlay on both canvases), requests
  `ListDecouplingLinks`, `DecouplingCandidates` (for the suggester), `EditSetFields` (one commit, as
  `BOARD_NETLIST_UPDATER` adds a field).
- Viewer: item per viewer, refreshed on commits and drag moves; object toggle "Decoupling links".
- App: `app/src/collab/schematic.ts` (s-expression parser, `.kicad_sch` pages, pins, boxes),
  `decoupling.ts` (suggester, pure), dialog to pick `.kicad_sch` files and confirm suggestions.

## Progress

- [x] Core: seam, links, view item, requests, field edit (wasm build links, 2026-11-24)
- [x] App: toggle (object layer "Decoupling links"), requests, test hooks, inspector field
- [x] Schematic parser + suggester; unit tests `app/test/unit/decoupling.test.ts` (`bun run test`)
- [x] Suggest dialog (Arrange > Decoupling Links from Schematic…)
- [x] e2e `scripts/decoupling-test.sh` (`app/test/decoupling.mjs`) green on sentinel, D1–D7
      (2026-11-24); layout and view-state suites still green
- [x] Copy reviewed by Gemini 4 Neon; docs (README, docs/deploy.md, docs/build/README.md); commit (`bbb9333`)
- [x] Deployed: ops `a5a07457` (hand pin bump, user: "deploy now please"), Server Deploys green;
      `/healthz` reported `bbb9333` on 2026-11-24 1:29 AM PST (09:29Z)

- [x] Schematic overlay (M10 h, `plans/parity.md`): the links drawn on the schematic too
      (`core-harness/src/sch_decoupling.{h,cpp}`), a second backend of the seam by reference
      (`REFERENCE_DECOUPLING_SOURCE`: the symbols' fields first, the footprints' as fallback), the shared
      parts moved to `decoupling_common.{h,cpp}`; the Decoupling Links panel with the overlay switch and
      the pick tool (capacitor, then pin or part: the symbol's field, one op group); smoke
      `scripts/sch-decoupling/smoke.sh`, e2e `scripts/sch-decoupling-test.sh`
      ([m10-results](../docs/build/m10-results.md))

## Findings

- Pin positions: library symbols are Y up; sheet point = symbol at + rotate(mirror(x, -y)), the
  rotation counter-clockwise on the sheet. Checked on 6 demos: 87–100% of pins land on a wire end,
  label, junction or another pin, for every rotation and mirror (the rest are unconnected pins).
- Demo projects often draw bypass capacitors as a bank away from every part (video C17–C22,
  coldfire C110–C118, 100–230 mm off): the schematic says nothing there. The suggester offers them
  unticked ("drawn away from every part", beyond `NEAR_MM` = 40 mm).
- Candidates on a supply net include connectors, switches and transistors (coldfire Q101,
  BDM_PORT101): ICs (U, IC, VR, REG) are preferred, then anything but connectors and passives.
- `pushEdit` was copied in basics.cpp, footprints.cpp and placement.cpp: now one `PushEdit` in
  capture.h / collab.cpp, used by decoupling.cpp too.

- A symbol on a sheet used twice has one set of fields for every instance (KiCad keeps only the
  reference per instance), so its `Decouples` names the same part in each: complex_hierarchy's C203 and
  C303 are one symbol, and "U301" is right for one instance and "shares no supply net" for the other.
  A part inside the reused sheet has another reference in each instance, so such a claim fits one
  instance only (the panel shows the other's problem). Left as KiCad's field model has it.

## Open questions

(none: the schematic layer, the user's idea of 2026-11-24, is done as M10 h)

## Not to do

- Don't change KiCad's ratsnest.
