#!/usr/bin/env bash
# Run a command once per line of a TSV, several at a time: the export smokes' wasm jobs (scripts/pcb-exports/smoke.sh,
# scripts/sch-exports/smoke.sh; one after another they took 17 and 5 minutes). A line's tab-separated fields are the
# command's last arguments, and its last field is the job's output directory <dir>. Each job gets its own copy of <cfg>
# as KICAD_CONFIG_HOME (<dir>.cfg: KiCad writes its settings there as it runs), its own TMPDIR (<dir>.tmp: the core
# writes each export into a temp folder numbered per process, and the wasm harness writes the real /tmp, so jobs side by
# side would share sharedcopper-pcb-export-1), its stderr in <dir>.stderr and its exit code in <dir>.rc. Exits 0 once
# every job has run; the caller reads the .rc files.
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
  rm -rf "$dir.cfg" "$dir.tmp"
  cp -a "$cfg" "$dir.cfg"
  mkdir "$dir.tmp"
  set +e
  KICAD_CONFIG_HOME=$dir.cfg TMPDIR=$dir.tmp "$@" "${fields[@]}" >/dev/null 2>"$dir.stderr"
  echo $? >"$dir.rc"
  rm -rf "$dir.tmp"
  exit 0
fi

jobs=$1 cfg=$2 at_once=$3
shift 3
[ -d "$cfg" ] || { echo "parallel-jobs.sh: no settings directory $cfg" >&2; exit 2; }
grep -v '^$' "$jobs" | xargs -d '\n' -P "$at_once" -n 1 bash "$0" --one "$cfg" "$@"
