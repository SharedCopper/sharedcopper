/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper core harness: program and kiface setup without any GUI.
 *
 * Mirrors what kicad-cli does before running a PCB job (kicad/kicad_cli.cpp PGM_KICAD::OnPgmInit
 * and pcbnew/pcbnew.cpp IFACE::OnKifaceStart), minus the parts that belong to the desktop
 * application: the job handler (the board export jobs run through pcb_exports.h instead), API handlers and
 * git merge drivers. The other faces and the jobs pcbnew's face runs are the
 * program's (HeadlessFaces()).
 * The program/kiface shape follows KiCad's qa/qa_utils/test_app_main.cpp.
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "headless_app.h"
#include "headless_program.h"

#include <3d_viewer/eda_3d_viewer_settings.h>
#include <footprint_editor_settings.h>
#include <kiface_base.h>
#include <kiway.h>
#include <libraries/library_manager.h>
#include <pcbnew_settings.h>
#include <pgm_base.h>
#include <settings/kicad_settings.h>
#include <settings/settings_manager.h>


namespace
{

struct HEADLESS_KIFACE : public KIFACE_BASE
{
    HEADLESS_KIFACE() :
            KIFACE_BASE( "pcbnew", KIWAY::FACE_PCB )
    {
    }

    bool OnKifaceStart( PGM_BASE* aProgram, int aCtlBits, KIWAY* aKiway ) override
    {
        // Same order as pcbnew's IFACE::OnKifaceStart: editor settings first, then the kiface's
        // own settings, so legacy-config migration finds the stores it moves values into.
        InitSettings( new PCBNEW_SETTINGS );

        SETTINGS_MANAGER& mgr = aProgram->GetSettingsManager();
        mgr.RegisterSettings( new FOOTPRINT_EDITOR_SETTINGS );
        mgr.RegisterSettings( new EDA_3D_VIEWER_SETTINGS );    // pcb render's defaults
        mgr.RegisterSettings( KifaceSettings() );

        return start_common( aCtlBits );
    }

    wxWindow* CreateKiWindow( wxWindow* aParent, int aClassId, KIWAY* aKiway,
                              int aCtlBits = 0 ) override
    {
        return nullptr;
    }

    void* IfaceOrAddress( int aDataId ) override { return nullptr; }

    // kicad-cli's commands send their jobs here
    int HandleJob( JOB* aJob, REPORTER* aReporter, PROGRESS_REPORTER* aProgressReporter ) override
    {
        return SHAREDCOPPER::HeadlessFaces().job( aJob, aReporter, aProgressReporter );
    }
};


/// A KIWAY whose faces are the statically linked headless kifaces: pcbnew, and the program's others.
struct HEADLESS_KIWAY : public KIWAY
{
    HEADLESS_KIWAY() :
            KIWAY( KFCTL_CLI )
    {
    }

    KIFACE* KiFACE( FACE_T aFaceId, bool doLoad = true ) override
    {
        switch( aFaceId )
        {
        case FACE_PCB: return &Kiface();
        default:       return SHAREDCOPPER::HeadlessFaces().face( aFaceId );
        }
    }
};


HEADLESS_KIFACE            g_kiface;
SHAREDCOPPER::HEADLESS_PGM g_program;
HEADLESS_KIWAY*            g_kiway = nullptr;
bool                       g_started = false;

} // namespace


KIFACE_BASE& Kiface()
{
    return g_kiface;
}


// The single-project manager: Prj() calls inside this link image resolve here, as in kicad-cli.
PROJECT& Prj()
{
    return g_kiway->Prj();
}


KIWAY* SHAREDCOPPER::HeadlessKiway()
{
    return g_kiway;
}


bool SHAREDCOPPER::StartHeadless( int aArgc, char** aArgv, wxString* aError )
{
    if( g_started )
        return true;

    if( !StartHeadlessProgram( g_program, aArgc, aArgv, aError ) )
        return false;

    // The program's own settings: the library manager asks them whether to add the packages' libraries
    Pgm().GetSettingsManager().RegisterSettings( new KICAD_SETTINGS );

    g_kiway = new HEADLESS_KIWAY;
    Pgm().GetSettingsManager().SetKiway( g_kiway );

    if( !g_kiface.OnKifaceStart( &Pgm(), KFCTL_CLI, g_kiway ) )
    {
        *aError = wxS( "kiface start failed" );
        return false;
    }

    // kicad-cli starts a face when a job first asks for it; these start up front.
    if( !HeadlessFaces().start( Pgm(), *g_kiway ) )
    {
        *aError = wxS( "eeschema/cvpcb kiface start failed" );
        return false;
    }

    Pgm().GetLibraryManager().LoadGlobalTables();

    g_started = true;
    return true;
}
