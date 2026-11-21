# SPDX-License-Identifier: AGPL-3.0-or-later
# Injected into KiCad's top-level project with CMAKE_PROJECT_INCLUDE (scripts/wasm/kicad.sh).
#
# Emscripten's CMake platform reports shared-library support (wasm side modules), so KiCad's
# SHARED/MODULE targets (kicommon, gal, kiapi, the kifaces) would be built as side modules.
# The web core is one statically linked module: with shared libraries reported unsupported,
# CMake builds those targets as static archives instead (with a warning per target), and no
# KiCad CMake file needs patching for it (this replaces recipe patch P04).
set_property( GLOBAL PROPERTY TARGET_SUPPORTS_SHARED_LIBS FALSE )
