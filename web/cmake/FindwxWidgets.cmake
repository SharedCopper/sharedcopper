# SPDX-License-Identifier: AGPL-3.0-or-later
# SharedCopper Find-module wrapper. KiCad asks wx-config for shared libraries (`--static=no`,
# CMakeLists.txt "See line 49 of cmake/FindwxWidgets.cmake"), but the wasm wx build is static
# only. Swap that one option, then run KiCad's own FindwxWidgets.cmake unchanged.
if( NOT EMSCRIPTEN )
    message( FATAL_ERROR "web/cmake is only for the Emscripten build" )
endif()
list( REMOVE_ITEM wxWidgets_CONFIG_OPTIONS --static=no )
list( APPEND wxWidgets_CONFIG_OPTIONS --static=yes )
include( "${KICAD_CMAKE_MODULE_PATH}/FindwxWidgets.cmake" )

# The core never opens a window: link copies of wx's GUI archives with their GUI functions gutted
# (web/wx-headless/gut.py), so what only they use is left out of the module.
set( _headless_dir "${CMAKE_BINARY_DIR}/wx-headless" )
set( _gui_archives ${wxWidgets_LIBRARIES} )
list( FILTER _gui_archives INCLUDE REGEX "/libwx_wasmu_[a-z]+-[0-9.]+\\.a$" )
if( NOT _gui_archives )
    message( FATAL_ERROR "web/cmake: no libwx_wasmu_*.a in wxWidgets_LIBRARIES: ${wxWidgets_LIBRARIES}" )
endif()
get_filename_component( _emscripten_dir "${CMAKE_C_COMPILER}" DIRECTORY )
execute_process(
    COMMAND python3 "${KICAD_WEB_LAYER}/wx-headless/gut.py" "${KICAD_WEB_LAYER}/wx-headless/members.txt"
            "${_emscripten_dir}/../bin/llvm-cxxfilt" "${_emscripten_dir}/../bin/llvm-ar" "${_headless_dir}"
            ${_gui_archives}
    RESULT_VARIABLE _gut_result
    )
if( _gut_result )
    message( FATAL_ERROR "web/wx-headless/gut.py failed: ${_gut_result}" )
endif()
list( TRANSFORM wxWidgets_LIBRARIES REPLACE "^.*/(libwx_wasmu_[a-z]+-[0-9.]+\\.a)$" "${_headless_dir}/\\1" )
