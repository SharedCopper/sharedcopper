#!/usr/bin/env bash
# M7: compare kicad-cli (native oracle, pristine commit), core-harness (native) and core-harness
# (wasm, Node) on schematics, and record timings. Runs on the build host; each side runs in its image.
#
#   scripts/compare/sch-suite.sh [root.kicad_sch ...]     (paths relative to the KiCad tree)
#
# Per schematic (its root sheet) and side, on fresh copies of the project:
#   upgrade : every .kicad_sch of the project, each on its own:
#             kicad-cli sch upgrade --force F               | core-harness sch save F F
#   erc     : kicad-cli sch erc --format json --units mm --severity-all -o erc.json ROOT
#                                                           | core-harness sch erc ROOT erc.json
#   netlist : kicad-cli sch export netlist --format kicadsexpr -o out.net ROOT
#                                                           | core-harness sch netlist ROOT out.net
#   nets    : (harness sides only) the connection graph's nets and pins: core-harness sch nets
# Then the Embind API (kicad-web-core.mjs, core-harness/test/sch-embind-smoke.mjs) on a few
# hierarchies against the oracle's outputs, and module sizes.
# Results: build/compare-sch/results.tsv, summary.txt (scripts/compare/sch-summarize.py),
# embind.jsonl, sizes.txt. Schematics run $SCH_AT_ONCE at a time (default 4: each command may use $THREADS
# threads), each into its own rows, joined in corpus order; the wall times are taken under that load.
# Environment pinned on all sides as scripts/compare/run.sh: empty fp/sym library tables (symbols
# come from each schematic's embedded lib_symbols), MaximumThreads=$THREADS, LC_ALL=C, TZ=UTC, and
# the pinned font set (scripts/fonts.sh).
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

THREADS=${THREADS:-8}
SCH_AT_ONCE=${SCH_AT_ONCE:-4}
SRC=$BUILD/src/kicad
C=${COMPARE_DIR:-$BUILD/compare-sch}
ORACLE_PREFIX=${ORACLE_PREFIX:-$BUILD/native/oracle-install}
ORACLE=$ORACLE_PREFIX/bin/kicad-cli
ORACLE_LIB=$ORACLE_PREFIX/lib
ORACLE_DATA=$ORACLE_PREFIX/share/kicad
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
K=$BUILD/wasm/kicad/extra/core-harness
WASM=$K/core-harness.js
SIDES=${SIDES:-oracle native wasm}

