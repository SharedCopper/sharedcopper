/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper headless core: definitions for editor-only symbols that core code references on
 * paths a headless program never takes. Each one says what it is if it ever runs.
 * Compiled into the core harness (core-harness/CMakeLists.txt), native and wasm alike.
 */

#include <cstdio>
#include <cstdlib>

#include <pcb_edit_frame.h>


[[noreturn]] static void headlessUnreachable( const char* aWhat )
{
    fprintf( stderr, "SharedCopper headless core: %s is editor-only and not available\n", aWhat );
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

