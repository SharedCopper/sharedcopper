#!/usr/bin/env bash
# WebGPU availability in the headless test browser (scripts/webgpu/probe.mjs).
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
in_image playwright node "$ROOT/scripts/webgpu/probe.mjs"
