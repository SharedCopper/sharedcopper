#!/usr/bin/env bash
# Rehearse a footprint change on a scratch copy before applying it to a live board:
#   1. run the given server image (e.g. the deployed revision) on a fresh data volume, loopback only
#   2. upload the board as a new scratch board (POST /api/boards, as a user would)
#   3. the CLI (exchange-footprints.ts, this checkout's core) applies the changes through /collab
#   4. the native harness runs the same KiCad exchange code on the same board (`core-harness exchange`);
#      its result must equal the server's apart from the UUIDs KiCad gives new library items at random
#   5. KiCad 10.0.8: the before/after "KiCad 10.0" downloads load, re-save and run DRC (as filled, and
#      refilled), and the DRC reports are compared
#
#   scripts/exchange/scratch-check.sh <image> <board.kicad_pcb> <changes.json> [--options JSON]
# Output: build/exchange/scratch/ (cli/, native/, v10/, drc-*.json, summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

image=${1:?image}
board=${2:?board}
changes=${3:?changes.json}
options=
if [ "${4:-}" = --options ]; then options=$5; fi
OUT=$BUILD/exchange/scratch
rm -rf "$OUT"
mkdir -p "$OUT"
name=sharedcopper-scratch-$$
vol=$name-data
port=${PORT:-19084}
base=http://127.0.0.1:$port
summary=$OUT/summary.txt
: >"$summary"
note() { echo "$*" | tee -a "$summary"; }
cleanup() {
  docker logs "$name" >"$OUT/container.log" 2>&1 || true
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$vol" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# 1. the server
docker image inspect "$image" >/dev/null 2>&1 || DOCKER_CONFIG=$(mktemp -d) docker pull -q "$image" >/dev/null
docker volume create "$vol" >/dev/null
docker run -d --name "$name" -p "127.0.0.1:$port:8080" -v "$vol:/data" -e PUBLIC_REPOS=deny -e QUOTAS=off --health-interval=2s "$image" >/dev/null
t0=$SECONDS
until [ "$(docker inspect -f '{{.State.Health.Status}}' "$name")" = healthy ]; do
  [ $((SECONDS - t0)) -lt 240 ] || die "container not healthy"
  sleep 1
done
note "image $image: $(curl -fsS "$base/health")"
# Uploads go into an org (accounts phase 2): the test user's, "test", signed in (the CLI with their token)
signin=$(container_signin "$name")
cookie=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["cookie"])' <<<"$signin")
SHAREDCOPPER_TOKEN=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' <<<"$signin")
export SHAREDCOPPER_TOKEN

# 2. the scratch board
pro=${board%.kicad_pcb}.kicad_pro
form=(-F "pcb=@$board" -F "title=scratch (exchange rehearsal)" -F org=test)
[ -f "$pro" ] && form+=(-F "pro=@$pro")
created=$(curl -fsS -H "Cookie: $cookie" "${form[@]}" "$base/api/boards")
id=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])' <<<"$created")
page=$base$(python3 -c 'import json,sys; print(json.load(sys.stdin)["url"])' <<<"$created")
seq=$(curl -fsS -H "Cookie: $cookie" "$base/api/boards/$id" | python3 -c 'import json,sys; print(json.load(sys.stdin)["seq"])')
note "scratch board $id at seq $seq"
curl -fsS -H "Cookie: $cookie" -o "$OUT/before.kicad_pcb" "$base/api/boards/$id/download?format=native"
curl -fsS -H "Cookie: $cookie" -o "$OUT/before-v10.kicad_pcb" "$base/api/boards/$id/download?format=kicad10"
curl -fsS -H "Cookie: $cookie" -o "$OUT/compat-before.json" "$base/api/boards/$id/compat?target=10.0"

# 3. the CLI, as a collaborator (host network: the container's port is on the host's loopback)
set +e
DOCKER_EXTRA_ARGS="--network host -e SHAREDCOPPER_TOKEN" in_image playwright node "$ROOT/scripts/exchange/exchange-footprints.ts" \
  --board "$page" --core "$BUILD/wasm/kicad/extra/core-harness" --changes "$changes" \
  --name "Claude (ESP-XB2 footprint swap)" --expect-seq "$seq" --out "$OUT/cli" ${options:+--options "$options"} \
  >"$OUT/cli.log" 2>&1
