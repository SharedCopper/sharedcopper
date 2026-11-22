#!/usr/bin/env bash
# Debug helper (native image): show where the native harness binds sin/cos/atan2/sincos/hypot
# when run with LD_PRELOAD=$1.
LD_PRELOAD=$1 LD_DEBUG=bindings KICAD_CONFIG_HOME=/tmp/cfg \
  "$ROOT/build/native/core/extra/core-harness/core-harness" selfcheck 2>&1 |
  grep -E "binding file .*core-harness .*symbol .(sin|cos|atan2|sincos|hypot|atan|pow)'" | head -10
