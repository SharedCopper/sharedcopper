# SPDX-License-Identifier: AGPL-3.0-or-later
# SharedCopper Find-module override (CMAKE_MODULE_PATH, after patch P01).
# The web core has no OpenCASCADE: STEP/U3D export runs elsewhere. Report it found so KiCad's
# REQUIRED check passes, with only a version header (web/include/occ/Standard_Version.hxx)
# for build_version.cpp and no libraries.
if( NOT EMSCRIPTEN )
    message( FATAL_ERROR "web/cmake is only for the Emscripten build" )
endif()
set( OCC_FOUND TRUE )
set( OCC_VERSION_STRING "7.8.0" )
set( OCC_INCLUDE_DIR "${CMAKE_CURRENT_LIST_DIR}/../include/occ" )
set( OCC_LIBRARIES "" )
message( STATUS "OpenCASCADE: stubbed for the web core (version header only)" )
