#!/usr/bin/env bash
# Compare kicad-cli (native oracle), core-harness (native) and core-harness (wasm, Node) on the same
# boards, byte for byte, and record timings. Runs on the build host; each side runs in its image.
#
#   scripts/compare/run.sh [board.kicad_pcb ...]     (paths relative to the KiCad tree)
#
# Per board and side, three jobs on fresh copies of the board directory's pcb/pro/dru:
#   upgrade : kicad-cli pcb upgrade --force               | core-harness upgrade B B
#   drc     : kicad-cli pcb drc --format json --units mm --severity-all -o drc.json
#                                                         | core-harness drc B drc.json
#   fill    : the same DRC with --refill-zones --save-board
#                                                         | core-harness drc B drc.json --refill-zones --save-board B
# Results: build/compare/results.tsv (one row per board/side/job) and build/compare/summary.txt.
# Environment pinned on all sides: empty fp/sym library tables, MaximumThreads=$THREADS, LC_ALL=C,
# TZ=UTC, and one pinned font set (scripts/fonts.sh): kicad-cli sees it through a fonts.conf that
# lists only that directory, the harness through KICAD_WEB_FONT_DIRS.
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

THREADS=${THREADS:-8}
SRC=$BUILD/src/kicad
C=${COMPARE_DIR:-$BUILD/compare}
# ORACLE_PREFIX picks another kicad-cli install (e.g. build/native/clipper-oracle-install).
ORACLE_PREFIX=${ORACLE_PREFIX:-$BUILD/native/oracle-install}
ORACLE=$ORACLE_PREFIX/bin/kicad-cli
ORACLE_LIB=$ORACLE_PREFIX/lib
ORACLE_DATA=$ORACLE_PREFIX/share/kicad
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
WASM=$BUILD/wasm/kicad/extra/core-harness/core-harness.js

boards=("$@")
[ ${#boards[@]} -gt 0 ] || boards=(
  demos/pic_programmer/pic_programmer.kicad_pcb
  demos/complex_hierarchy/complex_hierarchy.kicad_pcb
  demos/stickhub/StickHub.kicad_pcb
  demos/cm5_minima/CM5_MINIMA_3.kicad_pcb
  demos/video/video.kicad_pcb
)

for f in "$ORACLE" "$NATIVE" "$WASM"; do [ -e "$f" ] || die "missing $f"; done

mkdir -p "$C"
rm -rf "$C/runs"
export LC_ALL=C TZ=UTC

# Same font files for every side (the oracle finds them through fontconfig).
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
export KICAD_WEB_FONT_DIRS=$FONTS

config_dir() { # side -> fresh KICAD_CONFIG_HOME
  local d=$C/runs/cfg-$1
  rm -rf "$d"
  for v in "$d" "$d/10.99"; do
    mkdir -p "$v"
    printf 'MaximumThreads=%s\n' "$THREADS" >"$v/kicad_advanced"
    printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
    printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
  done
  printf '%s' "$d"
}

now_ms() { date +%s%3N; }

printf 'board\tside\tjob\tok\twall_ms\tharness_result\n' >"$C/results.tsv"

run_job() { # board side job -> work dir with outputs
  local board=$1 side=$2 job=$3
  local stem dir w name out ms rc result=""
  stem=$(basename "$board" .kicad_pcb)
  dir=$(dirname "$SRC/$board")
  w=$C/runs/$stem/$side/$job
  mkdir -p "$w"
  for ext in kicad_pcb kicad_pro kicad_dru; do
    [ -f "$dir/$stem.$ext" ] && cp "$dir/$stem.$ext" "$w/"
  done
  name=$w/$stem.kicad_pcb
  export KICAD_CONFIG_HOME
  KICAD_CONFIG_HOME=$(config_dir "$side-$stem-$job")

  local t0; t0=$(now_ms)
  set +e
  case $side in
    oracle)
      case $job in
        upgrade) in_image native env LD_LIBRARY_PATH="$ORACLE_LIB" KICAD_STOCK_DATA_HOME="$ORACLE_DATA" FONTCONFIG_FILE="$FONTS/fonts.conf" "$ORACLE" pcb upgrade --force "$name" ;;
        drc)     in_image native env LD_LIBRARY_PATH="$ORACLE_LIB" KICAD_STOCK_DATA_HOME="$ORACLE_DATA" FONTCONFIG_FILE="$FONTS/fonts.conf" "$ORACLE" pcb drc --format json --units mm --severity-all -o "$w/drc.json" "$name" ;;
        fill)    in_image native env LD_LIBRARY_PATH="$ORACLE_LIB" KICAD_STOCK_DATA_HOME="$ORACLE_DATA" FONTCONFIG_FILE="$FONTS/fonts.conf" "$ORACLE" pcb drc --format json --units mm --severity-all --refill-zones --save-board -o "$w/drc.json" "$name" ;;
      esac >"$w/log.txt" 2>&1 ;;
    native|wasm)
      local -a cmd
      if [ "$side" = native ]; then cmd=(in_image native "$NATIVE"); else cmd=(in_image emsdk node "$WASM"); fi
      case $job in
        upgrade) "${cmd[@]}" upgrade "$name" "$name" ;;
        drc)     "${cmd[@]}" drc "$name" "$w/drc.json" ;;
        fill)    "${cmd[@]}" drc "$name" "$w/drc.json" --refill-zones --save-board "$name" ;;
      esac >"$w/log.txt" 2>&1 ;;
  esac
  rc=$?
  set -e
  ms=$(( $(now_ms) - t0 ))
  result=$(grep -o '^RESULT .*' "$w/log.txt" | sed 's/^RESULT //' || true)
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$stem" "$side" "$job" "$([ $rc = 0 ] && echo ok || echo "rc=$rc")" \
    "$ms" "${result:--}" >>"$C/results.tsv"
  echo "  $stem $side $job rc=$rc ${ms}ms" >&2
}

for b in "${boards[@]}"; do
  log "board $b"
  for job in upgrade drc fill; do
    for side in oracle native wasm; do
      run_job "$b" "$side" "$job"
    done
  done
done

python3 -I "$ROOT/scripts/compare/summarize.py" "$C" | tee "$C/summary.txt"