. "$(dirname "$0")/sch-corpus.sh"
schematics=("$@")
[ ${#schematics[@]} -gt 0 ] || schematics=("${SCH_CORPUS[@]}")

for f in "$ORACLE" "$NATIVE" "$WASM"; do [ -e "$f" ] || die "missing $f"; done

mkdir -p "$C"
rm -rf "$C/runs"
export LC_ALL=C TZ=UTC

FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
export KICAD_WEB_FONT_DIRS=$FONTS

config_dir() { # name -> fresh KICAD_CONFIG_HOME
  local d=$C/runs/cfg/$1
  rm -rf "$d"
  for v in "$d" "$d/10.99"; do
    mkdir -p "$v"
    printf 'MaximumThreads=%s\n' "$THREADS" >"$v/kicad_advanced"
    printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
    printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
  done
  printf '%s' "$d"
}

now_ms() { local t=${EPOCHREALTIME/./}; echo $(( t / 1000 )); }

printf 'project\tside\tjob\tfile\tok\twall_ms\tharness_result\n' >"$C/results.tsv"

run() { # project side job file workdir -> runs one command, records a row
  local project=$1 side=$2 job=$3 file=$4 w=$5 rc ms t0 result
  local -a cmd
  export KICAD_CONFIG_HOME
  KICAD_CONFIG_HOME=$(config_dir "$project-$side-$job-$(basename "$file")")
  case $side in
    oracle) cmd=(in_image native env LD_LIBRARY_PATH="$ORACLE_LIB" KICAD_STOCK_DATA_HOME="$ORACLE_DATA"
                 FONTCONFIG_FILE="$FONTS/fonts.conf" "$ORACLE") ;;
    native) cmd=(in_image native "$NATIVE") ;;
    wasm)   cmd=(in_image emsdk node "$WASM") ;;
  esac
  case $side:$job in
    oracle:upgrade) cmd+=(sch upgrade --force "$w/$file") ;;
    oracle:erc)     cmd+=(sch erc --format json --units mm --severity-all -o "$w/erc.json" "$w/$file") ;;
    oracle:netlist) cmd+=(sch export netlist --format kicadsexpr -o "$w/out.net" "$w/$file") ;;
    *:upgrade)      cmd+=(sch save "$w/$file" "$w/$file") ;;
    *:erc)          cmd+=(sch erc "$w/$file" "$w/erc.json") ;;
    *:netlist)      cmd+=(sch netlist "$w/$file" "$w/out.net") ;;
    *:nets)         cmd+=(sch nets "$w/$file" "$w/nets.json") ;;
  esac
  t0=$(now_ms)
  set +e
  "${cmd[@]}" >"$w/log-$(basename "$file" .kicad_sch).txt" 2>&1
  rc=$?
  set -e
  ms=$(( $(now_ms) - t0 ))
  result=$(grep -o '^RESULT .*' "$w/log-$(basename "$file" .kicad_sch).txt" | sed 's/^RESULT //' || true)
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$project" "$side" "$job" "$file" \
    "$([ $rc = 0 ] && echo ok || echo "rc=$rc")" "$ms" "${result:--}" >>"$C/runs/$project/results.tsv"
  echo "  $project $side $job $file rc=$rc ${ms}ms" >&2
}

one_schematic() { # root
  local root=$1 project rootfile side job w f
  project=$(basename "$root" .kicad_sch)
  rootfile=$(basename "$root")
  log "schematic $root"
  mkdir -p "$C/runs/$project"
  : >"$C/runs/$project/results.tsv"
  for side in $SIDES; do
    # upgrade: every sheet file of the project, each loaded as its own root (kicad-cli saves only
    # the file it is given), each in a fresh copy of the project (upgrade/<file>/<file>).
    w=$C/runs/$project/$side/upgrade
    copy_project "$root" "$w/.src"
    while IFS= read -r f; do
      copy_project "$root" "$w/$f.d"
      run "$project" "$side" upgrade "$f" "$w/$f.d"
      # keep the saved sheet and the log: a copy of vme-wren per sheet and side is 13 GB
      find "$w/$f.d" -type f ! -samefile "$w/$f.d/$f" ! -name 'log-*.txt' -delete
    done < <(cd "$w/.src" && find . -name '*.kicad_sch' | sed 's|^\./||' | sort)
    rm -rf "$w/.src"
    for job in erc netlist nets; do
      [ "$side:$job" = oracle:nets ] && continue
      w=$C/runs/$project/$side/$job
      copy_project "$root" "$w"
      run "$project" "$side" "$job" "$rootfile" "$w"
    done
  done
  log "schematic $root done"
}

failed=0
for root in "${schematics[@]}"; do
  while [ "$(jobs -rp | wc -l)" -ge "$SCH_AT_ONCE" ]; do wait -n || failed=1; done
  one_schematic "$root" &
done
for pid in $(jobs -p); do wait "$pid" || failed=1; done
[ "$failed" = 0 ] || die "a schematic's run stopped early (its log above)"
for root in "${schematics[@]}"; do cat "$C/runs/$(basename "$root" .kicad_sch)/results.tsv" >>"$C/results.tsv"; done

# The Embind API on hierarchies, checked against the oracle's outputs.
bash "$ROOT/scripts/compare/sch-embind.sh" "$C" >/dev/null || true

in_image emsdk node "$ROOT/core-harness/test/sizes.mjs" "$K/core-harness.wasm" "$K/kicad-web-core.wasm" \
  "$K/kicad-web-core.mjs" >"$C/sizes.txt" || true

python3 -I "$ROOT/scripts/compare/sch-summarize.py" "$C" | tee "$C/summary.txt"
