#!/usr/bin/env bash
# Run a command once per line of a TSV, several at a time: the export smokes' wasm jobs (scripts/pcb-exports/smoke.sh,
# scripts/sch-exports/smoke.sh; one after another they took 17 and 5 minutes). A line's tab-separated fields are the
# command's last arguments, and its last field is the job's output directory <dir>. Each job gets its own copy of <cfg>
# as KICAD_CONFIG_HOME (<dir>.cfg: KiCad writes its settings there as it runs), its stderr in <dir>.stderr and its exit
# code in <dir>.rc. Exits 0 once every job has run; the caller reads the .rc files.
#
#   parallel-jobs.sh <jobs.tsv> <cfg> <at once> <command...>
set -euo pipefail

if [ "$1" = --one ]; then # --one <cfg> <command...> <line>
  cfg=$2
  shift 2
  line=${*: -1}
  set -- "${@:1:$#-1}"
  IFS=$'\t' read -r -a fields <<<"$line"
  dir=${fields[-1]}
  rm -rf "$dir.cfg"
  cp -a "$cfg" "$dir.cfg"
  set +e
  KICAD_CONFIG_HOME=$dir.cfg "$@" "${fields[@]}" >/dev/null 2>"$dir.stderr"
  echo $? >"$dir.rc"
  exit 0
fi

jobs=$1 cfg=$2 at_once=$3
shift 3
[ -d "$cfg" ] || { echo "parallel-jobs.sh: no settings directory $cfg" >&2; exit 2; }
grep -v '^$' "$jobs" | xargs -d '\n' -P "$at_once" -n 1 bash "$0" --one "$cfg" "$@"
