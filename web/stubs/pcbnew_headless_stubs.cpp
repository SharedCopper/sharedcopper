/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb headless core: definitions for editor-only symbols that core code references on
 * paths a headless program never takes. Each one says what it is if it ever runs.
 * Compiled into the core harness (core-harness/CMakeLists.txt), native and wasm alike.
 */

#include <cstdio>
#include <cstdlib>

#include <pcb_edit_frame.h>
#include <3d_cache/3d_cache.h>
#include <3d_viewer/eda_3d_viewer_settings.h>


[[noreturn]] static void headlessUnreachable( const char* aWhat )
{
    fprintf( stderr, "KiCadWeb headless core: %s is editor-only and not available\n", aWhat );
    abort();
}


// zone_filler_tool.cpp calls this only with an editor frame (FillAllZones with aHeadless false).
void PCB_EDIT_FRAME::UpdateUserInterface()
{
    headlessUnreachable( "PCB_EDIT_FRAME::UpdateUserInterface" );
}


// zone_filler_tool.cpp offers this from an infobar link, only with an editor frame.
void PCB_EDIT_FRAME::ShowBoardSetupDialog( const wxString& aInitialPage, wxWindow* aParent )
{
    headlessUnreachable( "PCB_EDIT_FRAME::ShowBoardSetupDialog" );
}


// The ODB++ exporter asks the 3D model cache for models; the web core has no 3D cache
// (PROJECT_PCB::Get3DCacheManager returns null under KICAD_WEB_CORE).
S3DMODEL* S3D_CACHE::GetModel( const wxString& aModelFileName, const wxString& aBasePath,
                               std::vector<const EMBEDDED_FILES*> aEmbeddedFilesStack )
{
    headlessUnreachable( "S3D_CACHE::GetModel" );
}


// pcbnew_settings.cpp names EDA_3D_VIEWER_SETTINGS in GetAppSettings<>() during legacy-config
// migration, which needs the class's typeinfo. Defining its key function emits that typeinfo; the
// 3D viewer settings are never registered or constructed in the headless core, so
// GetAppSettings<EDA_3D_VIEWER_SETTINGS>() finds nothing there.
bool EDA_3D_VIEWER_SETTINGS::MigrateFromLegacy( wxConfigBase* aLegacyConfig )
{
    return false;
}
