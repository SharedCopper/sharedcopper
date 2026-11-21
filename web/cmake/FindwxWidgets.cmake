# SPDX-License-Identifier: AGPL-3.0-or-later
# KiCadWeb Find-module wrapper. KiCad asks wx-config for shared libraries (`--static=no`,
# CMakeLists.txt "See line 49 of cmake/FindwxWidgets.cmake"), but the wasm wx build is static
# only. Swap that one option, then run KiCad's own FindwxWidgets.cmake unchanged.
if( NOT EMSCRIPTEN )
    message( FATAL_ERROR "web/cmake is only for the Emscripten build" )
endif()
list( REMOVE_ITEM wxWidgets_CONFIG_OPTIONS --static=no )
list( APPEND wxWidgets_CONFIG_OPTIONS --static=yes )
include( "${KICAD_CMAKE_MODULE_PATH}/FindwxWidgets.cmake" )
