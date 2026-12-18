#!/usr/bin/env bash
# Fetch the KiCad commit pinned in kicad.lock into build/src/kicad and apply our patch series
# (patches/kicad/*.patch, in name order) as commits on branch `web`.
#
# Idempotent: if the checkout already holds exactly this commit + these patches and is clean,
# it does nothing (so build trees keep their timestamps and rebuild incrementally). A changed, new
# or dropped patch re-applies the series from there on: the files only earlier patches touch keep
# their timestamps. A change to kicad.lock resets the branch to the pinned commit.
#
#   scripts/fetch-kicad.sh [dest]        (default dest: build/src/kicad)
#   KICAD_NO_PATCHES=1 scripts/fetch-kicad.sh build/src/kicad-pristine
#   KICAD_ONLY_PATCHES='0020-*' scripts/fetch-kicad.sh build/src/kicad-oracle-0020
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
# shellcheck source=../kicad.lock
. "$ROOT/kicad.lock"

SRC=${1:-$BUILD/src/kicad}
shopt -s nullglob
patches=("$ROOT"/patches/kicad/*.patch)
shopt -u nullglob
# KICAD_NO_PATCHES=1: the pristine upstream commit (the native kicad-cli oracle is built from it).
[ -z "${KICAD_NO_PATCHES:-}" ] || patches=()
# KICAD_ONLY_PATCHES='<glob>': apply just the matching patches (e.g. an oracle with one fix).
if [ -n "${KICAD_ONLY_PATCHES:-}" ]; then
  keep=()
  for p in "${patches[@]}"; do
    # shellcheck disable=SC2053
    [[ $(basename "$p") == $KICAD_ONLY_PATCHES ]] && keep+=("$p")
  done
  patches=("${keep[@]}")
fi

want=$( { echo "$KICAD_COMMIT"; for p in "${patches[@]}"; do sha256sum <"$p"; done; } | sha256sum | cut -c1-16)
# KICAD_SERIES_ONLY=1: print the series' hash and stop (scripts/build-native.sh keys the shared oracles on it)
[ -z "${KICAD_SERIES_ONLY:-}" ] || { echo "$want"; exit 0; }
stamp=$SRC/.git/sharedcopper-series
# One line per applied patch: its sha256 and the commit it became
applied=$SRC/.git/sharedcopper-applied

g() { git -C "$SRC" -c user.name=SharedCopper -c user.email=build@sharedcopper.invalid "$@"; }

# KiCad's build writes some generated headers into the source tree (markdown help as C strings,
# eeschema's *_help_md.h). They are not a local edit: keep them from marking the tree dirty, which
# would reset and clean it (and rebuild everything) on the next run.
exclude_generated() {
  [ -d "$SRC/.git" ] || return 0
  mkdir -p "$SRC/.git/info"
  grep -qxF '*_md.h' "$SRC/.git/info/exclude" 2>/dev/null || echo '*_md.h' >>"$SRC/.git/info/exclude"
}
exclude_generated

if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$want" ] &&
   [ -z "$(g status --porcelain --untracked-files=normal)" ]; then
  log "KiCad source up to date ($SRC, series $want)"
  exit 0
fi

mkdir -p "$SRC"
[ -d "$SRC/.git" ] || git init -q "$SRC"
exclude_generated
if g remote get-url origin >/dev/null 2>&1; then
  g remote set-url origin "$KICAD_REPO"
else
  g remote add origin "$KICAD_REPO"
fi

if ! g cat-file -e "$KICAD_COMMIT^{commit}" 2>/dev/null; then
  log "fetching $KICAD_COMMIT from $KICAD_REPO"
  g fetch -q --depth 1 origin "$KICAD_COMMIT"
fi

# The patches already on the branch, in order: the series goes on from the last of them
kept=0
base=$KICAD_COMMIT
lines=()
if [ -f "$applied" ] && [ "$(head -1 "$applied")" = "$KICAD_COMMIT" ]; then
  while read -r sum commit; do
    [ "$kept" -lt "${#patches[@]}" ] || break
    [ "$sum" = "$(sha256sum <"${patches[$kept]}" | cut -d' ' -f1)" ] || break
    g cat-file -e "$commit^{commit}" 2>/dev/null || break
    base=$commit
    lines+=("$sum $commit")
    kept=$((kept + 1))
  done < <(tail -n +2 "$applied")
fi

log "setting branch web to ${base:0:12} (the pinned commit and $kept patch(es)) and applying $((${#patches[@]} - kept))"
g am --abort >/dev/null 2>&1 || true
g checkout -q -f -B web "$base"
# Only this generated checkout is cleaned; nothing else lives in it. (What the build wrote into it stays while the
# branch is continued.)
if [ "$kept" -gt 0 ]; then g clean -q -fd; else g clean -q -fdx; fi
rm -f "$stamp"
printf '%s\n' "$KICAD_COMMIT" ${lines[@]+"${lines[@]}"} >"$applied"

for p in "${patches[@]:$kept}"; do
  echo "  applying $(basename "$p")"
  if ! g am -q --keep-cr --committer-date-is-author-date "$p"; then
    g am --abort || true
    die "patch $(basename "$p") does not apply to ${KICAD_COMMIT:0:12}"
  fi
  echo "$(sha256sum <"$p" | cut -d' ' -f1) $(g rev-parse HEAD)" >>"$applied"
done

echo "$want" >"$stamp"
log "KiCad ready: $(g log -1 --format='%h %s')"
