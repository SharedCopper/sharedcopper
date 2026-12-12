# M0 results: KiCad core in WebAssembly vs native kicad-cli

Last updated 2026-11-21 6:10 PM PST (2026-11-22 02:10Z), on `sentinel` (24 threads, Docker).
KiCad master `4cf93977` (`kicad.lock`) with `patches/kicad/0001–0020`.
Reproduce: `bash scripts/compare/m0-suite.sh` after the builds in [README](README.md).

Sides, same inputs:

- **oracle**: `kicad-cli` built natively from the *pristine* pinned commit (full KiCad, Ubuntu 24.04).
- **oracle+0020**: the same with only our Clipper2 determinism fix (`build-native.sh oracle-clipper`).
- **native**: `core-harness` built natively from the patched tree (`KICAD_WEB_CORE=ON`), GCC + libstdc++.
- **wasm**: the same `core-harness` compiled with emsdk 6.0.13 (clang + libc++), run under Node 24.

Jobs per board, each on a fresh copy of the board's `.kicad_pcb/.kicad_pro/.kicad_dru`:
`upgrade` = `pcb upgrade --force`; `drc` = `pcb drc --format json --units mm --severity-all`;
`fill` = the same DRC with `--refill-zones --save-board`. Pinned on every side: empty
`fp-lib-table`/`sym-lib-table`, `MaximumThreads=8`, `LC_ALL=C`, `TZ=UTC`, and one font set
(`scripts/fonts.sh`: GNU FreeFont 20120503, Liberation 2.1.5, Noto Sans; kicad-cli sees only
these through `FONTCONFIG_FILE`).

## Native vs wasm: identical

After patch 0020, **every saved board is byte-identical between the native and the wasm core** on
all 10 boards and both jobs (the two UUID-only boards excepted, see below), and DRC reports are
identical on 8 of 10 (the remaining 2 differ only in reported marker positions, see below).

## Byte identity of the saved board vs kicad-cli

| Board | Size | load→save native / wasm | fill→save native / wasm vs stock kicad-cli | vs kicad-cli + 0020 |
|---|---|---|---|---|
| pic_programmer | 632 KB | identical / identical | identical / identical | identical |
| complex_hierarchy | 841 KB | identical / identical | identical / identical | — |
| StickHub | 1.0 MB | identical / identical | 1 polygon differs (both) | **identical** |
| CM5_MINIMA_3 | 3.2 MB | identical / identical | 11 hunks differ (both) | **identical** |
| video | 5.8 MB | identical / identical | 3 hunks differ (both) | **identical** |
| tinytapeout-demo (TrueType text) | 4.3 MB | identical / identical | 13 hunks within 1e-5 mm (both) | **identical** |
| qa api_kitchen_sink | 469 KB | identical / identical | identical / identical | — |
| qa intersectingzones | 18 KB | identical / identical | identical / identical | — |
| qa issue23339_zone_layer_rules | 5 KB | UUID-only / UUID-only | UUID-only | — |
| vme-wren | 69 MB | UUID-only / UUID-only | UUID-only | — |

- **UUID-only**: kicad-cli itself writes different UUIDs on every run for items that had none in
  the old file (verified: two kicad-cli runs on issue23339 differ in exactly those lines).
- **Fill differences vs stock kicad-cli** are entirely the Clipper2 fix: kicad-cli built with
  only patch 0020 produces our output byte for byte on all four affected boards.

## Root cause of the former native/wasm fill differences

Clipper2 `ClipperBase::ProcessIntersectList()` sorts the intersections of a sweep step with
`std::sort` by (y descending, x ascending). Intersections at the same point compare equal, so
their order is unspecified, and libc++ (wasm) and libstdc++ (native) order them differently; the
processing order then changes the result by a vertex or a few (seen after the zone filler's
`Inflate` steps). Patch 0020 makes it `std::stable_sort`, as Clipper2 already does for its
local-minima list (Clipper2 #594). Upstreamable to Clipper2 and to KiCad's vendored copy.

How it was found (scripts under `scripts/compare/`): libm ruled out by preloading Emscripten's
musl math into the native build (no change); allocator ruled out with glibc malloc tunables;
compiler ruled out by a clang/libstdc++ native build (identical to GCC); then per-stage fill
fingerprints (KiCad patch 0019, `SHAREDCOPPER_FILL_TRACE`) located the first differing stage, an
`Inflate` with identical input, which led to the Clipper2 sort.

## DRC reports (JSON minus date/version/source)

Updated 2026-12-12 3:50 AM PST (11:50Z), patches 0001–0107 (issues-sweep). **oracle-det** is `kicad-cli` from the
pristine commit plus only the determinism patches (`build-native.sh oracle-det`: 0020, 0042–0044, 0088, 0089, 0104).

| Board | oracle (viol./unconn.) | native vs oracle | native vs oracle-det | wasm vs native |
|---|---|---|---|---|
| pic_programmer, complex_hierarchy, StickHub, CM5_MINIMA_3, video, intersectingzones, issue23339 | | equal | | equal |
| tinytapeout (669/1, 665/1 with fill) | | 12 silk-over-copper markers at other collision points | equal | equal |
| api_kitchen_sink (24/0, 21/0) | | equal | equal | equal |
| vme-wren (598/0, 433/0) | | equal (DRC), differs after fill | equal | **differs, and varies run to run** |

Counts match everywhere. The marker differences were `PACKED_RTREE`'s Hilbert bulk load (patch 0104): it sorted
with `std::sort` and no tie-break, so items with equal Hilbert values came out of a query in an order that depends
on the standard library (libc++ in wasm, libstdc++ natively), and DRC placed a silk marker on whichever colliding
piece it met first. With equal values kept in the order the items were added, native, wasm and oracle-det agree;
stock kicad-cli places 12 of tinytapeout's markers the old libstdc++ way.

vme-wren's wasm DRC is not deterministic with `MaximumThreads=8` (`scripts/compare/drc-repeat.sh vme-wren 3 8`: two
distinct reports in three runs; native: one), and at one thread it is stable but differs from native: track-length
violations name a via instead of a track as their second item, one length differs (17.6744 vs 17.6987 mm), and a
connection-width violation lists its two vias in the other order (ISSUES.md).

