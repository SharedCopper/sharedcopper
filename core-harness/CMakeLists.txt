# SPDX-License-Identifier: GPL-3.0-or-later
#
# KiCadWeb core harness. Added to KiCad's build with
#   -DKICAD_WEB_CORE=ON -DKICAD_EXTRA_SUBDIRS=<KiCadWeb>/core-harness
# Builds natively (oracle comparison) and with Emscripten:
#   core-harness      command line (wasm: Node, real filesystem via NODERAWFS)
#   kicad-web-core    wasm only: ES module with the Embind API (virtual filesystem)
#   kicad-web-import  wasm only: the importers of other tools' boards, apart from the core

add_compile_definitions( PCBNEW )

set( KICADWEB_HARNESS_LIBS
    pcbnew_core
    connectivity
    pcbcommon
    pnsrouter
    common
    gal
    rhi
    kicommon
    kiplatform
    core
    kimath
    markdown_lib
    nlohmann_json
    ${PCBNEW_IO_LIBRARIES}
    ${wxWidgets_LIBRARIES}
    Boost::headers
    )

# The canvases both viewers draw through: KiCad's Cairo GAL into a pixel buffer, and GAL_MODERN on
# WebGPU. Common code only (no pcbnew or eeschema headers).
add_library( core_harness_view STATIC
    src/buffer_gal.cpp
    src/gpu_canvas.cpp
    )

target_include_directories( core_harness_view PRIVATE
    ${CMAKE_SOURCE_DIR}/include
    ${CMAKE_SOURCE_DIR}/common
    ${CMAKE_BINARY_DIR}
    )

target_link_libraries( core_harness_view PUBLIC
    gal
    rhi
    common
    kicommon
    core
    kimath
    ${wxWidgets_LIBRARIES}
    Boost::headers
    )

if( NOT EMSCRIPTEN )
    # Natively the KiCad libraries are shared and export only their API: the buffer GAL needs the
    # Cairo compositor, which libkigal.so keeps hidden (no GAL_API), so build it in.
    target_sources( core_harness_view PRIVATE ${CMAKE_SOURCE_DIR}/common/gal/cairo/cairo_compositor.cpp )
endif()

# kicad-cli's own command objects for the board exports (pcb_exports.cpp): they read the options as kicad-cli
# does and send the job through the headless KIWAY.
set( KICADWEB_CLI_DIR ${CMAKE_SOURCE_DIR}/kicad/cli )

# The headless program itself, which every module and the command line link: pcbnew's face, KiCad's
# editor-only symbols, and kicad-cli's command base.
add_library( core_harness_base STATIC
    src/headless_app.cpp
    ${KICAD_WEB_LAYER}/stubs/pcbnew_headless_stubs.cpp
    ${KICADWEB_CLI_DIR}/command.cpp
    )

# kicad-cli's `pcb import` (import_board.cpp): the command line and the importer module only. What
# links it also links pcbnew_core_importers, where the importers register.
add_library( core_harness_import STATIC
    src/import_board.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_import.cpp
    )

# eeschema's engine (KiCad patch "eeschema: build the schematic engine into the web core"). Its
# harness code is compiled against eeschema's headers only: pcbnew and eeschema have headers of the
# same names (dialogs/..., widgets/...), so one include path cannot serve both.
add_library( core_harness_sch STATIC
    src/schematic.cpp
    src/sch_clipboard.cpp
    src/sch_collab.cpp
    src/sch_decoupling.cpp
    src/decoupling_common.cpp
    src/embedded_piece.cpp
    src/project_pieces.cpp
    src/sch_drawing.cpp
    src/sch_edit_script.cpp
    src/sch_erc.cpp
    src/sch_fields_table.cpp
    src/sch_hierarchy.cpp
    src/sch_netlist.cpp
    src/sch_properties.cpp
    src/sch_selection.cpp
    src/sch_setup.cpp
    src/sch_find.cpp
    src/sch_exports.cpp
    src/sch_symbol_edits.cpp
    src/sch_symbols.cpp
    src/sch_viewer.cpp
    ${KICAD_WEB_LAYER}/stubs/eeschema_headless_stubs.cpp
    # kicad-cli's `pcb export bom` (pcb_exports.cpp makes it): it includes an eeschema header
    ${KICADWEB_CLI_DIR}/command_export_bom.cpp
    )

