#!/usr/bin/env bash
# Re-run the native fill job with extra environment (e.g. LD_PRELOAD, GLIBC_TUNABLES) and compare
# the saved board with the last scripts/compare/run.sh outputs (build/compare/runs).
# Probes for libm, allocator/address-order and similar platform dependencies.
#
#   perturb-test.sh "VAR=value [VAR=value ...]" [board-stem ...]   (default: StickHub CM5_MINIMA_3 video)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

envs=${1?environment assignments}
shift
boards=("$@")
[ ${#boards[@]} -gt 0 ] || boards=(StickHub CM5_MINIMA_3 video)
R=$BUILD/compare/runs
NATIVE=${NATIVE_BIN:-$BUILD/native/core/extra/core-harness/core-harness}
export LC_ALL=C TZ=UTC KICAD_WEB_FONT_DIRS=$BUILD/fonts

for b in "${boards[@]}"; do
  w=$BUILD/perturb/$b
  rm -rf "$w"; mkdir -p "$w"
  cp "$R/$b/oracle/drc/$b".kicad_* "$w/"
  rm -f "$w/drc.json"
  export KICAD_CONFIG_HOME=$R/cfg-native-$b-fill
  # shellcheck disable=SC2086
  in_image native env $envs "$NATIVE" drc "$w/$b.kicad_pcb" "$w/drc.json" \
    --refill-zones --save-board "$w/$b.kicad_pcb" >"$w/log.txt" 2>&1 || { tail -5 "$w/log.txt"; exit 1; }
  h=$(sha256sum <"$w/$b.kicad_pcb" | cut -c1-12)
  hn=$(sha256sum <"$R/$b/native/fill/$b.kicad_pcb" | cut -c1-12)
  hw=$(sha256sum <"$R/$b/wasm/fill/$b.kicad_pcb" | cut -c1-12)
  verdict="other ($h)"
  [ "$h" = "$hw" ] && verdict="= WASM"
  [ "$h" = "$hn" ] && verdict="= native (no effect)"
  printf '%-14s [%s]: %s\n' "$b" "$envs" "$verdict"
done
