# M2 results: two browsers editing one board live

Last updated 2026-11-21 7:30 PM PST (2026-11-22 03:30Z), on `sentinel` (headless Chromium 156 in the
Playwright 1.64.1 image; server on Node 26 in the same container; 24 threads). KiCad master
`4cf93977` with `patches/kicad/0001–0023`. Board: `pic_programmer` (63 footprints, 370 tracks).
Design: [collab-protocol.md](../design/collab-protocol.md). Reproduce: `bash scripts/collab/smoke.sh &&
bash scripts/collab-test.sh` after the wasm build ([README](README.md)).

## The demo

Two browser contexts, Alice and Bob, open `/?doc=demo` on the document server (`server/`), which
holds the canonical board in the same wasm core and serves the snapshot. Everything below is
driven through the real UI (mouse and keyboard) except where noted, and checked from the other
browser.

| Step | Result |
|---|---|
| Alice drags a footprint (P106) with the mouse; the core moves it live under the pointer | Bob has it at the new place 147 ms after mouse-up (Alice's commit itself takes ~65 ms of that: connectivity + capture) |
| Alice clicks a track, presses Delete | gone at Bob 53 ms after the key press |
| Alice selects a footprint, edits Reference, then Value, in the properties panel | at Bob 33 ms after Enter |
| Cursors | each sees the other's cursor (name tag, colour), selection box and drag preview |
| Alice: Ctrl+Z twice, Ctrl+Shift+Z | her two property edits undone, then the reference redone; Bob sees each |
| Bob: "Run DRC on server" | job on the server's worker at seq 7: 65 violations, 1 unconnected, 226 ms on the worker, 413 ms click → markers on both screens |
| Alice moves something | both mark the markers stale ("at seq 7 · stale (doc at seq 8)") |
| Server rebuilds the board at seq 4 from the seq-0 save + journal | same bytes as the live save at seq 4 |
| Final board from the server, through `kicad-cli pcb upgrade --force` (native, M0 oracle) | loads and re-saves **byte-identical** |

![Bob's view while Alice drags: her cursor and where the footprint will land](img/m2-bob-sees-alice-drag.jpg)

![DRC markers from a server job, marked stale after a later edit](img/m2-drc-stale.jpg)

Full-size screenshots of both browsers at each step, the journal and the final board:
`build/collab/e2e/` (git-ignored) after a run.

## Convergence

After every step and every conflict case the test saves the board in Alice's core, in Bob's core
and on the server (all with KiCad's formatter) and compares SHA-256: **identical at all 9
checkpoints, in 4 of 4 runs** (final hash `643ddc747e0702e8` every run: the scenario is
deterministic). The core-level smoke test (`scripts/collab/smoke.sh`, three copies of the board in
one process) covers the same op kinds and conflicts and also converges.

## Conflict cases

Concurrency is forced: both clients hold their outgoing groups, edit, then release (Alice's first),
so both groups carry the same `baseSeq`.

| Case | Outcome | Rule |
|---|---|---|
| Both move the same footprint (both change X and Y) | Bob's position | per-property last writer wins (Bob's group sequenced second) |
| Both move the same footprint, Alice along X, Bob along Y | X from Alice, Y from Bob | properties merge |
| Alice moves a footprint while Bob renames it | moved **and** renamed | properties merge |
| Alice deletes a footprint while Bob moves it | Bob's move **rejected** ("props: no item with KIID … (deleted?)"); deleted everywhere; Bob's copy rolled back | no op against a deleted item |
| Alice moves, Bob changes the Value, Alice undoes | back at Alice's start, Bob's value kept | undo reverts only the properties the undone op changed |
| Alice moves, Bob moves it again (same property), Alice undoes | back at Alice's start (Bob's move overwritten) | undo is the newest write of those properties |

All six converge (identical saves on both clients and the server).

## Latency

Commit on the sender (after its core commit) → applied in the other client's core, same machine
(no network delay; one clock), 21 op groups per run, 4 runs:

| | median | p90 | max |
|---|---|---|---|
| Peer applied (the demo's "Bob sees it") | 6–8 ms | 59–62 ms | 97–103 ms |
| Own echo back from the server | 25–27 ms | 60–65 ms | 80–86 ms |
| Server validate + apply | 2.5–2.7 ms | 3.5–4.0 ms | 74–78 ms |
| Client apply of a remote group | 2.8–3.1 ms | 23–24 ms | 24–51 ms |

The tail is footprint ops: a footprint is replaced as a whole (remove + add, as KiCad's API does)
and connectivity/ratsnest recompute, ~20–25 ms in a client, plus waiting behind a frame the core
Worker is drawing (~22 ms on this board). The first op in a session pays one-time warm-up (the 75 ms
server maximum). "Visible" is applied + at most one frame (21–27 ms here). Cursors arrive in 1–2 ms.

## Protobuf payload fidelity

Every top-level item of the 10-board corpus, KiCad's s-expression before vs after
`Serialize → Deserialize` (`scripts/collab/smoke.sh`): **50,728 / 52,136** identical at first;
patch 0022 (text angle, zone lock state) brought it to **52,081 / 52,136**. What's left (rectangle
corner order in rotated footprints, footprint-internal groups/constraints/dimensions, a net-tie
spacing, one thermal gap; board-level groups are refused by the prototype) is in `ISSUES.md`.
Protobuf therefore stays the op payload.

## KiCad patches

- **0022** `PCB_TEXT::Deserialize` left the library-frame angle at 0 (texts came back unrotated or
  at their footprint's orientation); `ZONE` ignored the locked field. Upstreamable.
- **0023** opt-in `CTL_TRACKS_IN_RELOAD_ORDER`: board files list tracks by in-memory net code, so
  after deleting a footprint a save was not a fixed point (`kicad-cli` re-saving the session's file
  moved 32 segments). Every collaborating copy saves with it; ordinary saves unchanged (M0 parity
  with stock `kicad-cli` kept; M1 browser test re-run on two boards: unchanged).

## What is stubbed or missing

- Server runtime is **Node, not Bun**: Bun 1.4.4 cannot run the core's pthreads (design doc).
- Tools: select, drag-move, delete, reference/value only; no rotate/flip/route/add; no grid
  setting (moves snap to 0.05 mm); KiCad's interactive tools (coroutines) are not used.
- Not ops yet: groups/generators, board setup and design rules, net creation/rename; teardrops
  are captured if a local edit regenerates them, not tested.
- Undo stack is in memory per tab; no reconnect/resync after a dropped connection; no auth.
- The DRC job runs the wasm core in a worker thread on the server, not a native compute worker.
- Drag start costs a couple of Worker round trips (hit test, then the core drag), so the first
  ~50 ms of a drag are not previewed; a footprint commit takes ~65 ms in the core (capture's
  property diff and its completeness check format the item twice).
