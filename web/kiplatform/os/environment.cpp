/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper platform layer for KiCad's kiplatform library (browser / Node, Emscripten).
 * Derived from KiCad libs/kiplatform/os/unix/environment.cpp (Copyright The KiCad Developers,
 * GPL-3.0-or-later) with the GLib/GIO parts removed. Built through KiCad patch 0004
 * (KICAD_WEB_LAYER), so it stays under KiCad's license.
 */

#include <kiplatform/environment.h>

#include <wx/filefn.h>
#include <wx/filename.h>
#include <wx/utils.h>

// The web core runs on Emscripten's virtual filesystem. The harness sets HOME and the XDG
// variables before KiCad starts; these follow GLib's XDG rules without GLib.
static wxString xdgDir( const wxString& aVar, const wxString& aHomeRelative )
{
    wxString dir;

    if( wxGetEnv( aVar, &dir ) && !dir.IsEmpty() )
        return dir;

    wxString home;

    if( !wxGetEnv( wxT( "HOME" ), &home ) || home.IsEmpty() )
        home = wxT( "/home/web_user" );

    return home + wxT( "/" ) + aHomeRelative;
}


void KIPLATFORM::ENV::Init()
{
}


bool KIPLATFORM::ENV::MoveToTrash( const wxString& aPath, wxString& aError )
{
    if( wxRemoveFile( aPath ) )
        return true;

    aError = wxT( "could not remove " ) + aPath;
    return false;
}


bool KIPLATFORM::ENV::IsNetworkPath( const wxString& aPath )
{
    return false;
}


bool KIPLATFORM::ENV::IsRemovablePath( const wxString& aPath )
{
    return false;
}


wxString KIPLATFORM::ENV::GetDocumentsPath()
{
    return xdgDir( wxT( "XDG_DATA_HOME" ), wxT( ".local/share" ) );
}


wxString KIPLATFORM::ENV::GetUserConfigPath()
{
    return xdgDir( wxT( "XDG_CONFIG_HOME" ), wxT( ".config" ) );
}


wxString KIPLATFORM::ENV::GetUserDataPath()
{
    return xdgDir( wxT( "XDG_DATA_HOME" ), wxT( ".local/share" ) );
}


wxString KIPLATFORM::ENV::GetUserLocalDataPath()
{
    return GetUserDataPath();
}


wxString KIPLATFORM::ENV::GetUserCachePath()
{
    return xdgDir( wxT( "XDG_CACHE_HOME" ), wxT( ".cache" ) );
}


bool KIPLATFORM::ENV::GetSystemProxyConfig( const wxString& aURL, PROXY_CONFIG& aCfg )
{
    return false;
}


bool KIPLATFORM::ENV::VerifyFileSignature( const wxString& aPath )
{
    return true;
}


wxString KIPLATFORM::ENV::GetAppUserModelId()
{
    return wxEmptyString;
}


void KIPLATFORM::ENV::SetAppDetailsForWindow( wxWindow* aWindow, const wxString& aRelaunchCommand,
                                              const wxString& aRelaunchDisplayName )
{
}


wxString KIPLATFORM::ENV::GetCommandLineStr()
{
    return wxEmptyString;
}


void KIPLATFORM::ENV::AddToRecentDocs( const wxString& aPath )
{
}
