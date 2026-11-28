/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb core harness: program and kiface setup without any GUI.
 *
 * Mirrors what kicad-cli does before running a PCB job (kicad/kicad_cli.cpp PGM_KICAD::OnPgmInit
 * and pcbnew/pcbnew.cpp IFACE::OnKifaceStart), minus the parts that belong to the desktop
 * application: the job handler (the board export jobs run through pcb_exports.h instead), API handlers,
 * git merge drivers and the 3D viewer settings.
 * The program/kiface shape follows KiCad's qa/qa_utils/test_app_main.cpp.
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "headless_app.h"
#include "pcb_exports.h"
#include "schematic.h"

#include <clocale>

#include <footprint_editor_settings.h>
#include <kiface_base.h>
#include <kiplatform/app.h>
#include <kiplatform/environment.h>
#include <kiway.h>
#include <libraries/library_manager.h>
#include <pcbnew_settings.h>
#include <pgm_base.h>
#include <settings/settings_manager.h>

#include <wx/app.h>
#include <wx/gdicmn.h>
#include <wx/init.h>
#include <wx/log.h>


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
        mgr.RegisterSettings( KifaceSettings() );

        return start_common( aCtlBits );
    }

    wxWindow* CreateKiWindow( wxWindow* aParent, int aClassId, KIWAY* aKiway,
                              int aCtlBits = 0 ) override
    {
        return nullptr;
    }

    void* IfaceOrAddress( int aDataId ) override { return nullptr; }

    // kicad-cli's board export commands send their jobs here (pcb_exports.h)
    int HandleJob( JOB* aJob, REPORTER* aReporter, PROGRESS_REPORTER* aProgressReporter ) override
    {
        return KICADWEB::RunPcbJob( aJob, aReporter, aProgressReporter );
    }
};


/// A KIWAY whose faces are the statically linked headless kifaces: pcbnew, eeschema, and cvpcb's
/// footprint services (which ERC and the netlist exporters ask for).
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
        case FACE_PCB:   return &Kiface();
        case FACE_SCH:   return KICADWEB::SchKiface();
        case FACE_CVPCB: return KICADWEB::CvpcbKiface();
        default:         return nullptr;
        }
    }
};


struct HEADLESS_PGM : public PGM_BASE
{
    void MacOpenFile( const wxString& aFileName ) override {}
};


HEADLESS_KIFACE g_kiface;
HEADLESS_PGM    g_program;
HEADLESS_KIWAY* g_kiway = nullptr;
bool            g_started = false;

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


KIWAY* KICADWEB::HeadlessKiway()
{
    return g_kiway;
}


bool KICADWEB::StartHeadless( int aArgc, char** aArgv, wxString* aError )
{
    if( g_started )
        return true;

    SetPgm( &g_program );
    KIPLATFORM::ENV::Init();

    if( !KIPLATFORM::APP::Init() )
    {
        *aError = wxS( "KIPLATFORM::APP::Init failed" );
        return false;
    }

    wxApp::SetInstance( new wxAppConsole );

    if( !wxInitialize( aArgc, aArgv ) )
    {
        *aError = wxS( "wxInitialize failed" );
        return false;
    }

    // The C library converts characters as UTF-8 (wx formats text through it: in the "C" locale musl
    // cannot convert a non-ASCII character, and wxString::Format() of "Updated 100µF from C1 to C6."
    // came out empty in wasm while native glibc wrote it); numbers keep the "C" locale's format.
    std::setlocale( LC_CTYPE, "C.UTF-8" );

    // Named colours (a stackup layer's "White") resolve through wx's colour database, which the GUI ports' stock
    // objects module creates at start-up and the wasm port's console start does not (a stackup exported from wasm
    // had every named colour black)
    if( !wxTheColourDatabase )
        wxTheColourDatabase = new wxColourDatabase;

    // Log to stderr, never to a dialog.
    wxLog::SetActiveTarget( new wxLogStderr );

    if( !Pgm().InitPgm( true ) )
    {
        *aError = wxS( "PGM_BASE::InitPgm failed" );
        return false;
    }

    g_kiway = new HEADLESS_KIWAY;
    Pgm().GetSettingsManager().SetKiway( g_kiway );

    if( !g_kiface.OnKifaceStart( &Pgm(), KFCTL_CLI, g_kiway ) )
    {
        *aError = wxS( "kiface start failed" );
        return false;
    }

    // kicad-cli starts a face when a job first asks for it; these start up front.
    if( !KICADWEB::SchKiface()->OnKifaceStart( &Pgm(), KFCTL_CLI, g_kiway )
        || !KICADWEB::CvpcbKiface()->OnKifaceStart( &Pgm(), KFCTL_CLI, g_kiway ) )
    {
        *aError = wxS( "eeschema/cvpcb kiface start failed" );
        return false;
    }

    Pgm().GetLibraryManager().LoadGlobalTables();

    g_started = true;
    return true;
}
