#!/bin/bash
# SHELL/CONFIG_SHELL wrapper for autoconf builds: when configure runs `$SHELL .../config.sub`,
# use the system's current config.sub (knows wasm32-unknown-emscripten) instead of the older
# copies bundled with wx and its PCRE. Everything else goes to bash unchanged.
# Idea from PCBJam (scripts/config/config-sub-wrapper.sh, GPL-3.0).
if [[ "${1:-}" == *config.sub ]]; then
  exec /bin/bash /usr/share/misc/config.sub "${@:2}"
fi
exec /bin/bash "$@"
