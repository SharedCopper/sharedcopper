# SPDX-License-Identifier: AGPL-3.0-or-later
# Fails the build when kicad-web-board links anything of eeschema: megabytes that a board alone never uses. WHY is the
# link's --why-extract file: which object asked for each archive member, the member, and the symbol.

file( STRINGS "${WHY}" lines REGEX "\t[^\t]*lib(eeschema|core_harness_sch)[^\t]*\t" )

if( lines )
    list( LENGTH lines count )
    list( GET lines 0 first )
    message( FATAL_ERROR "kicad-web-board links ${count} objects of eeschema. Reach the schematic through HEADLESS_FACES "
                         "(headless_app.h) instead. The first one, and what asked for it:\n  ${first}" )
endif()
