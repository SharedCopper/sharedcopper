#!/usr/bin/env bash
# B3b, SharedCopper as a git remote (plans/parity.md B3; docs/build/b3b-results.md):
#  - git (server/test/git-test.ts: a server of this checkout, the git command line, live collaborators
#    over the WebSocket): clone, pull after live edits, named versions, an import's commit, a pushed
#    schematic change, a library push, the same SHAs after a restart and from scratch, non-fast-forward
#    and racing pushes, files outside the project (B3d: README.md, firmware/) and refused files; the
#    renders and README.md SharedCopper keeps (PCB front/back, its 3D views, root sheet; the 3D views fetch
#    KiCad's 3D models from gitlab.com: models.lock)
#  - overlay (server/test/git-overlay-test.ts, no core: a fake project behind the same bridge): B3d's
#    tree overlay, opaque-only and mixed pushes, the README's section, renders without churn, and
#    mirrors (opaque commits fast-forwarded or merged, a dated branch for project conflicts)
#  - access (server/test/access-test.ts: accounts phase 2's permissions on a real server: who reads, writes,
#    administers, fetches, pushes and joins on the WebSocket; public repos, their cache headers and the edge
#    purge against a fake Cloudflare API)
#  - kicad (KiCad 10.0.8's kicad-cli, docker/kicad10.Dockerfile, on the test's last clone): `sch erc`
#    and `pcb drc` run on the cloned project
#
#   scripts/git-test.sh [overlay] [git] [access] [kicad]     (default: all four; kicad needs git's clone)
# Needs the ESP-XB2 fixture in .cache/testboards/esp-xb2-import (live/ and new/; not in git) and the
# wasm core in build/wasm/kicad/extra/core-harness (a build, or scripts/core-image.sh).
# Output: build/git-test/ (results.json, git.log, server.log, the clones; kicad/: ERC and DRC reports)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

fixture=${GIT_FIXTURE:-$ROOT/.cache/testboards/esp-xb2-import}
[ -d "$fixture/live" ] && [ -d "$fixture/new" ] || die "missing the fixture $fixture (live/ and new/)"
core=$BUILD/wasm/kicad/extra/core-harness
[ -f "$core/kicad-web-core.wasm" ] || die "missing the wasm core in $core"
steps=("$@")
[ ${#steps[@]} -gt 0 ] || steps=(overlay git access kicad)
OUT=$BUILD/git-test
mkdir -p "$OUT"

(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

status=0
for step in "${steps[@]}"; do
  case $step in
    overlay)
      log "git overlay test (B3d)"
      in_image playwright node "$ROOT/server/test/git-overlay-test.ts" --out "$OUT/overlay" || status=1
      ;;
    git)
      rm -rf "$OUT/git"
      log "git remote test"
      in_image playwright node "$ROOT/server/test/git-test.ts" --core "$core" --fonts "$FONTS" \
        --fixture "$fixture" --out "$OUT/git" || status=1
      ;;
    access)
      rm -rf "$OUT/access"
      log "access test (permissions, public repos, edge purge)"
      in_image playwright node "$ROOT/server/test/access-test.ts" --core "$core" --fonts "$FONTS" \
        --fixture "$fixture" --out "$OUT/access" || status=1
      ;;
    kicad)
      clone=$OUT/git/clone-final
      [ -f "$clone/esp-xb2-head.kicad_pro" ] || die "no clone in $clone (run the git step first)"
      rm -rf "$OUT/kicad"
      mkdir -p "$OUT/kicad/cfg/10.0"
      for v in "$OUT/kicad/cfg" "$OUT/kicad/cfg/10.0"; do
        printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
        printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
      done
      # A copy: kicad-cli may write next to the files (backups, .kicad_prl)
      cp -r "$clone" "$OUT/kicad/project"
      rm -rf "$OUT/kicad/project/.git"
      kicad10() { KICAD_CONFIG_HOME=$OUT/kicad/cfg LC_ALL=C TZ=UTC in_image kicad10 "$@"; }
      log "$(kicad10 kicad-cli version 2>/dev/null | tail -1)"
      p=$OUT/kicad/project
      erc=0
      kicad10 kicad-cli sch erc --format json --severity-all -o "$OUT/kicad/erc.json" "$p/esp-xb2-head.kicad_sch" \
        >"$OUT/kicad/erc.log" 2>&1 || erc=$?
      drc=0
      kicad10 kicad-cli pcb drc --format json --units mm --severity-all -o "$OUT/kicad/drc.json" "$p/esp-xb2-head.kicad_pcb" \
        >"$OUT/kicad/drc.log" 2>&1 || drc=$?
      python3 - "$OUT/kicad" "$erc" "$drc" <<'PY' | tee "$OUT/kicad/summary.txt" || status=1
import json, sys
d, erc, drc = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
ok = True
try:
    e = json.load(open(f"{d}/erc.json"))
    n = sum(len(s.get("violations", [])) for s in e.get("sheets", []))
    print(f"sch erc: exit {erc}, {n} violations on {len(e.get('sheets', []))} sheet(s), KiCad {e.get('kicad_version')}")
except Exception as x:
    ok = False
    print(f"sch erc: exit {erc}, no report ({x})")
try:
    r = json.load(open(f"{d}/drc.json"))
    print(f"pcb drc: exit {drc}, {len(r.get('violations', []))} violations, {len(r.get('unconnected_items', []))} unconnected, KiCad {r.get('kicad_version')}")
except Exception as x:
    ok = False
    print(f"pcb drc: exit {drc}, no report ({x})")
sys.exit(0 if ok and erc == 0 and drc == 0 else 1)
PY
      ;;
    *) die "unknown step $step (overlay, git, access, kicad)" ;;
  esac
done
exit "$status"
