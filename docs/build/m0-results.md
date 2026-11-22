# M0 results: KiCad core in WebAssembly vs native kicad-cli

Measured 2026-11-21 4:02–4:15 PM PST (2026-11-22 00:02–00:15Z) on `sentinel` (24 threads, Ubuntu
26.04 host, Docker). KiCad master `4cf93977` (`kicad.lock`) with `patches/kicad/0001–0018`.
Reproduce: `bash scripts/compare/m0-suite.sh` (after `build-wasm.sh`, `build-native.sh oracle`
and `build-native.sh harness`; see [README](README.md)).

Three sides, same inputs:

- **oracle**: `kicad-cli` built natively from the *pristine* pinned commit (full KiCad, Ubuntu 24.04).
- **native**: `core-harness` built natively from the patched tree (`KICAD_WEB_CORE=ON`).
- **wasm**: the same `core-harness` compiled with emsdk 6.0.13, run under Node 24.

Jobs per board, each on a fresh copy of the board's `.kicad_pcb/.kicad_pro/.kicad_dru`:
`upgrade` = `pcb upgrade --force`; `drc` = `pcb drc --format json --units mm --severity-all`;
`fill` = the same DRC with `--refill-zones --save-board`. Environment on every side: empty
`fp-lib-table`/`sym-lib-table`, `MaximumThreads=8`, `LC_ALL=C`, `TZ=UTC`.

## Byte identity of the saved board (vs kicad-cli)

Hunk classes: `uuid` = only freshly generated UUIDs differ (KiCad assigns random UUIDs to items
that have none when loading an old file, so two kicad-cli runs differ the same way); `num` =
numbers within 1e-5 mm; `shape` = geometry differs.

| Board | Size | load → save, native | load → save, wasm | fill → save, native | fill → save, wasm |
|---|---|---|---|---|---|
| pic_programmer | 632 KB | identical | identical | identical | identical |
| complex_hierarchy | 841 KB | identical | identical | identical | identical |
| StickHub | 1.0 MB | identical | identical | identical | **shape ×1** |
| CM5_MINIMA_3 | 3.2 MB | identical | identical | identical | **shape ×11** |
| video | 5.8 MB | identical | identical | identical | **num ×3, shape ×2** |
| tinytapeout-demo (TrueType text) | 4.3 MB | shape ×254 | shape ×254 | shape ×254 | shape ×254, num ×6 |
| qa api_kitchen_sink | 469 KB | identical | identical | identical | identical |
| qa intersectingzones | 18 KB | identical | identical | identical | identical |
| qa issue23339_zone_layer_rules | 5 KB | uuid only | uuid only | uuid only | uuid only |
| vme-wren | 69 MB | uuid only | uuid only | uuid only | uuid only |

Summary: **load → save is byte-identical (or UUID-only) on 9 of 10 boards, native and wasm
alike.** The tenth (tinytapeout) uses TrueType fonts, whose render cache depends on which font
file is found: harness and kicad-cli resolve fonts differently (risk R6), native and wasm agree.
**Zone fill → save matches kicad-cli exactly natively on the same 9 boards; in wasm on 6 of 9.**
The wasm-only fill differences are deterministic (identical across runs and with 1 or 8
threads) and sit in a few fill polygons, with 1 nm coordinate deltas next to them: consistent
with libm last-bit differences (musl in wasm vs glibc, risk R7) tipping polygon operations.
Not yet proven; that is the next investigation.

The Embind module (`kicad-web-core.mjs`, virtual filesystem only) reproduces kicad-cli's
upgrade output byte for byte through `loadBoard(bytes) → saveBoard()` for pic_programmer and
video.

## DRC reports (JSON minus date/version/source; violations/unconnected)

| Board | oracle | native | wasm |
|---|---|---|---|
| pic_programmer, complex_hierarchy, StickHub, CM5_MINIMA_3, video, intersectingzones, issue23339 | — | equal | equal |
| api_kitchen_sink (24 / 21 with fill) | | equal | 1 marker at a different collision point |
| vme-wren (598 / 433 with fill) | | 1 violation lists its two items in the other order | same |
| tinytapeout (671 / 667) | | 1 text-related silk overlap differs (fonts) | same |

Counts match everywhere. All 31 DRC providers, the 3 board generators and 24 board IO plugins
register at runtime in both builds (`core-harness selfcheck`).

## Timings (ms, 8 worker threads)

Harness phases measured inside the process (`std::chrono::steady_clock`):

| Board | load native | load wasm | zone fill native | zone fill wasm | DRC tests native | DRC tests wasm |
|---|---|---|---|---|---|---|
| pic_programmer | 23 | 87 | 183 | 251 | 162 | 216 |
| complex_hierarchy | 28 | 103 | 197 | 267 | 221 | 268 |
| StickHub | 24 | 103 | 171 | 251 | 144 | 225 |
| CM5_MINIMA_3 | 120 | 256 | 578 | 611 | 305 | 432 |
| video | 215 | 362 | 1102 | 1147 | 399 | 434 |
| tinytapeout-demo | 163 | 369 | 401 | 513 | 585 | 776 |
| api_kitchen_sink | 88 | 171 | 27 | 40 | 43 | 119 |
| vme-wren | 1344 | 1698 | 10607 | 11115 | 4531 | 4504 |

On real boards wasm runs DRC and zone fill at 1.0–1.6× native time; load is 1.3–4× (fixed
start-up costs dominate small boards). Whole-process wall time for kicad-cli vs the native
harness is similar (vme-wren: drc 7.4 s vs 6.6 s, fill 21.8 s vs 20.9 s). The wasm CLI pays
about 5 s per process to start Node, instantiate the module and its 28 pre-started worker
threads; in-process (Embind) the module instantiates in 0.25 s and `init()` takes 0.04 s.

## Sizes

| File | raw | gzip -9 | brotli q11 |
|---|---|---|---|
| `kicad-web-core.wasm` (Embind module, `-O2`) | 32.98 MB | 10.61 MB | 7.22 MB |
| `core-harness.wasm` (CLI) | 32.78 MB | 10.61 MB | 7.22 MB |
| `kicad-web-core.mjs` (JS glue incl. wx port JS) | 0.26 MB | 0.06 MB | 0.06 MB |

No `wasm-opt` beyond Emscripten's default `-O2` link pass; the wx-GUI share is not measured yet.

## Build times on sentinel

| Step | Time |
|---|---|
| emsdk image / native image (cold) | 20 s / ~4 min |
| wasm dependencies (cold) | ~6.5 min (wx fork ~1.5 min) |
| KiCad core + harness, wasm (~1,800 ninja steps) | ~5 min |
| native kicad-cli oracle (full KiCad, 2,715 steps) | 22.5 min |
| native core-harness (1,382 steps) | 7.5–10 min |