cli=$?
set -e
grep -E '^\[|^\{|PROBLEM' "$OUT/cli.log" | tee -a "$summary" || true
[ "$cli" = 0 ] || note "CLI exit $cli"
curl -fsS -H "Cookie: $cookie" -o "$OUT/after.kicad_pcb" "$base/api/boards/$id/download?format=native"
curl -fsS -H "Cookie: $cookie" -o "$OUT/after-v10.kicad_pcb" "$base/api/boards/$id/download?format=kicad10"
curl -fsS -H "Cookie: $cookie" -o "$OUT/compat-after.json" "$base/api/boards/$id/compat?target=10.0"
note "compat 10.0 before: $(python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); print(r.get("ok"), r.get("lossy"), [e["feature"] for e in r.get("entries",[]) if e["bucket"]!="keep"])' "$OUT/compat-before.json")"
note "compat 10.0 after:  $(python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); print(r.get("ok"), r.get("lossy"), [e["feature"] for e in r.get("entries",[]) if e["bucket"]!="keep"])' "$OUT/compat-after.json")"

# 4. the native harness on the same board, the same libraries (unpacked from the server's bundles)
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
mkdir -p "$OUT/native/fplib" "$OUT/native/cfg/10.99"
python3 - "$FPLIB" "$OUT/native/fplib" "$changes" "$OUT/native/request.json" "$options" <<'EOF'
import json, os, sys
fplib, root, changes, request, options = sys.argv[1:6]
changes = json.load(open(changes))
for lib in {c["libId"].split(":")[0] for c in changes}:
    bundle = json.load(open(os.path.join(fplib, "libs", lib + ".json")))
    d = os.path.join(root, lib + ".pretty")
    os.makedirs(d, exist_ok=True)
    for name, text in bundle["footprints"].items():
        open(os.path.join(d, name + ".kicad_mod"), "w", encoding="utf-8", newline="").write(text)
req = {"mode": "change", "exchanges": [{"ref": c["ref"], "libId": c["libId"]} for c in changes]}
if options:
    req["options"] = json.loads(options)
json.dump(req, open(request, "w"))
EOF
for v in "$OUT/native/cfg" "$OUT/native/cfg/10.99"; do
  printf 'MaximumThreads=8\n' >"$v/kicad_advanced"
  printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
  printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
done
cp "$OUT/before.kicad_pcb" "$OUT/native/before.kicad_pcb"
[ -f "$pro" ] && cp "$pro" "$OUT/native/before.kicad_pro"
KICAD_CONFIG_HOME=$OUT/native/cfg KICAD_WEB_FONT_DIRS=$FONTS LC_ALL=C TZ=UTC in_image native \
  "$BUILD/native/core/extra/core-harness/core-harness" exchange "$OUT/native/before.kicad_pcb" "$OUT/native/fplib" \
  "$OUT/native/request.json" "$OUT/native/after.kicad_pcb" "$OUT/native/result.json" >"$OUT/native/log.txt" 2>&1 \
  || { tail -5 "$OUT/native/log.txt"; die "native exchange failed"; }
python3 - "$OUT/native/after.kicad_pcb" "$OUT/after.kicad_pcb" "$OUT/native/result.json" "$OUT/cli/result.json" <<'EOF' | tee -a "$summary"
import collections, json, re, sys
# The board files: the server's copy received each footprint as an op (protobuf), which writes the
# corners of rectangles in rotated footprints in another order (same geometry; ISSUES.md), and KiCad
# gives library items it could not match to the old footprint's random UUIDs
a = open(sys.argv[1], encoding="utf-8").read().splitlines()
b = open(sys.argv[2], encoding="utf-8").read().splitlines()
kinds = collections.Counter()
other = []
for x, y in zip(a, b):
    if x == y:
        continue
    if re.sub(r'"[0-9a-f-]{36}"', "U", x) == re.sub(r'"[0-9a-f-]{36}"', "U", y):
        kinds["UUID only"] += 1
    elif x.strip().startswith(("(start", "(end")):
        kinds["rectangle corner order"] += 1
    else:
        other.append((x.strip(), y.strip()))
