#!/usr/bin/env bash
# The image's autorouter (plans/autoroute.md): start the image, check /healthz names the router and
# the JRE runs, then route a board through it with the CLI (--server).
#   scripts/autoroute/image-check.sh [image] [board]   (default sharedcopper:dev, the ESP-XB2 head copy)
# Output: build/autoroute/image/
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
image=${1:-sharedcopper:dev}
board=${2:-$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb}
OUT=$BUILD/autoroute/image
rm -rf "$OUT"
mkdir -p "$OUT"
name=sharedcopper-route-$$
port=${PORT:-19084}
docker run -d --name "$name" -p "127.0.0.1:$port:8080" "$image" >/dev/null
trap 'docker logs "$name" >"$OUT/container.log" 2>&1; docker rm -f "$name" >/dev/null' EXIT
for _ in $(seq 1 120); do curl -fsS "http://127.0.0.1:$port/healthz" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS "http://127.0.0.1:$port/healthz" | tee "$OUT/healthz.json" | grep -q '"autoroute":"Freerouting ' || die "healthz names no router"
docker exec "$name" /opt/java/openjdk/bin/java -version 2>&1 | tee "$OUT/java.txt"
# The CLI needs only Node: run it in the autoroute test image, on the host network
DOCKER_EXTRA_ARGS="--network host" in_image autoroute node "$ROOT/scripts/autoroute/route.ts" "$board" \
  --out "$OUT/routed.kicad_pcb" --server "http://127.0.0.1:$port" --passes 2 --time-limit 120 \
  --result "$OUT/result.json" 2>&1 | tee "$OUT/cli.log"
grep -c "(segment" "$OUT/routed.kicad_pcb"