## Browser Worker (headless, Playwright 1.64.1 in a container)

`scripts/browser-test.sh`: module Web Worker, COOP/COEP served, `crossOriginIsolated` true,
24 hardware threads, `MaximumThreads=8`. Timings in ms from inside the core:

| | load | save | zone fill | DRC tests | `saveBoard()` = kicad-cli bytes |
|---|---|---|---|---|---|
| pic_programmer, Node 24 (Embind) | 90 | 32 | 252 | 128 | yes |
| pic_programmer, Chromium 156 | 426* | 78 | 483 | 340 | yes |
| pic_programmer, Firefox 157 | 77 | 42 | 388 | 200 | yes |
| video, Node 24 (Embind) | 368 | 145 | 1183 | 365 | yes |
| video, Chromium 156 | 406 | 224 | 1723 | 658 | yes |
| video, Firefox 157 | 383 | 270 | 2021 | 819 | yes |

\* first call, includes JIT warm-up. Module start in the Worker: 675 ms (Chromium), 892 ms
(Firefox); `init()` 40–113 ms. DRC violation counts equal kicad-cli's in both browsers.

## Timings: native vs wasm (Node), ms, 8 worker threads

| Board | load native | load wasm | zone fill native | zone fill wasm | DRC tests native | DRC tests wasm |
|---|---|---|---|---|---|---|
| pic_programmer | 22 | 89 | 184 | 252 | 165 | 213 |
| complex_hierarchy | 28 | 106 | 200 | 285 | 199 | 267 |
| StickHub | 25 | 101 | 172 | 246 | 153 | 228 |
| CM5_MINIMA_3 | 115 | 249 | 535 | 659 | 317 | 435 |
| video | 212 | 379 | 1084 | 1167 | 368 | 440 |
| tinytapeout-demo | 159 | 333 | 418 | 514 | 665 | 879 |
| api_kitchen_sink | 85 | 179 | 26 | 39 | 45 | 125 |
| vme-wren (69 MB) | 1353 | 1707 | 10741 | 11102 | 4467 | 4382 |

Wasm on Node: DRC and fill at 1.0–1.6× native. In browsers: 1.3–2.2× native. The wasm CLI pays
~5 s per process for Node + module + 28 pre-started worker threads; in-process the module starts
in 0.25 s.

## Size

| `kicad-web-core.wasm` | raw | gzip -9 | brotli q11 |
|---|---|---|---|
| as linked (emcc `-O2`, Binaryen already run) | 32.98 MB | 10.61 MB | 7.23 MB |
| + `wasm-opt -O3` (89 s) | 32.97 MB | 10.60 MB | 7.21 MB |
| + `wasm-opt -Oz` (47 s) | 32.19 MB | 10.58 MB | 7.23 MB |

Extra Binaryen passes buy almost nothing. Composition (code 23.5 MB in 39,388 functions + data
9.3 MB; function sizes attributed to archives through the demangled symbol map and `llvm-nm`,
`scripts/wasm/size-report.sh`):

| Group | Code | Share |
|---|---|---|
| KiCad (pcbcommon 3.0, kicommon 3.0, common 1.5, pcbnew_core 1.0, gal 0.7, kiapi 0.6, router, kimath, importers ~2.5) | 15.55 MB | 66.1% |
| Third-party (protobuf 0.7, HarfBuzz 0.6, FreeType 0.4, zint 0.4, zstd 0.4, cairo 0.35, pixman 0.24, ...) | 2.71 MB | 11.5% |
| **wx GUI** (core 1.5, propgrid 0.23, aui, html, stc, gl, image codecs) | **2.35 MB** | **10.0%** |
| Objects linked directly (DRC providers, generators, harness) | 1.75 MB | 7.5% |
| wx base (strings, files, config, regex, expat) | 0.89 MB | 3.8% |
| libc, libc++, mimalloc, embind | 0.26 MB | 1.1% |

Removing wx GUI (Tier B) would save about 10% of code; dropping the foreign-format importers
(recipe P07) about the same again.

## Build times on sentinel

| Step | Time |
|---|---|
| emsdk image / native image (cold) | 20 s / ~4 min |
| wasm dependencies (cold) | ~6.5 min |
| KiCad core + harness, wasm | ~5 min |
| native kicad-cli (full KiCad, 2,715 steps) | 19–22.5 min |
| native core-harness (GCC or clang) | 7.5–10 min |