print(f"native vs server board: {len(a)} vs {len(b)} lines; differing: {dict(kinds)}, other {len(other)}" + (f", e.g. {other[0]}" if other else ""))
# The footprints as each core left them right after the exchange (before any protobuf round trip)
def nouuid(d):
    if isinstance(d, dict):
        return {k: nouuid(v) for k, v in d.items() if k != "uuid"}
    if isinstance(d, list):
        return [nouuid(v) for v in d]
    return d
nat = {r["ref"]: r for r in json.load(open(sys.argv[3]))["results"]}
web = {r["ref"]: r for r in json.load(open(sys.argv[4]))["result"]["results"]}
same = sum(1 for k in web if k in nat and nat[k]["after"] == web[k]["after"])
same2 = sum(1 for k in web if k in nat and nouuid(nat[k]["after"]) == nouuid(web[k]["after"]))
print(f"native vs wasm footprints: {same}/{len(web)} identical, {same2}/{len(web)} identical apart from UUIDs")
EOF

# 5. KiCad 10.0.8: re-save and DRC, before and after, as filled and refilled
cfg=$OUT/v10/cfg
mkdir -p "$cfg/10.0"
for v in "$cfg" "$cfg/10.0"; do
  printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
  printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
done
stem=$(basename "$board" .kicad_pcb)
for which in before after; do
  d=$OUT/v10/$which
  mkdir -p "$d"
  cp "$OUT/$which-v10.kicad_pcb" "$d/$stem.kicad_pcb"
  [ -f "$pro" ] && cp "$pro" "$d/$stem.kicad_pro"
  KICAD_CONFIG_HOME=$cfg LC_ALL=C TZ=UTC in_image kicad10 kicad-cli pcb upgrade --force "$d/$stem.kicad_pcb" >"$d/upgrade.log" 2>&1 \
    || note "$which: KiCad 10.0.8 re-save failed: $(tail -2 "$d/upgrade.log")"
  KICAD_CONFIG_HOME=$cfg LC_ALL=C TZ=UTC in_image kicad10 kicad-cli pcb drc --format json --units mm --severity-all \
    -o "$OUT/drc-$which.json" "$d/$stem.kicad_pcb" >"$d/drc.log" 2>&1 || true
  KICAD_CONFIG_HOME=$cfg LC_ALL=C TZ=UTC in_image kicad10 kicad-cli pcb drc --format json --units mm --severity-all \
    --refill-zones -o "$OUT/drc-$which-refilled.json" "$d/$stem.kicad_pcb" >"$d/drc-refill.log" 2>&1 || true
  note "$which: KiCad 10.0.8 re-save $(grep -m1 -o '(version [0-9]*)' "$d/$stem.kicad_pcb")"
done
python3 - "$OUT" <<'EOF' | tee -a "$summary"
import collections, json, os, sys
out = sys.argv[1]
def items(path):
    r = json.load(open(path))
    rows = []
    for key in ("violations", "unconnected_items"):
        for v in r.get(key, []):
            what = sorted(i.get("description", "") for i in v.get("items", []))
            rows.append((v.get("severity", ""), v.get("type", ""), " | ".join(what)))
    return rows
for tag in ("", "-refilled"):
    a, b = items(f"{out}/drc-before{tag}.json"), items(f"{out}/drc-after{tag}.json")
    ca, cb = collections.Counter(a), collections.Counter(b)
    print(f"DRC{tag or ' (fills as saved)'}: before {len(a)}, after {len(b)}")
    for t in sorted({x[1] for x in a} | {x[1] for x in b}):
        na = sum(1 for x in a if x[1] == t); nb = sum(1 for x in b if x[1] == t)
        if na != nb:
            print(f"  {t}: {na} -> {nb}")
    for row, n in sorted((cb - ca).items()):
        print(f"  + {row[0]} {row[1]}: {row[2]}" + (f" (x{n})" if n > 1 else ""))
    for row, n in sorted((ca - cb).items()):
        print(f"  - {row[0]} {row[1]}: {row[2]}" + (f" (x{n})" if n > 1 else ""))
EOF
exit "$cli"