target_include_directories( core_harness_sch PRIVATE
    ${CMAKE_SOURCE_DIR}/include
    ${CMAKE_SOURCE_DIR}/common
    ${CMAKE_SOURCE_DIR}/eeschema
    ${CMAKE_SOURCE_DIR}/eeschema/symbol_editor
    ${CMAKE_SOURCE_DIR}/eeschema/tools
    ${CMAKE_SOURCE_DIR}/cvpcb
    $<TARGET_PROPERTY:eeschema_kiface_objects,INTERFACE_INCLUDE_DIRECTORIES>
    ${CMAKE_BINARY_DIR}
    ${CMAKE_SOURCE_DIR}/kicad
    )

target_link_libraries( core_harness_sch PUBLIC
    core_harness_view
    eeschema_core
    kiapi
    common
    kicommon
    core
    kimath
    nlohmann_json
    argparse::argparse
    ${wxWidgets_LIBRARIES}
    Boost::headers
    )

add_dependencies( core_harness_sch eeschema_kiface_objects )

add_library( core_harness_common STATIC
    src/autoroute.cpp
    src/basics.cpp
    src/board_file_setup.cpp
    src/board_setup.cpp
    src/collab.cpp
    src/cvpcb.cpp
    src/decoupling.cpp
    src/design_rules.cpp
    src/footprints.cpp
    src/global_edit.cpp
    src/harness.cpp
    src/headless_faces.cpp
    src/item_properties.cpp
    src/pad_properties.cpp
    src/pcb_drawing.cpp
    src/pcb_exports.cpp
    src/placement.cpp
    src/point_edit.cpp
    src/project_sync.cpp
    src/project_sync_script.cpp
    src/router.cpp
    src/selection.cpp
    src/selection_script.cpp
    src/viewer.cpp
    src/zones.cpp
    # cvpcb's footprint services, which ERC asks the cvpcb face for (schematic.cpp's kiface);
    # pcbnew code, so built with pcbnew's headers.
    ${CMAKE_SOURCE_DIR}/cvpcb/cvpcb_services.cpp
    # kicad-cli's board export commands (pcb_exports.cpp)
    ${KICADWEB_CLI_DIR}/command_pcb_export_base.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_drill.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_dxf.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_gencad.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_gerber.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_gerbers.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_hpgl.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_hyperlynx.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_ipc2581.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_ipcd356.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_odb.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_pdf.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_png.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_pos.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_ps.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_stackup.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_stats.cpp
    ${KICADWEB_CLI_DIR}/command_pcb_export_svg.cpp
    )

foreach( lib core_harness_base core_harness_import core_harness_common )
    target_include_directories( ${lib} PRIVATE
        ${CMAKE_SOURCE_DIR}/include
        ${CMAKE_SOURCE_DIR}/pcbnew
        ${CMAKE_SOURCE_DIR}/common
        ${CMAKE_SOURCE_DIR}/3d-viewer
        ${CMAKE_SOURCE_DIR}/cvpcb
        ${CMAKE_BINARY_DIR}
        # the Specctra lexer pcbnew generates (specctra_import_export/specctra_lexer.h)
        ${CMAKE_BINARY_DIR}/pcbnew
        # kicad-cli's command headers (<cli/command_pcb_export_*.h>)
        ${CMAKE_SOURCE_DIR}/kicad
        )
endforeach()

target_link_libraries( core_harness_base PUBLIC argparse::argparse ${KICADWEB_HARNESS_LIBS} )
target_link_libraries( core_harness_import PUBLIC core_harness_base )
target_link_libraries( core_harness_common PUBLIC core_harness_sch core_harness_base )

if( EMSCRIPTEN )
    # cairo's PNG surface (PNG plotter) needs libpng; the OpenGL GAL names GLU (stubbed in
    # web/stubs/GLU_stub.c, the browser has none). Both live in the sysroot.
    find_library( KICADWEB_PNG_LIBRARY NAMES png16 png REQUIRED )
    find_library( KICADWEB_GLU_LIBRARY NAMES GLU REQUIRED )
    target_link_libraries( core_harness_base PUBLIC ${KICADWEB_PNG_LIBRARY} ${KICADWEB_GLU_LIBRARY} )
endif()

