# SPDX-License-Identifier: AGPL-3.0-or-later
# SharedCopper Find-module override. There is no system font configuration in a browser.
# - KiCad's own font lookup is replaced by web/font/fontconfig_web.cpp (patch 0005).
# - web/include/fontconfig/fontconfig.h declares the Fontconfig subset KiCad sources mention,
#   and web/stubs/fontconfig_stub.c (built into the sysroot as libfontconfig.a) implements the
#   few functions thirdparty/nanosvg calls, as "no fonts".
if( NOT EMSCRIPTEN )
    message( FATAL_ERROR "web/cmake is only for the Emscripten build" )
endif()
find_library( Fontconfig_LIBRARY NAMES fontconfig REQUIRED )
set( Fontconfig_FOUND TRUE )
set( FONTCONFIG_FOUND TRUE )
set( Fontconfig_VERSION "2.15.0" )
set( Fontconfig_INCLUDE_DIR "${CMAKE_CURRENT_LIST_DIR}/../include" )
set( Fontconfig_INCLUDE_DIRS "${Fontconfig_INCLUDE_DIR}" )
set( Fontconfig_LIBRARIES "${Fontconfig_LIBRARY}" )
if( NOT TARGET Fontconfig::Fontconfig )
    add_library( Fontconfig::Fontconfig UNKNOWN IMPORTED )
    set_target_properties( Fontconfig::Fontconfig PROPERTIES
        IMPORTED_LOCATION "${Fontconfig_LIBRARY}"
        INTERFACE_INCLUDE_DIRECTORIES "${Fontconfig_INCLUDE_DIR}" )
endif()
include_directories( SYSTEM "${Fontconfig_INCLUDE_DIR}" )
message( STATUS "Fontconfig: SharedCopper stub (${Fontconfig_LIBRARY})" )
