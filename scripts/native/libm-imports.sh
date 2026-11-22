#!/usr/bin/env bash
# Debug helper (native image): libm functions the native core-harness imports from glibc.
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
bin=$BUILD/native/core/extra/core-harness/core-harness
comm -12 <(nm -D --undefined-only "$bin" | awk '{print $2}' | sed 's/@.*//' | sort -u) \
         <(nm -D --defined-only /lib/x86_64-linux-gnu/libm.so.6 | awk '{print $3}' | sed 's/@.*//' | sort -u)