# The registrar objects must be linked by each executable directly (object libraries only reach
# the target that links them), so the self-registering DRC providers and generators are kept.
add_executable( core-harness src/cli_main.cpp )
target_link_libraries( core-harness PRIVATE core_harness_common core_harness_import pcbnew_core_registrars
                       pcbnew_core_importers ${PCBNEW_IO_LIBRARIES} )

if( NOT EMSCRIPTEN )
    # Link natively with lld too: it resolves archives the same way as wasm-ld (lazily, in any
    # order), so the native and wasm programs pull the same objects. (GNU ld's single pass would
    # also need the circular KiCad libraries grouped.)
    #
    # Whole-linked generators reference editor helpers (e.g. ViaSnapRange() in drawing_tool.cpp),
    # which drag editor-only code into the link. wasm-ld reports undefined symbols only in code
    # that is live after garbage collection, and reports none; ELF lld reports them in every
    # extracted object. So the wasm link is the strict check (zero undefined), and natively the
    # unreachable editor references are left unresolved. --why-extract records why each archive
    # member was pulled.
    target_link_options( core-harness PRIVATE -fuse-ld=lld -Wl,--gc-sections
                         -Wl,--unresolved-symbols=ignore-in-object-files
                         -Wl,--why-extract=why-extract.txt )
endif()

if( EMSCRIPTEN )
    # wx's WebAssembly port calls JavaScript helpers from EM_ASM blocks; they ship as pre-js files.
    find_file( KICADWEB_WX_JS wx.js PATH_SUFFIXES share/wx-wasm REQUIRED )
    find_file( KICADWEB_WX_DOM_JS wx-dom.js PATH_SUFFIXES share/wx-wasm REQUIRED )

    set( KICADWEB_LINK_COMMON
        # SHELL: keeps CMake from de-duplicating the repeated --pre-js flag.
        "SHELL:--pre-js ${KICADWEB_WX_JS}" "SHELL:--pre-js ${KICADWEB_WX_DOM_JS}"
        -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=256MB -sMAXIMUM_MEMORY=4GB
        -sSTACK_SIZE=8MB -sDEFAULT_PTHREAD_STACK_SIZE=4MB
        "-sPTHREAD_POOL_SIZE=(globalThis.navigator?.hardwareConcurrency??4)+4"
        -sPTHREAD_POOL_SIZE_STRICT=2
        -sMALLOC=mimalloc
        --emit-symbol-map
        -Wl,--error-limit=0
        )

    target_link_options( core-harness PRIVATE
        ${KICADWEB_LINK_COMMON}
        -sENVIRONMENT=node -sNODERAWFS=1 -sEXIT_RUNTIME=1
        )
    # Plain .js: a .mjs output would be a module factory that never runs main().

    add_executable( kicad-web-core src/embind.cpp )
    target_link_libraries( kicad-web-core PRIVATE core_harness_common pcbnew_core_registrars )
    target_link_options( kicad-web-core PRIVATE
        ${KICADWEB_LINK_COMMON}
        -lembind -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createKiCadCore
        -sENVIRONMENT=node,worker -sEXIT_RUNTIME=0 -sFORCE_FILESYSTEM=1
        -sEXPORTED_RUNTIME_METHODS=FS
        )
    set_target_properties( kicad-web-core PROPERTIES SUFFIX ".mjs" )

    # The importer module: the browser loads it only to convert a file there, the server to convert
    # one for the browser.  Its memory starts smaller; one conversion per instance.
    add_executable( kicad-web-import src/import_embind.cpp )
    target_link_libraries( kicad-web-import PRIVATE core_harness_import pcbnew_core_importers
                           pcbnew_core_footprint_parity ${PCBNEW_IO_LIBRARIES} )
    target_link_options( kicad-web-import PRIVATE
        ${KICADWEB_LINK_COMMON}
        -sINITIAL_MEMORY=128MB
        -lembind -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createKiCadImporter
        -sENVIRONMENT=node,worker -sEXIT_RUNTIME=0 -sFORCE_FILESYSTEM=1
        -sEXPORTED_RUNTIME_METHODS=FS
        )
    set_target_properties( kicad-web-import PROPERTIES SUFFIX ".mjs" )
    # the core and the importer ship together: building the core builds both
    add_dependencies( kicad-web-core kicad-web-import )
endif()
