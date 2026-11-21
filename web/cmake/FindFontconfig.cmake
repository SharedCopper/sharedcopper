# SPDX-License-Identifier: AGPL-3.0-or-later
# KiCadWeb Find-module override. There is no system font configuration in a browser; the web
# core replaces common/font/fontconfig.cpp with its own font lookup (patch P06). This provides
# the type-only <fontconfig/fontconfig.h> that include/font/fontconfig.h needs, and an empty
# Fontconfig::Fontconfig target for the thirdparty libraries that name it.
if( NOT EMSCRIPTEN )
    message( FATAL_ERROR "web/cmake is only for the Emscripten build" )
endif()
set( Fontconfig_FOUND TRUE )
set( FONTCONFIG_FOUND TRUE )
set( Fontconfig_VERSION "2.15.0" )
set( Fontconfig_INCLUDE_DIR "${CMAKE_CURRENT_LIST_DIR}/../include" )
set( Fontconfig_INCLUDE_DIRS "${Fontconfig_INCLUDE_DIR}" )
set( Fontconfig_LIBRARY "" )
set( Fontconfig_LIBRARIES "" )
if( NOT TARGET Fontconfig::Fontconfig )
    add_library( Fontconfig::Fontconfig INTERFACE IMPORTED )
    set_target_properties( Fontconfig::Fontconfig PROPERTIES
        INTERFACE_INCLUDE_DIRECTORIES "${Fontconfig_INCLUDE_DIR}" )
endif()
include_directories( SYSTEM "${Fontconfig_INCLUDE_DIR}" )
message( STATUS "Fontconfig: stubbed for the web core (types only)" )
