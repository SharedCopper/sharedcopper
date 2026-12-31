#!/usr/bin/env bash
# The autoroutes' queue against real memory (server/test/route-memory-test.ts), in a container with 2 GiB and no swap, as
# an ordinary user, like the live server's. Only that container runs out of memory.
#
#   scripts/route-memory-test.sh
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

log "the route queue in a container with 2 GiB"
DOCKER_EXTRA_ARGS="--memory 2g --memory-swap 2g" in_image playwright node server/test/route-memory-test.ts
