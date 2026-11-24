# Drag feedback: moving ratsnest and net highlight

## Goal

While a part is dragged, its ratsnest redraws from where it is now (as pcbnew's move tool), and the
nets of the dragged part are highlighted. Asked 2026-11-24.

## Decisions

- KiCad's own code: `CONNECTIVITY_DATA::ComputeLocalRatsnest` with a dynamic `CONNECTIVITY_DATA`
  of the moving items, as `BOARD_INSPECTION_TOOL::calculateSelectionRatsnest` (items picked the
  same way; static lines to them blocked with `BlockRatsnestItems`). Drawn by the existing
  `RATSNEST_VIEW_ITEM` local part (GPU) or the single item (Cairo); pcbnew dims the static lines
  while a local ratsnest exists.
- Highlight: pcbnew's net highlight (`RENDER_SETTINGS::SetHighlight`) on the nets of the moving
  pads for the drag, as the router highlights the net it routes; the highlight from before the
  drag is put back after (end, cancel, or a drag that didn't move).
- Lives in `core-harness/src/collab.cpp` (`EditDrag*`) and `viewer.cpp`
  (`ViewerLocalRatsnestChanged`, `ViewerMoveHighlight`). Test hook: request
  `kicadweb.board.v1.MoveFeedback` (`collab.moveFeedback()`).

## Progress

- [x] Core: local ratsnest + highlight in EditDragBegin/Move/End/Cancel
- [x] Test hook and layout test step B1r
- [x] wasm build + `scripts/layout-test.sh` green on sentinel (2026-11-24, all steps incl. B1r;
      KiCad 10.0.8 round trip OK)
- [x] Commit

## Findings

- Router footprint drags (ROUTER_TOOL::performDragging) are not used here; only `EditDrag*` moves
  parts.
- No per-net ratsnest hiding in the app yet (pcbnew: Appearance → Nets → hide ratsnest, saved as
  the project's `hidden_nets`; `RENDER_SETTINGS::GetHiddenNets`).
