/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper core harness: a headless program's start (see headless_program.h).
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "headless_program.h"

#include <clocale>

#include <kiplatform/app.h>
#include <kiplatform/environment.h>

#include <wx/app.h>
#include <wx/gdicmn.h>
#include <wx/init.h>
#include <wx/log.h>


bool SHAREDCOPPER::StartHeadlessProgram( PGM_BASE& aProgram, int aArgc, char** aArgv, wxString* aError )
{
    SetPgm( &aProgram );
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

    return true;
}
