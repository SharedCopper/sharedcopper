#!/usr/bin/env bash
# The git remote (B3b) in the service image: a container with a fresh volume, the ESP-XB2 fixture's
# project uploaded, cloned with the host's git, a value changed and pushed (imported by the container's
# pre-receive hook as the image's non-root user), then cloned again: the push is the tip.
#
#   scripts/git-image-test.sh <image>     (e.g. sharedcopper:b3b, from `docker build -t sharedcopper:b3b .`)
# Output: build/git-image-test/ (the clones, the container's log, summary.txt)
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

image=${1:?usage: git-image-test.sh <image>}
fixture=${GIT_FIXTURE:-$ROOT/.cache/testboards/esp-xb2-import}/live
[ -f "$fixture/esp-xb2-head.kicad_pro" ] || die "missing the fixture $fixture"
OUT=$BUILD/git-image-test
rm -rf "$OUT"
mkdir -p "$OUT"
port=${GIT_IMAGE_PORT:-8795}
name=sharedcopper-git-image-test-$$
docker run -d --name "$name" -p "127.0.0.1:$port:8080" -v "$name:/data" -e PUBLIC_REPOS=deny -e QUOTAS=off -e AI=off "$image" >/dev/null
cleanup() {
  docker logs "$name" >"$OUT/container.log" 2>&1 || true
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$name" >/dev/null 2>&1 || true
}
trap cleanup EXIT
base=http://127.0.0.1:$port
for _ in $(seq 120); do curl -fsS "$base/health" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS "$base/health" >/dev/null || die "the container did not get healthy"
# Uploads go into an org (accounts phase 2): the test user's, "test", signed in; git sends their token
signin=$(container_signin "$name")
cookie=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["cookie"])' <<<"$signin")
basic=$(python3 -c 'import base64,json,sys; print(base64.b64encode(("git:" + json.load(sys.stdin)["token"]).encode()).decode())' <<<"$signin")

python3 - "$fixture" "$OUT/project.zip" <<'PY'
import os, sys, zipfile
src, dst = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as z:
    for d, _, files in os.walk(src):
        for f in files:
            p = os.path.join(d, f)
            z.write(p, os.path.relpath(p, src))
PY
created=$(curl -fsS -H "Cookie: $cookie" "$base/api/projects" -F "zip=@$OUT/project.zip" -F org=test)
id=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])' <<<"$created")
remote=$base$(python3 -c 'import json,sys; print(json.load(sys.stdin)["gitUrl"])' <<<"$created")
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0
g() { git -c user.name=Image -c user.email=image@example.com -c "http.extraHeader=Authorization: Basic $basic" "$@"; }
g clone -q "$remote" "$OUT/clone"
sch=$OUT/clone/esp-xb2-head.kicad_sch
python3 - "$sch" <<'PY'
import sys
p = sys.argv[1]
t = open(p, encoding="utf-8").read()
i = t.index('(property "Value" "', t.index("\n\t(symbol\n\t\t(lib_id "))
j = t.index('"', i + 19)
open(p, "w", encoding="utf-8").write(t[: i + 19] + "IMAGE-PUSH" + t[j:])
PY
g -C "$OUT/clone" commit -qam "A value from the image test"
g -C "$OUT/clone" push 2>"$OUT/push.txt"
pushed=$(g -C "$OUT/clone" rev-parse HEAD)
g clone -q "$remote" "$OUT/clone2"
tip=$(g -C "$OUT/clone2" rev-parse HEAD)
summary=$(curl -fsS -H "Cookie: $cookie" "$base/api/projects/$id/schematic/history?limit=1" | python3 -c 'import json,sys; v=json.load(sys.stdin)["versions"][0]; print(v["author"], "|", v["summary"])')
{
  echo "push: $(tr '\n' ' ' <"$OUT/push.txt")"
  echo "pushed $pushed, tip of a new clone $tip"
  echo "schematic history: $summary"
} | tee "$OUT/summary.txt"
grep -q "SharedCopper: imported" "$OUT/push.txt" && [ "$pushed" = "$tip" ] && [[ $summary == "Image | Update files (git push ${pushed:0:12})"* ]] \
  || die "the push was not imported as expected (see $OUT)"
echo "ok: the image's git remote clones, takes a push and imports it"
