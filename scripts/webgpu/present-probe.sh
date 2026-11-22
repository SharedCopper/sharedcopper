#!/usr/bin/env bash
# Can a Worker present WebGPU frames to a canvas in the headless test browser (present-probe.mjs)?
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
in_image playwright node "$ROOT/scripts/webgpu/present-probe.mjs"
