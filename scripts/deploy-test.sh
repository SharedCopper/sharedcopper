#!/usr/bin/env bash
# End-to-end test of the SharedCopper image on the build host, as it will run behind Caddy:
#   1. start the container on a fresh data volume (ALLOWED_HOSTS set), wait for the healthcheck
#   2. HTTP checks: isolation headers, precompressed core, Host guard, health
#   3. two headless browsers (app/test/deploy.mjs, Playwright image): upload the board through the
#      list page, edit it together, DRC on the server, download for KiCad 10.0 through the UI
#   4. `docker restart` (SIGTERM: snapshots), then a fresh browser: same seq, same content, same
#      download; one more edit
#   5. `docker kill` (SIGKILL: no snapshot), start again: the journal brings the last edit back
#   6. the downloaded file through KiCad 10.0.8's kicad-cli (scripts/compare/v10-check.sh)
#
#   scripts/deploy-test.sh [image] [board]   (default sharedcopper:dev, the ESP-XB2 head test copy)
# Output: build/deploy-test/ (results, screenshots, downloads, container logs, summary.txt)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

image=${1:-sharedcopper:dev}
board=${2:-$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb}
[ -f "$board" ] || die "missing $board"
# deploy.mjs imports the server's test helpers (server/test/test-org.ts)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
OUT=$BUILD/deploy-test
rm -rf "$OUT"
mkdir -p "$OUT"
name=sharedcopper-test-$$
vol=$name-data
port=${PORT:-19083}
host=app.sharedcopper.com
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

start() {
  docker start "$name" >/dev/null
  wait_healthy
}
wait_healthy() {
  local t0=$SECONDS s
  while :; do
    s=$(docker inspect -f '{{.State.Health.Status}}' "$name" 2>/dev/null || echo missing)
    [ "$s" = healthy ] && break
    [ $((SECONDS - t0)) -lt 240 ] || die "container not healthy after 240 s (status $s)"
    sleep 1
  done
  note "healthy after $((SECONDS - t0)) s"
}

docker volume create "$vol" >/dev/null
# --health-interval: the image says 30 s; poll faster here so restarts are measured, not waited for
docker create --name "$name" -p "127.0.0.1:$port:8080" -v "$vol:/data" \
  -e ALLOWED_HOSTS=$host -e PUBLIC_REPOS=deny -e QUOTAS=off --health-interval=2s "$image" >/dev/null
note "image $(docker image inspect -f '{{.Id}}' "$image") ($image)"
start

# ---- HTTP checks
h() { curl -s -o /dev/null -D - "$@" | tr -d '\r'; }
hdr=$(h -H "Accept-Encoding: br, gzip" "$base/core/kicad-web-core.wasm")
echo "$hdr" >"$OUT/headers-wasm.txt"
grep -qi '^content-encoding: br' <<<"$hdr" || die "wasm not served brotli-compressed"
for x in 'cross-origin-opener-policy: same-origin' 'cross-origin-embedder-policy: require-corp' 'cross-origin-resource-policy: same-origin'; do
  grep -qi "^$x" <<<"$hdr" || die "missing header: $x"
done
note "core: $(grep -i '^content-length' <<<"$hdr") (brotli), COOP/COEP/CORP present"
# Assign Footprints' footprint info, made when the image was built (server/scripts/fp-info.mjs)
hdr=$(h -H "Accept-Encoding: br, gzip" "$base/fplib/fp-info.json")
grep -qi '^content-encoding: br' <<<"$hdr" || die "fplib/fp-info.json not served brotli-compressed"
fpinfo=$(curl -s "$base/fplib/fp-info.json" | python3 -c 'import json,sys; j=json.load(sys.stdin); print(len(j["footprints"]), sum(1 for r in j["footprints"] if r[4] > 0))')
[ "${fpinfo%% *}" -gt 10000 ] || die "fplib/fp-info.json has ${fpinfo%% *} footprints"
note "fp-info.json: $(grep -i '^content-length' <<<"$hdr") (brotli), footprints and those with numbered pads: $fpinfo"
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
[ "$(code -H "Host: evil.example" "$base/")" = 421 ] || die "Host guard did not refuse evil.example"
[ "$(code -H "Host: $host" "$base/")" = 200 ] || die "allowed host refused"
note "Host guard: evil.example -> 421, $host -> 200"
note "health: $(curl -s "$base/health")"
# Uploads go into an org (accounts phase 2): the test user's, "test", signed in (private repos: no request is
# answered signed out)
signin=$(container_signin "$name")
cookie=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["cookie"])' <<<"$signin")

pw() { DOCKER_EXTRA_ARGS="--network host" in_image playwright node "$ROOT/app/test/deploy.mjs" --base "$base" --cookie "$cookie" --out "$OUT" "$@"; }

# ---- edit
pw --phase edit --board "$board" | tee -a "$summary"
id=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["id"])' "$OUT/state.json")

# ---- graceful restart: snapshot written at SIGTERM
t0=$SECONDS
docker restart -t 30 "$name" >/dev/null
wait_healthy
note "docker restart: $((SECONDS - t0)) s; data: $(docker run --rm -v "$vol:/data" "$image" ls /data/boards/$id | tr '\n' ' ')"
pw --phase verify | tee -a "$summary"

# ---- crash: SIGKILL right after the edit; the journal must bring it back
read -r seq hash < <(python3 -c 'import json,sys; s=json.load(open(sys.argv[1]))["crash"]; print(s["seq"], s["hash"])' "$OUT/state.json")
docker kill -s KILL "$name" >/dev/null
start
got=$(curl -s -H "Host: $host" -H "Cookie: $cookie" "$base/api/boards/$id/download?format=native" | sha256sum | cut -c1-64)
gotseq=$(curl -s -H "Cookie: $cookie" "$base/api/boards/$id" | python3 -c 'import json,sys; print(json.load(sys.stdin)["seq"])')
if [ "$got" = "$hash" ] && [ "$gotseq" = "$seq" ]; then
  note "SIGKILL + start: seq $gotseq and content identical (journal replay)"
else
  note "SIGKILL + start: MISMATCH (seq $gotseq vs $seq, ${got:0:16} vs ${hash:0:16})"
  exit 1
fi

# ---- the KiCad 10.0 download in KiCad 10.0.8
bash "$ROOT/scripts/compare/v10-check.sh" --original "$board" "$OUT/download-1.kicad_pcb" | tee -a "$summary"
cp "$BUILD/v10-check/deploy-test-download-1/diff.txt" "$OUT/v10-diff.txt" 2>/dev/null || true
note "diff vs the original (both re-saved by KiCad 10.0.8):"
head -40 "$OUT/v10-diff.txt" | tee -a "$summary"

# ---- another tool's board, converted by the image's server (KiCad's importer test data)
eagle=$BUILD/src/kicad/qa/data/pcbnew/plugins/eagle/test_eagle_23016/test_eagle.brd
r=$(curl -s -w '\n%{http_code}' -H "Cookie: $cookie" -F "files=@$eagle" -F 'paths=["test_eagle.brd"]' -F org=test "$base/api/convert")
[ "${r##*$'\n'}" = 201 ] || die "POST /api/convert: $r"
note "convert (Eagle): $(python3 -c 'import json,sys; j=json.loads(sys.argv[1]); print(j["name"], j["report"]["source_format"], j["report"]["statistics"])' "${r%$'\n'*}")"
note "deploy test passed"
