# Issues

Known problems that aren't being worked on right now. Claim an entry (`in progress — <thread/branch>`)
before starting on it; remove it or mark it fixed with the commit hash when done.

## DRC marker position differs between wasm and native on two boards

- **What:** violation *counts* match, but on `api_kitchen_sink` (1 marker) and `tinytapeout-demo`
  (10 silkscreen markers) the wasm build reports the same violation at a different collision
  point than the native build. Deterministic, thread-independent; not libm, not the compiler.
  A `std::stable_sort` in the segment-collision code did not change it.
- **Likely:** another libc++ vs libstdc++ tie-ordering difference (like the Clipper2 one fixed by
  `patches/kicad/0020-…`), probably in which sub-shape pair the silk/collision checks visit first.
- **Repro:** `scripts/compare/m0-suite.sh` (see `docs/build/m0-results.md`).
- **Why it matters:** remote compute (report §3.4b) requires the same answer wherever a job runs;
  marker positions are user-visible and shared between collaborators.

## vme-wren: one DRC violation lists its two items in the opposite order from kicad-cli

- Native and wasm agree with each other; only stock `kicad-cli` differs. Low priority, cosmetic.
