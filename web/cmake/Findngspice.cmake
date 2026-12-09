# SPDX-License-Identifier: AGPL-3.0-or-later
# SharedCopper Find-module override. No simulator in the web core: provide only the header that
# build_version.cpp includes (web/include/ngspice/sharedspice.h), no library.
if( NOT EMSCRIPTEN )
    message( FATAL_ERROR "web/cmake is only for the Emscripten build" )
endif()
set( ngspice_FOUND TRUE )
set( NGSPICE_FOUND TRUE )
set( NGSPICE_INCLUDE_DIR "${CMAKE_CURRENT_LIST_DIR}/../include" )
set( NGSPICE_LIBRARY "" )
set( NGSPICE_LIBRARIES "" )
message( STATUS "ngspice: stubbed for the web core (header only)" )
