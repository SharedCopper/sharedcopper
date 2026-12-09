/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper platform layer for KiCad's kiplatform library (browser / Node, Emscripten).
 * Derived from KiCad libs/kiplatform/os/unix/app.cpp (Copyright The KiCad Developers,
 * GPL-3.0-or-later) with the GLib parts removed. Built through KiCad patch 0004
 * (KICAD_WEB_LAYER), so it stays under KiCad's license.
 */

#include <kiplatform/app.h>

#include <unistd.h>

#include <wx/string.h>


bool KIPLATFORM::APP::Init()
{
    return true;
}


void KIPLATFORM::APP::EnableDarkMode( bool aForce )
{
}


bool KIPLATFORM::APP::AttachConsole( bool aTryAlloc )
{
    return true;
}


bool KIPLATFORM::APP::IsOperatingSystemUnsupported()
{
    return false;
}


bool KIPLATFORM::APP::RegisterApplicationRestart( const wxString& aCommandLine )
{
    return true;
}


bool KIPLATFORM::APP::UnregisterApplicationRestart()
{
    return true;
}


bool KIPLATFORM::APP::SupportsShutdownBlockReason()
{
    return false;
}


void KIPLATFORM::APP::RemoveShutdownBlockReason( wxWindow* aWindow )
{
}


void KIPLATFORM::APP::SetShutdownBlockReason( wxWindow* aWindow, const wxString& aReason )
{
}


void KIPLATFORM::APP::ForceTimerMessagesToBeCreatedIfNecessary()
{
}


void KIPLATFORM::APP::AddDynamicLibrarySearchPath( const wxString& aPath )
{
}


bool KIPLATFORM::APP::SetCurrentThreadPriority( bool aRaise )
{
    // Web Workers have no scheduling priority.
    return false;
}


void KIPLATFORM::APP::TerminateWithCode( int aExitCode )
{
    _exit( aExitCode );
}
