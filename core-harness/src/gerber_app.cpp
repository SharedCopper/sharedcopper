/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper Gerber viewer: program and kiface set-up without any GUI (see gerber_app.h). Follows gerbview.cpp's
 * IFACE::OnKifaceStart, without the job handler: the module calls what the jobs call.
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "gerber_app.h"
#include "headless_program.h"

#include <gerbview_settings.h>
#include <kiface_base.h>
#include <kiway.h>
#include <pgm_base.h>
#include <settings/settings_manager.h>


namespace
{
struct GERBER_KIFACE : public KIFACE_BASE
{
    GERBER_KIFACE() :
            KIFACE_BASE( "gerbview", KIWAY::FACE_GERBVIEW )
    {
    }

    bool OnKifaceStart( PGM_BASE* aProgram, int aCtlBits, KIWAY* ) override
    {
        InitSettings( new GERBVIEW_SETTINGS );
        aProgram->GetSettingsManager().RegisterSettings( KifaceSettings() );
        return start_common( aCtlBits );
    }

    wxWindow* CreateKiWindow( wxWindow*, int, KIWAY*, int = 0 ) override { return nullptr; }
    void*     IfaceOrAddress( int ) override { return nullptr; }
};


struct GERBER_KIWAY : public KIWAY
{
    GERBER_KIWAY() :
            KIWAY( KFCTL_CLI )
    {
    }

    KIFACE* KiFACE( FACE_T aFaceId, bool = true ) override
    {
        return aFaceId == FACE_GERBVIEW ? &Kiface() : nullptr;
    }
};


GERBER_KIFACE              g_kiface;
SHAREDCOPPER::HEADLESS_PGM g_program;
GERBER_KIWAY*              g_kiway = nullptr;
bool                       g_started = false;
} // namespace


KIFACE_BASE& Kiface()
{
    return g_kiface;
}


PROJECT& Prj()
{
    return g_kiway->Prj();
}


bool SHAREDCOPPER::StartGerber( int aArgc, char** aArgv, wxString* aError )
{
    if( g_started )
        return true;

    if( !StartHeadlessProgram( g_program, aArgc, aArgv, aError ) )
        return false;

    g_kiway = new GERBER_KIWAY;
    Pgm().GetSettingsManager().SetKiway( g_kiway );

    if( !g_kiface.OnKifaceStart( &Pgm(), KFCTL_CLI, g_kiway ) )
    {
        *aError = wxS( "kiface start failed" );
        return false;
    }

    g_started = true;
    return true;
}
