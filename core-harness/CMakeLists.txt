# SPDX-License-Identifier: GPL-3.0-or-later
#
# SharedCopper core harness. Added to KiCad's build with
#   -DKICAD_WEB_CORE=ON -DKICAD_EXTRA_SUBDIRS=<checkout>/core-harness
# Builds natively (oracle comparison) and with Emscripten:
#   core-harness      command line (wasm: Node, real filesystem via NODERAWFS)
#   kicad-web-core    wasm only: ES module with the Embind API (virtual filesystem)
#   kicad-web-import  wasm only: the importers of other tools' projects, apart from the core
#   kicad-web-gerber  wasm only: gerbview's readers and painter, for the page for Gerber files (gerber_embind.cpp)
#   kicad-web-models  wasm only: KiCad's 3D model loaders and OCCT, scenes for the core (model_scenes.h)
#   kicad-web-core-mcad  wasm only: the core with OCCT and kicad-cli's 3D model exports (pcb_exports_3d.cpp)

add_compile_definitions( PCBNEW )

set( SHAREDCOPPER_HARNESS_LIBS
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
# WebGPU; the library tables both halves read; and every program's start. Common code only (no pcbnew or eeschema
# headers).
add_library( core_harness_view STATIC
    src/buffer_gal.cpp
    src/color_themes.cpp
    src/design_blocks.cpp
    src/gpu_canvas.cpp
    src/headless_program.cpp
    src/lib_tables.cpp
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
    nlohmann_json
    ${wxWidgets_LIBRARIES}
    Boost::headers
    )

if( NOT EMSCRIPTEN )
    # Natively the KiCad libraries are shared and export only their API: the buffer GAL needs the
    # Cairo compositor, which libkigal.so keeps hidden (no GAL_API), so build it in.
    target_sources( core_harness_view PRIVATE ${CMAKE_SOURCE_DIR}/common/gal/cairo/cairo_compositor.cpp )
endif()

# KiCad's 3D view without OpenGL (plans/pcb-iso-renders.md, M13's foundation): the board adapter, the raytracer
# `pcb render` draws with, the 3D model cache and KiCad's scene library (kicad_3dsg). Models are loaded from the
# host's scenes (model_scenes.cpp, built in place of the plugin manager that opens loader plugins as shared
# libraries): the loaders and OCCT are in kicad-web-models, not here.
set( SHAREDCOPPER_3D_DIR ${CMAKE_SOURCE_DIR}/3d-viewer )
set( SHAREDCOPPER_RAY_DIR ${SHAREDCOPPER_3D_DIR}/3d_rendering/raytracing )
set( SHAREDCOPPER_SG_SRCS
    sg_base.cpp sg_node.cpp sg_helpers.cpp scenegraph.cpp sg_appearance.cpp sg_faceset.cpp sg_shape.cpp
    sg_colors.cpp sg_coords.cpp sg_normals.cpp sg_index.cpp sg_coordindex.cpp ifsg_node.cpp ifsg_transform.cpp
    ifsg_appearance.cpp ifsg_index.cpp ifsg_coordindex.cpp ifsg_colors.cpp ifsg_coords.cpp ifsg_faceset.cpp
    ifsg_normals.cpp ifsg_shape.cpp ifsg_api.cpp
    )
list( TRANSFORM SHAREDCOPPER_SG_SRCS PREPEND ${SHAREDCOPPER_3D_DIR}/3d_cache/sg/ )

# kicad_3dsg, for the core and the models module alike
add_library( core_harness_sg STATIC ${SHAREDCOPPER_SG_SRCS} )
target_compile_definitions( core_harness_sg PRIVATE COMPILE_SGLIB )
target_include_directories( core_harness_sg PRIVATE ${CMAKE_SOURCE_DIR}/include ${SHAREDCOPPER_3D_DIR} )
target_link_libraries( core_harness_sg PUBLIC ${wxWidgets_LIBRARIES} )

add_library( core_harness_3d STATIC
    src/board_render.cpp
    src/board_scene.cpp
    src/model_scenes.cpp
    src/model_scene_name.cpp
    ${SHAREDCOPPER_3D_DIR}/3d_cache/3d_cache.cpp
    ${SHAREDCOPPER_3D_DIR}/3d_cache/model_substitution_helpers.cpp
    ${SHAREDCOPPER_3D_DIR}/3d_canvas/board_adapter.cpp
    ${SHAREDCOPPER_3D_DIR}/3d_canvas/create_layer_items.cpp
    ${SHAREDCOPPER_3D_DIR}/3d_canvas/create_3Dgraphic_brd_items.cpp
    ${SHAREDCOPPER_RAY_DIR}/accelerators/accelerator_3d.cpp
    ${SHAREDCOPPER_RAY_DIR}/accelerators/bvh_packet_traversal.cpp
    ${SHAREDCOPPER_RAY_DIR}/accelerators/bvh_pbrt.cpp
    ${SHAREDCOPPER_RAY_DIR}/accelerators/container_3d.cpp
    ${SHAREDCOPPER_RAY_DIR}/accelerators/container_2d.cpp
    ${SHAREDCOPPER_RAY_DIR}/PerlinNoise.cpp
    ${SHAREDCOPPER_RAY_DIR}/create_scene.cpp
    ${SHAREDCOPPER_RAY_DIR}/render_3d_raytrace_base.cpp
    ${SHAREDCOPPER_RAY_DIR}/render_3d_raytrace_ram.cpp
    ${SHAREDCOPPER_RAY_DIR}/frustum.cpp
    ${SHAREDCOPPER_RAY_DIR}/material.cpp
    ${SHAREDCOPPER_RAY_DIR}/mortoncodes.cpp
    ${SHAREDCOPPER_RAY_DIR}/ray.cpp
    ${SHAREDCOPPER_RAY_DIR}/raypacket.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes2D/bbox_2d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes2D/filled_circle_2d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes2D/layer_item_2d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes2D/object_2d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes2D/polygon_2d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes2D/4pt_polygon_2d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes2D/ring_2d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes2D/round_segment_2d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes2D/triangle_2d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes3D/bbox_3d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes3D/bbox_3d_ray.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes3D/cylinder_3d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes3D/dummy_block_3d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes3D/frustum_3d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes3D/layer_item_3d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes3D/object_3d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes3D/plane_3d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes3D/round_segment_3d.cpp
    ${SHAREDCOPPER_RAY_DIR}/shapes3D/triangle_3d.cpp
    ${SHAREDCOPPER_3D_DIR}/3d_rendering/buffers_debug.cpp
    ${SHAREDCOPPER_3D_DIR}/3d_rendering/3d_placeholder_utils.cpp
    ${SHAREDCOPPER_3D_DIR}/3d_rendering/render_3d_base.cpp
    ${SHAREDCOPPER_3D_DIR}/3d_rendering/color_rgba.cpp
    ${SHAREDCOPPER_3D_DIR}/3d_rendering/image.cpp
    ${SHAREDCOPPER_3D_DIR}/3d_rendering/post_shader.cpp
    ${SHAREDCOPPER_3D_DIR}/3d_rendering/post_shader_ssao.cpp
    ${SHAREDCOPPER_3D_DIR}/3d_rendering/track_ball.cpp
    ${SHAREDCOPPER_3D_DIR}/3d_rendering/trackball.cpp
    ${SHAREDCOPPER_3D_DIR}/3d_viewer/eda_3d_viewer_settings.cpp
    ${SHAREDCOPPER_3D_DIR}/3d_fastmath.cpp
    )

target_include_directories( core_harness_3d PRIVATE
    ${CMAKE_SOURCE_DIR}/include
    ${CMAKE_SOURCE_DIR}/pcbnew
    ${CMAKE_SOURCE_DIR}/common
    ${CMAKE_SOURCE_DIR}/common/dialogs
    ${CMAKE_SOURCE_DIR}/include/gal/opengl
    ${CMAKE_SOURCE_DIR}
    ${SHAREDCOPPER_3D_DIR}
    ${SHAREDCOPPER_3D_DIR}/3d_canvas
    ${SHAREDCOPPER_3D_DIR}/3d_cache
    ${SHAREDCOPPER_3D_DIR}/3d_rendering
    ${SHAREDCOPPER_3D_DIR}/3d_viewer
    ${CMAKE_BINARY_DIR}
    $<TARGET_PROPERTY:picosha2,INTERFACE_INCLUDE_DIRECTORIES>
    )

target_link_libraries( core_harness_3d PUBLIC core_harness_sg ${SHAREDCOPPER_HARNESS_LIBS} )

# kicad-cli's own command objects for the board exports (pcb_exports.cpp): they read the options as kicad-cli
# does and send the job through the headless KIWAY.
set( SHAREDCOPPER_CLI_DIR ${CMAKE_SOURCE_DIR}/kicad/cli )

# The headless program itself, which every module (but the Gerber viewer's) and the command line link: pcbnew's face,
# KiCad's editor-only symbols, and kicad-cli's command base.
add_library( core_harness_base STATIC
    src/base64.cpp
    src/headless_app.cpp
    ${KICAD_WEB_LAYER}/stubs/pcbnew_headless_stubs.cpp
    ${SHAREDCOPPER_CLI_DIR}/command.cpp
    )

# Other tools' projects and boards (import_project.cpp): the command line and the importer module only. What links it
# also links pcbnew_core_importers and eeschema_core_importers, where the importers register.
add_library( core_harness_import STATIC
    src/import_kicad.cpp
    src/import_project.cpp
    src/import_sources.cpp
    # pcbnew's Import Graphics, its file half (the importer of common/import_gfx's plugins)
    src/import_graphics.cpp
    ${CMAKE_SOURCE_DIR}/pcbnew/import_gfx/graphics_importer_pcbnew.cpp
    ${CMAKE_SOURCE_DIR}/pagelayout_editor/import_gfx/graphics_importer_pl_editor.cpp
    )

# What the board's code and the schematic's share. The board module links it and nothing of eeschema (no-eeschema.cmake).
add_library( core_harness_shared STATIC
    src/decoupling_common.cpp
    src/drawing_sheets.cpp
    src/embedded_piece.cpp
    src/fields_table.cpp
    src/plugin_request.cpp
    src/project_pieces.cpp
    # kicad-cli's `pcb export bom` (pcb_exports.cpp makes it): it includes an eeschema header, and none of its code
    ${SHAREDCOPPER_CLI_DIR}/command_export_bom.cpp
    )

# eeschema's engine (KiCad patch "eeschema: build the schematic engine into the web core"). Its
# harness code is compiled against eeschema's headers only: pcbnew and eeschema have headers of the
# same names (dialogs/..., widgets/...), so one include path cannot serve both.
add_library( core_harness_sch STATIC
    src/schematic.cpp
    src/sch_clipboard.cpp
    src/sch_collab.cpp
    src/sch_commands.cpp
    src/sch_links.cpp
    src/sch_decoupling.cpp
    src/sch_design_blocks.cpp
    src/plugin_sch.cpp
    src/sch_drawing.cpp
    src/sch_points.cpp
    src/sch_shape_events.cpp
    src/sch_table_properties.cpp
    src/sch_edit_script.cpp
    src/sch_erc.cpp
    src/sch_face.cpp
    src/sch_fields_table.cpp
    src/sch_hierarchy.cpp
    src/sch_import.cpp
    src/sch_netlist.cpp
    src/sch_page.cpp
    src/sch_pins.cpp
    src/sch_properties.cpp
    src/sch_selection.cpp
    src/sch_setup.cpp
    src/sch_net_chains.cpp
    src/sch_simulation.cpp
    src/sch_simulation_model.cpp
    src/sch_find.cpp
    src/sch_groups.cpp
    src/sch_images.cpp
    src/sch_exports.cpp
    src/sch_swap.cpp
    src/sch_symbol_edits.cpp
    src/sch_symbols.cpp
    src/sch_tool_state.cpp
    src/sch_viewer.cpp
    src/library_script.cpp
    # Import Graphics into schematics and symbols, the file half (the importer module and the command line link it)
    src/import_graphics_sch.cpp
    src/swap_tags.cpp
    src/sym_edit_script.cpp
    src/lib_fields_table.cpp
    src/sym_fields_table.cpp
    src/sym_compare.cpp
    # KiCad's library comparison, which eeschema_core leaves out with the rest of diff_merge/
    ${CMAKE_SOURCE_DIR}/eeschema/diff_merge/sym_lib_differ.cpp
    ${CMAKE_SOURCE_DIR}/eeschema/diff_merge/sym_item_diff.cpp
    src/sym_library.cpp
    src/sym_pin_table.cpp
    src/sym_properties.cpp
    src/sym_tools.cpp
    src/sym_drawing.cpp
    src/wks_document.cpp
    ${KICAD_WEB_LAYER}/stubs/eeschema_headless_stubs.cpp
    )

foreach( lib core_harness_shared core_harness_sch )
    target_include_directories( ${lib} PRIVATE
        ${CMAKE_SOURCE_DIR}/include
        ${CMAKE_SOURCE_DIR}/common
        ${CMAKE_SOURCE_DIR}/common/dialogs
        ${CMAKE_SOURCE_DIR}/eeschema
        ${CMAKE_SOURCE_DIR}/eeschema/symbol_editor
        ${CMAKE_SOURCE_DIR}/eeschema/tools
        ${CMAKE_SOURCE_DIR}/eeschema/widgets
        ${CMAKE_SOURCE_DIR}/cvpcb
        $<TARGET_PROPERTY:eeschema_kiface_objects,INTERFACE_INCLUDE_DIRECTORIES>
        ${CMAKE_BINARY_DIR}
        ${CMAKE_SOURCE_DIR}/kicad
        )
endforeach()

target_link_libraries( core_harness_shared PUBLIC
    core_harness_view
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

target_link_libraries( core_harness_sch PUBLIC
    core_harness_shared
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

add_dependencies( core_harness_shared eeschema_kiface_objects )
add_dependencies( core_harness_sch eeschema_kiface_objects )

# The constraint badges' icons (pcb_constraints.cpp): KiCad's own images, which pcbnew reads from an image
# archive this program does not have.
set( CONSTRAINT_ICON_TYPES coincident horizontal vertical parallel perpendicular collinear symmetric equal_length
     equal_radius point_on_line midpoint fixed_position fixed_length concentric fixed_radius angular_dimension
     tangent arc_angle )
set( CONSTRAINT_ICON_ARRAYS "" )
set( CONSTRAINT_ICON_ROWS "" )

foreach( type ${CONSTRAINT_ICON_TYPES} )
    set( png ${CMAKE_SOURCE_DIR}/resources/bitmaps_png/png/constraint_${type}_64.png )
    set_property( DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS ${png} )
    file( READ ${png} bytes HEX )
    string( REGEX REPLACE "([0-9a-f][0-9a-f])" "0x\\1," bytes "${bytes}" )
    string( APPEND CONSTRAINT_ICON_ARRAYS "static const unsigned char s_${type}[] = { ${bytes} };\n" )
    string( APPEND CONSTRAINT_ICON_ROWS "    { \"${type}\", s_${type}, sizeof( s_${type} ) },\n" )
endforeach()

configure_file( src/constraint_icons.inc.in ${CMAKE_CURRENT_BINARY_DIR}/generated/constraint_icons.inc @ONLY )

add_library( core_harness_common STATIC
    src/autoroute.cpp
    src/autoroute_custom.cpp
    src/autoroute_design.cpp
    src/autoroute_rules.cpp
    src/autoroute_shapes.cpp
    src/autoroute_swap.cpp
    src/basics.cpp
    src/board_file_setup.cpp
    src/board_netlist.cpp
    src/board_page.cpp
    src/board_net_chains.cpp
    src/board_origins.cpp
    src/board_fields_table.cpp
    src/board_variants.cpp
    src/board_setup.cpp
    src/saved_views.cpp
    src/bulk_edit.cpp
    src/cleanup_edit.cpp
    src/collab.cpp
    src/courtyard_conflicts.cpp
    src/constraint_solve.cpp
    src/cvpcb.cpp
    src/decoupling.cpp
    src/design_rules.cpp
    src/footprints.cpp
    src/groups.cpp
    src/fp_catalog.cpp
    src/fp_edit_script.cpp
    src/fp_fields_table.cpp
    src/fp_compare.cpp
    ${CMAKE_SOURCE_DIR}/pcbnew/diff_merge/fp_lib_differ.cpp
    src/fp_library.cpp
    src/fp_models.cpp
    src/fp_pads.cpp
    src/fp_properties.cpp
    src/global_edit.cpp
    src/harness.cpp
    src/headless_faces.cpp
    src/item_properties.cpp
    src/mcad.cpp
    src/pad_properties.cpp
    src/pcb_constraints.cpp
    src/pcb_design_blocks.cpp
    src/pcb_drawing.cpp
    src/pcb_measure.cpp
    src/pcb_exports.cpp
    src/placement.cpp
    src/plugin_board.cpp
    src/point_edit.cpp
    src/project_decoupling.cpp
    src/project_libs.cpp
    src/project_nets.cpp
    src/project_swap.cpp
    src/project_sync.cpp
    src/constraint_steps.cpp
    src/project_sync_script.cpp
    src/router.cpp
    src/selection.cpp
    src/selection_script.cpp
    src/text_properties.cpp
    src/dimension_properties.cpp
    src/reference_image_properties.cpp
    src/barcode_properties.cpp
    src/board_tables.cpp
    src/board_reannotate.cpp
    src/layout_channels.cpp
    src/via_stack.cpp
    src/microwave.cpp
    src/via_stitch.cpp
    src/track_edit.cpp
    src/board_commands.cpp
    src/move_aim.cpp
    src/pcb_drc.cpp
    src/drc_libraries.cpp
    src/pcb_find.cpp
    src/properties_tools.cpp
    src/pcb_net_inspector.cpp
    src/pcb_skew.cpp
    src/pcb_inspect.cpp
    src/viewer.cpp
    src/zones.cpp
    # cvpcb's footprint services, which ERC asks the cvpcb face for (schematic.cpp's kiface);
    # pcbnew code, so built with pcbnew's headers.
    ${CMAKE_SOURCE_DIR}/cvpcb/cvpcb_services.cpp
    # kicad-cli's board export commands (pcb_exports.cpp)
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_base.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_drill.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_dxf.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_gencad.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_gerber.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_gerbers.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_hpgl.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_hyperlynx.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_ipc2581.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_ipcd356.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_odb.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_pdf.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_png.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_pos.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_ps.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_stackup.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_stats.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_svg.cpp
    ${SHAREDCOPPER_CLI_DIR}/command_pcb_render.cpp
    )

foreach( lib core_harness_base core_harness_import core_harness_common )
    target_include_directories( ${lib} PRIVATE
        ${CMAKE_CURRENT_BINARY_DIR}/generated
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

# (with the 3D subset: the headless app registers the 3D viewer's settings, pcb render's defaults)
target_link_libraries( core_harness_base PUBLIC argparse::argparse core_harness_3d ${SHAREDCOPPER_HARNESS_LIBS} )
# (After pcbnew's: the drawing sheet editor's importer, for import_graphics.cpp)
target_include_directories( core_harness_import PRIVATE ${CMAKE_SOURCE_DIR}/pagelayout_editor )
target_link_libraries( core_harness_import PUBLIC core_harness_sch core_harness_base )
target_link_libraries( core_harness_common PUBLIC core_harness_sch core_harness_base )

if( EMSCRIPTEN )
    # cairo's PNG surface (PNG plotter) needs libpng; the OpenGL GAL and the VRML export
    # use GLU's tessellator (Mesa's: Emscripten has none). Both live in the sysroot.
    find_library( SHAREDCOPPER_PNG_LIBRARY NAMES png16 png REQUIRED )
    find_library( SHAREDCOPPER_GLU_LIBRARY NAMES GLU REQUIRED )
    target_link_libraries( core_harness_base PUBLIC ${SHAREDCOPPER_PNG_LIBRARY} ${SHAREDCOPPER_GLU_LIBRARY} )
    # (before KiCad's own, which is never read then)
    target_sources( core_harness_base PRIVATE src/no_icons.cpp )
endif()

# The registrar objects must be linked by each executable directly (object libraries only reach
# the target that links them), so the self-registering DRC providers and generators are kept.
add_executable( core-harness src/cli_main.cpp )
target_link_libraries( core-harness PRIVATE core_harness_common core_harness_import pcbnew_core_registrars
                       pcbnew_core_importers eeschema_core_importers ${PCBNEW_IO_LIBRARIES} )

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
    find_file( SHAREDCOPPER_WX_JS wx.js PATH_SUFFIXES share/wx-wasm REQUIRED )
    find_file( SHAREDCOPPER_WX_DOM_JS wx-dom.js PATH_SUFFIXES share/wx-wasm REQUIRED )

    # What the modules give JavaScript besides Embind's functions: the files, and what KiCad's code threw
    # (app/src/core-errors.ts)
    set( SHAREDCOPPER_LINK_JS -sEXPORTED_RUNTIME_METHODS=FS,getExceptionMessage,decrementExceptionRefcount )

    set( SHAREDCOPPER_LINK_COMMON
        # SHELL: keeps CMake from de-duplicating the repeated --pre-js flag.
        "SHELL:--pre-js ${SHAREDCOPPER_WX_JS}" "SHELL:--pre-js ${SHAREDCOPPER_WX_DOM_JS}"
        -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=256MB -sMAXIMUM_MEMORY=4GB
        -sSTACK_SIZE=8MB -sDEFAULT_PTHREAD_STACK_SIZE=4MB
        "-sPTHREAD_POOL_SIZE=(globalThis.navigator?.hardwareConcurrency??4)+4"
        -sPTHREAD_POOL_SIZE_STRICT=2
        -sMALLOC=mimalloc
        # Emscripten's own list, and wasmMemory: the browser hands in the memory (app/src/module-memory.ts)
        -sINCOMING_MODULE_JS_API=ENVIRONMENT,arguments,canvas,dynamicLibraries,elementPointerLock,instantiateWasm,locateFile,monitorRunDependencies,noExitRuntime,noInitialRun,onAbort,onExit,onRuntimeInitialized,postRun,preInit,preRun,print,printErr,setStatus,statusMessage,stderr,stdin,stdout,thisProgram,wasm,websocket,wasmMemory
        --emit-symbol-map
        -Wl,--error-limit=0
        )

    target_link_options( core-harness PRIVATE
        ${SHAREDCOPPER_LINK_COMMON}
        -sENVIRONMENT=node -sNODERAWFS=1 -sEXIT_RUNTIME=1
        )
    # Plain .js: a .mjs output would be a module factory that never runs main().

    add_executable( kicad-web-core src/embind.cpp src/embind_sch.cpp )
    target_link_libraries( kicad-web-core PRIVATE core_harness_common pcbnew_core_registrars )
    target_link_options( kicad-web-core PRIVATE
        ${SHAREDCOPPER_LINK_COMMON}
        -lembind -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createKiCadCore
        -sENVIRONMENT=node,worker -sEXIT_RUNTIME=0 -sFORCE_FILESYSTEM=1
        ${SHAREDCOPPER_LINK_JS}
        )
    set_target_properties( kicad-web-core PROPERTIES SUFFIX ".mjs" )

    # The board module: the core without the schematic (no embind_sch.cpp; board_faces.cpp has no eeschema
    # face), for a page that shows a board alone. The board's code reaches eeschema only through
    # HeadlessFaces() (headless_app.h), so none of it is linked.
    add_executable( kicad-web-board src/embind.cpp src/board_faces.cpp )
    target_link_libraries( kicad-web-board PRIVATE core_harness_common pcbnew_core_registrars )
    target_link_options( kicad-web-board PRIVATE
        ${SHAREDCOPPER_LINK_COMMON}
        -lembind -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createKiCadBoard
        -sENVIRONMENT=node,worker -sEXIT_RUNTIME=0 -sFORCE_FILESYSTEM=1
        ${SHAREDCOPPER_LINK_JS}
        "-Wl,--why-extract=${CMAKE_CURRENT_BINARY_DIR}/kicad-web-board.why-extract.txt"
        )
    set_target_properties( kicad-web-board PROPERTIES SUFFIX ".mjs" )
    add_custom_command( TARGET kicad-web-board POST_BUILD
        COMMAND ${CMAKE_COMMAND} -DWHY=${CMAKE_CURRENT_BINARY_DIR}/kicad-web-board.why-extract.txt
                -P ${CMAKE_CURRENT_SOURCE_DIR}/no-eeschema.cmake
        VERBATIM )
    add_dependencies( kicad-web-core kicad-web-board )

    # The importer module: the browser loads it only to convert a file there, the server to convert
    # one for the browser.  Its memory starts smaller; one conversion per instance.
    add_executable( kicad-web-import src/import_embind.cpp )
    target_link_libraries( kicad-web-import PRIVATE core_harness_import pcbnew_core_importers eeschema_core_importers
                           pcbnew_core_footprint_parity ${PCBNEW_IO_LIBRARIES} )
    target_link_options( kicad-web-import PRIVATE
        ${SHAREDCOPPER_LINK_COMMON}
        -sINITIAL_MEMORY=128MB
        -lembind -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createKiCadImporter
        -sENVIRONMENT=node,worker -sEXIT_RUNTIME=0 -sFORCE_FILESYSTEM=1
        ${SHAREDCOPPER_LINK_JS}
        )
    set_target_properties( kicad-web-import PROPERTIES SUFFIX ".mjs" )
    # the core and the importer ship together: building the core builds both
    add_dependencies( kicad-web-core kicad-web-import )

    # The Gerber viewer's module: gerbview without its windows, and nothing of pcbnew or eeschema. The page for Gerber
    # files loads it, and nothing else does.
    set( SHAREDCOPPER_GERBVIEW_SRCS
        X2_gerber_attributes.cpp am_param.cpp am_primitive.cpp aperture_macro.cpp dcode.cpp evaluate.cpp
        excellon_read_drill_file.cpp export_to_pcbnew.cpp gerber_collectors.cpp gerber_diff.cpp gerber_draw_item.cpp
        gerber_file_image.cpp gerber_file_image_list.cpp gerber_to_png.cpp gerber_to_polyset.cpp
        gerbview_painter.cpp gerbview_settings.cpp readgerb.cpp rs274_read_XY_and_IJ_coordinates.cpp rs274d.cpp
        rs274x.cpp
        )
    list( TRANSFORM SHAREDCOPPER_GERBVIEW_SRCS PREPEND ${CMAKE_SOURCE_DIR}/gerbview/ )

    add_executable( kicad-web-gerber src/gerber_embind.cpp src/gerber_app.cpp src/gerber_doc.cpp src/gerber_viewer.cpp
                    ${SHAREDCOPPER_GERBVIEW_SRCS} )
    target_include_directories( kicad-web-gerber PRIVATE
        ${CMAKE_SOURCE_DIR}/gerbview
        ${CMAKE_SOURCE_DIR}/include
        ${CMAKE_SOURCE_DIR}/common
        ${CMAKE_SOURCE_DIR}/common/dialogs
        ${CMAKE_BINARY_DIR}
        )
    target_link_libraries( kicad-web-gerber PRIVATE core_harness_view kiplatform ${SHAREDCOPPER_PNG_LIBRARY}
                           ${SHAREDCOPPER_GLU_LIBRARY} )
    target_link_options( kicad-web-gerber PRIVATE
        ${SHAREDCOPPER_LINK_COMMON}
        -sINITIAL_MEMORY=128MB
        -lembind -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createKiCadGerber
        -sENVIRONMENT=node,worker -sEXIT_RUNTIME=0 -sFORCE_FILESYSTEM=1
        ${SHAREDCOPPER_LINK_JS}
        )
    set_target_properties( kicad-web-gerber PROPERTIES SUFFIX ".mjs" )
    add_dependencies( kicad-web-core kicad-web-gerber )

    # The models module (models_embind.cpp): KiCad's 3D model loaders and OCCT, which the core leaves out. The
    # server loads it to turn a board's models into scenes for the core's renders; M13's 3D viewer will, lazily,
    # in the browser. OCCT is the sysroot's (scripts/wasm/deps.sh occt), not the core's version-header stub.
    find_path( SHAREDCOPPER_OCCT_INCLUDE_DIR Standard_Version.hxx PATH_SUFFIXES opencascade REQUIRED )
    set( SHAREDCOPPER_OCCT_LIBRARIES )
    foreach( tk TKDESTEP TKDEIGES TKDE TKXCAF TKVCAF TKV3d TKService TKXSBase TKCAF TKLCAF TKCDF TKTObj
                TKMesh TKShHealing TKBool TKBO TKPrim TKTopAlgo TKGeomAlgo TKHLR TKBRep TKGeomBase TKG3d TKG2d
                TKMath TKernel )
        find_library( SHAREDCOPPER_OCCT_${tk} NAMES ${tk} REQUIRED )
        list( APPEND SHAREDCOPPER_OCCT_LIBRARIES ${SHAREDCOPPER_OCCT_${tk}} )
    endforeach()

    # kicad_3d_import's loaders (plugins/3d/CMakeLists.txt), without its preview queue, and model_load.cpp, which runs
    # them: for the models module and the core with OCCT
    set( SHAREDCOPPER_3D_IMPORT_DIR ${CMAKE_SOURCE_DIR}/plugins/3d )
    set( SHAREDCOPPER_3D_IMPORT_SRCS
        model_import.cpp oce/loadmodel.cpp
        vrml/vrml.cpp vrml/vrml_line_reader.cpp vrml/x3d.cpp vrml/wrlproc.cpp vrml/wrlfacet.cpp
        vrml/v2/vrml2_node.cpp vrml/v2/vrml2_base.cpp vrml/v2/vrml2_transform.cpp vrml/v2/vrml2_shape.cpp
        vrml/v2/vrml2_appearance.cpp vrml/v2/vrml2_material.cpp vrml/v2/vrml2_faceset.cpp
        vrml/v2/vrml2_lineset.cpp vrml/v2/vrml2_pointset.cpp vrml/v2/vrml2_coords.cpp vrml/v2/vrml2_norms.cpp
        vrml/v2/vrml2_color.cpp vrml/v2/vrml2_box.cpp vrml/v2/vrml2_switch.cpp vrml/v2/vrml2_inline.cpp
        vrml/v1/vrml1_node.cpp vrml/v1/vrml1_base.cpp vrml/v1/vrml1_group.cpp vrml/v1/vrml1_separator.cpp
        vrml/v1/vrml1_material.cpp vrml/v1/vrml1_matbinding.cpp vrml/v1/vrml1_coords.cpp
        vrml/v1/vrml1_switch.cpp vrml/v1/vrml1_faceset.cpp vrml/v1/vrml1_transform.cpp
        vrml/v1/vrml1_shapehints.cpp
        vrml/x3d/x3d_appearance.cpp vrml/x3d/x3d_base.cpp vrml/x3d/x3d_coords.cpp vrml/x3d/x3d_ifaceset.cpp
        vrml/x3d/x3d_ops.cpp vrml/x3d/x3d_shape.cpp vrml/x3d/x3d_transform.cpp
        )
    list( TRANSFORM SHAREDCOPPER_3D_IMPORT_SRCS PREPEND ${SHAREDCOPPER_3D_IMPORT_DIR}/ )

    add_library( core_harness_model_load STATIC src/model_load.cpp ${SHAREDCOPPER_3D_IMPORT_SRCS} )
    target_compile_definitions( core_harness_model_load PRIVATE COMPILE_3D_IMPORT )
    # The real OCCT headers ahead of the core's stub (web/include/occ, on every target's path)
    target_include_directories( core_harness_model_load SYSTEM BEFORE PRIVATE ${SHAREDCOPPER_OCCT_INCLUDE_DIR} )
    target_include_directories( core_harness_model_load PRIVATE
        ${CMAKE_SOURCE_DIR}/include
        ${CMAKE_SOURCE_DIR}
        ${SHAREDCOPPER_3D_IMPORT_DIR}/vrml
        ${SHAREDCOPPER_3D_IMPORT_DIR}/vrml/v1
        ${SHAREDCOPPER_3D_IMPORT_DIR}/vrml/v2
        ${SHAREDCOPPER_3D_IMPORT_DIR}/vrml/x3d
        $<TARGET_PROPERTY:gzip-hpp,INTERFACE_INCLUDE_DIRECTORIES>
        $<TARGET_PROPERTY:picosha2,INTERFACE_INCLUDE_DIRECTORIES>
        )
    target_link_libraries( core_harness_model_load PUBLIC core_harness_sg nlohmann_json ${SHAREDCOPPER_OCCT_LIBRARIES}
                           ${wxWidgets_LIBRARIES} ZLIB::ZLIB )

    add_executable( kicad-web-models src/models_embind.cpp src/model_glb.cpp src/model_scene_name.cpp )
    target_include_directories( kicad-web-models PRIVATE
        ${CMAKE_SOURCE_DIR}/include
        ${CMAKE_SOURCE_DIR}
        $<TARGET_PROPERTY:picosha2,INTERFACE_INCLUDE_DIRECTORIES>
        )
    target_link_libraries( kicad-web-models PRIVATE core_harness_model_load )
    target_link_options( kicad-web-models PRIVATE
        ${SHAREDCOPPER_LINK_COMMON}
        -sINITIAL_MEMORY=128MB
        -lembind -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createKiCadModels
        -sENVIRONMENT=node,worker -sEXIT_RUNTIME=0 -sFORCE_FILESYSTEM=1
        ${SHAREDCOPPER_LINK_JS}
        )
    set_target_properties( kicad-web-models PROPERTIES SUFFIX ".mjs" )
    add_dependencies( kicad-web-core kicad-web-models )

    # The core with OpenCASCADE (plans/pcb-3d-export-b3d3.md): the same core plus kicad-cli's 3D model exports
    # (STEP, STL, GLB and the others: pcb_exports_3d.cpp), with KiCad's STEP exporter, which the core's pcbnew
    # leaves out (pcbnew/CMakeLists.txt, KICAD_WEB_CORE: exporters/step, exporters/u3d). The server's job worker
    # runs it; a browser loads it only to export a 3D model. The exporter's sources are compiled against the real
    # OCCT headers, ahead of the core's version-header stub; nothing else in the core sees them.
    set( SHAREDCOPPER_OCCT_EXPORT_LIBRARIES ${SHAREDCOPPER_OCCT_LIBRARIES} )
    foreach( tk TKDESTL TKDEVRML TKDEGLTF TKDEPLY TKRWMesh )
        find_library( SHAREDCOPPER_OCCT_${tk} NAMES ${tk} REQUIRED )
        list( APPEND SHAREDCOPPER_OCCT_EXPORT_LIBRARIES ${SHAREDCOPPER_OCCT_${tk}} )
    endforeach()

    set( SHAREDCOPPER_STEP_DIR ${CMAKE_SOURCE_DIR}/pcbnew/exporters/step )
    set( SHAREDCOPPER_U3D_DIR ${CMAKE_SOURCE_DIR}/pcbnew/exporters/u3d )
    add_library( core_harness_3d_export STATIC
        ${SHAREDCOPPER_STEP_DIR}/exporter_step.cpp
        ${SHAREDCOPPER_STEP_DIR}/glb_utils.cpp
        ${SHAREDCOPPER_STEP_DIR}/kicad3d_info.cpp
        ${SHAREDCOPPER_STEP_DIR}/pcb_export_jobs_3d.cpp
        ${SHAREDCOPPER_STEP_DIR}/step_pcb_model.cpp
        ${SHAREDCOPPER_STEP_DIR}/KI_XCAFDoc_AssemblyGraph.cxx
        ${SHAREDCOPPER_U3D_DIR}/bit_stream_writer.cpp
        ${SHAREDCOPPER_U3D_DIR}/constants.cpp
        ${SHAREDCOPPER_U3D_DIR}/context_manager.cpp
        ${SHAREDCOPPER_U3D_DIR}/data_block.cpp
        ${SHAREDCOPPER_U3D_DIR}/writer.cpp
        ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_3d.cpp
        ${SHAREDCOPPER_CLI_DIR}/command_pcb_export_idf.cpp
        )
    target_include_directories( core_harness_3d_export SYSTEM BEFORE PRIVATE ${SHAREDCOPPER_OCCT_INCLUDE_DIR} )
    target_include_directories( core_harness_3d_export PRIVATE
        $<TARGET_PROPERTY:pcbnew_kiface_objects,INCLUDE_DIRECTORIES>
        ${CMAKE_SOURCE_DIR}/3d-viewer
        ${CMAKE_SOURCE_DIR}/kicad
        $<TARGET_PROPERTY:gzip-hpp,INTERFACE_INCLUDE_DIRECTORIES>
        $<TARGET_PROPERTY:picosha2,INTERFACE_INCLUDE_DIRECTORIES>
        )
    target_compile_definitions( core_harness_3d_export PRIVATE
        $<TARGET_PROPERTY:pcbnew_kiface_objects,COMPILE_DEFINITIONS> )
    # (OCCT's memory report calls mallinfo(), which mimalloc lacks: web/stubs/mallinfo_stub.c)
    find_library( SHAREDCOPPER_MALLINFO_LIBRARY NAMES mallinfo REQUIRED )
    target_link_libraries( core_harness_3d_export PUBLIC core_harness_common ${SHAREDCOPPER_OCCT_EXPORT_LIBRARIES}
                           ${SHAREDCOPPER_MALLINFO_LIBRARY} )
    add_dependencies( core_harness_3d_export pcbnew_kiface_objects )

    add_executable( kicad-web-core-mcad src/embind.cpp src/embind_sch.cpp src/pcb_exports_3d.cpp )
    target_include_directories( kicad-web-core-mcad SYSTEM BEFORE PRIVATE ${SHAREDCOPPER_OCCT_INCLUDE_DIR} )
    target_include_directories( kicad-web-core-mcad PRIVATE
        ${CMAKE_SOURCE_DIR}/include
        ${CMAKE_SOURCE_DIR}/pcbnew
        ${CMAKE_SOURCE_DIR}/common
        ${CMAKE_SOURCE_DIR}/3d-viewer
        ${CMAKE_BINARY_DIR}
        ${CMAKE_BINARY_DIR}/pcbnew
        ${CMAKE_SOURCE_DIR}/kicad
        )
    target_link_libraries( kicad-web-core-mcad PRIVATE core_harness_common core_harness_3d_export core_harness_model_load
                           pcbnew_core_registrars )
    # (Its threads: KiCad's pool, as many again for OpenCASCADE's (pcb_exports_3d.cpp), and a few besides. A page can't
    # start more than these.)
    target_link_options( kicad-web-core-mcad PRIVATE
        ${SHAREDCOPPER_LINK_COMMON}
        "-sPTHREAD_POOL_SIZE=2*Math.min(8,globalThis.navigator?.hardwareConcurrency??4)+4"
        -lembind -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createKiCadCore
        -sENVIRONMENT=node,worker -sEXIT_RUNTIME=0 -sFORCE_FILESYSTEM=1
        ${SHAREDCOPPER_LINK_JS}
        )
    set_target_properties( kicad-web-core-mcad PROPERTIES SUFFIX ".mjs" )
    add_dependencies( kicad-web-core kicad-web-core-mcad )
endif()
