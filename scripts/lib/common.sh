# Shared paths and helpers for the build scripts. Source it; don't run it.
#
# Layout (all git-ignored):
#   build/src/kicad        pinned KiCad + patches/kicad (scripts/fetch-kicad.sh)
#   build/src/<dep>        extracted dependency sources
#   build/host/            host tools (protoc, lemon)
#   build/wasm/sysroot     wasm32 install prefix for every dependency
#   build/wasm/obj/<dep>   dependency build trees
#   build/wasm/stamps/     one file per finished dependency (its recipe hash)
#   build/wasm/kicad       KiCad CMake build tree (wasm)
#   build/logs/            per-step logs and timings.log
#   .cache/downloads       verified tarballs
#   .cache/emcache-<ver>, .cache/home
# Outside the checkout, shared by every checkout of this repo on the host (so a fresh tree compiles warm):
#   $SHARED_CACHE/ccache   ccache for the native and wasm builds run with in_image (CCACHE_BASEDIR=$ROOT: paths
#                          in the tree hash relative to it; the builds map $ROOT out of __FILE__ with
#                          -ffile-prefix-map, so a hit from another tree is the same object). Size: CCACHE_MAXSIZE.
#   $SHARED_CACHE/oracle   the kicad-cli oracles, one install per KiCad series and recipe (scripts/build-native.sh)
# (in_image mounts $SHARED_CACHE at the same path.)

ROOT=${ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}
BUILD=$ROOT/build
CACHE=$ROOT/.cache
LOGS=$BUILD/logs
JOBS=${JOBS:-$(nproc)}
SHARED_CACHE=${SHAREDCOPPER_SHARED_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/sharedcopper}
CCACHE_SHARED_MAXSIZE=20G

EMSDK_VERSION=6.0.13

log() { printf '\n=== [%s] %s\n' "$(date -u +%H:%M:%SZ)" "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# Docker image tag: name + hash of its Dockerfile, so editing a Dockerfile makes a new image.
image_tag() {
  local name=$1
  local h
  h=$(sha256sum "$ROOT/docker/$name.Dockerfile" | cut -c1-12)
  printf 'sharedcopper-%s:%s' "$name" "$h"
}

ensure_image() {
  local name=$1 tag
  tag=$(image_tag "$name")
  if ! docker image inspect "$tag" >/dev/null 2>&1; then
    log "building image $tag"
    docker build --pull=false -t "$tag" -f "$ROOT/docker/$name.Dockerfile" "$ROOT/docker" >&2
  fi
  printf '%s' "$tag"
}

# Run a command inside one of our images, as the calling user, with the repo mounted at the
# same absolute path (so CMake caches and compile_commands paths stay valid on the host).
in_image() {
  local name=$1 tag
  shift
  tag=$(ensure_image "$name")
  mkdir -p "$CACHE/home" "$SHARED_CACHE/ccache" "$CACHE/emcache-$EMSDK_VERSION" "$LOGS"
  docker run --rm --init \
    -u "$(id -u):$(id -g)" \
    -v "$ROOT:$ROOT" -w "$ROOT" \
    -v "$SHARED_CACHE:$SHARED_CACHE" \
    -e ROOT="$ROOT" -e JOBS="$JOBS" -e HOME="$CACHE/home" -e FORCE -e KEEP_GOING \
    -e KICAD_CONFIG_HOME -e KICAD_WEB_FONT_DIRS -e LC_ALL -e TZ -e ORACLE_INSTALL_PREFIX \
    -e CCACHE_DIR="$SHARED_CACHE/ccache" -e CCACHE_MAXSIZE="$CCACHE_SHARED_MAXSIZE" -e CCACHE_BASEDIR="$ROOT" \
    -e CCACHE_SLOPPINESS=pch_defines,time_macros,include_file_mtime,include_file_ctime \
    ${DOCKER_EXTRA_ARGS:-} \
    "$tag" env EM_CACHE="$CACHE/emcache-$EMSDK_VERSION" nice -n 10 "$@"
  # (EM_CACHE is set after the image's entrypoint: the emsdk image's entrypoint sources
  # emsdk_env.sh, which clears an EM_CACHE passed with `docker run -e`.)
}

# Run "$@", appending wall time to build/logs/timings.log under the given label.
timed() {
  local label=$1 start status
  shift
  mkdir -p "$LOGS"
  start=$(date +%s)
  set +e
  "$@"
  status=$?
  set -e
  printf '%s\t%s\t%ss\texit=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$label" "$(( $(date +%s) - start ))" "$status" >>"$LOGS/timings.log"
  return "$status"
}

# The test user Test (login "test": the org "test", which the image tests upload into) on the running service
# container $1, signed in: prints {"cookie": "<Cookie header>", "token": "scp_..."}. server/src/admin.ts makes the
# user; server/test/session.ts (copied in: the image has no tests) makes the session and the token as the other
# tests' sign-ins are made (no test route on the server).
container_signin() {
  local name=$1 user
  user=$(docker exec "$name" node server/src/admin.ts user add --email test@example.com --name Test --login test |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["user"])')
  docker exec -u root "$name" mkdir -p /app/server/test
  docker cp "$ROOT/server/test/session.ts" "$name:/app/server/test/session.ts" >&2
  docker exec "$name" node server/test/session.ts --data /data --user "$user"
}

# A board file's text to compare with another program's save of it: without the ids, and without an outline's last point
# where it repeats the first. We keep that point, as the file has it; KiCad drops it when it turns a footprint's shape.
board_text() {
  grep -v '(uuid ' "$1" | perl -0pe 's/\(pts(\s+)(\(xy [^()]*\))((?:\s+\(xy [^()]*\))+?)\s+\2(?=\s*\))/(pts$1$2$3/g'
}
