/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper headless core: definitions for editor-only symbols that core code references on
 * paths a headless program never takes. Each one says what it is if it ever runs.
 * Compiled into the core harness (core-harness/CMakeLists.txt), native and wasm alike.
 */

#include <cstdio>
#include <cstdlib>

#include <api/api_handler_pcb.h>
#include <pcb_edit_frame.h>
#include <widgets/appearance_controls.h>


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



// pcbnew/api/api_handler_pcb.cpp (a plugin's commands, core-harness/src/plugin_board.cpp) calls these with a frame.
void PCB_EDIT_FRAME::LoadDrawingSheet()
{
    headlessUnreachable( "PCB_EDIT_FRAME::LoadDrawingSheet" );
}


void PCB_EDIT_FRAME::SetCurrentVariant( const wxString& aVariantName )
{
    headlessUnreachable( "PCB_EDIT_FRAME::SetCurrentVariant" );
}


void PCB_EDIT_FRAME::UpdateVariantSelectionCtrl()
{
    headlessUnreachable( "PCB_EDIT_FRAME::UpdateVariantSelectionCtrl" );
}


void PCB_EDIT_FRAME::StartCrossProbeFlash( const std::vector<BOARD_ITEM*>& aItems )
{
    headlessUnreachable( "PCB_EDIT_FRAME::StartCrossProbeFlash" );
}


void PCB_EDIT_FRAME::HandleRemoteNetHighlight( const std::vector<wxString>& aNetNames )
{
    headlessUnreachable( "PCB_EDIT_FRAME::HandleRemoteNetHighlight" );
}


void APPEARANCE_CONTROLS::OnBoardChanged()
{
    headlessUnreachable( "APPEARANCE_CONTROLS::OnBoardChanged" );
}


// Its long tasks (api_handler_pcb_tasks.cpp, on KiCad's task scheduler), which no plugin can start here: they are not
// among plugin_board.cpp's commands.
HANDLER_RESULT<kiapi::common::tasks::StartTaskResponse>
API_HANDLER_PCB::handleStartRefillZonesTask( const HANDLER_CONTEXT<kiapi::board::tasks::StartRefillZonesTask>& aCtx )
{
    headlessUnreachable( "API_HANDLER_PCB::handleStartRefillZonesTask" );
}


HANDLER_RESULT<kiapi::common::tasks::StartTaskResponse>
API_HANDLER_PCB::handleStartDrcTask( const HANDLER_CONTEXT<kiapi::board::tasks::StartDrcTask>& aCtx )
{
    headlessUnreachable( "API_HANDLER_PCB::handleStartDrcTask" );
}


HANDLER_RESULT<kiapi::board::tasks::DrcTaskResult>
API_HANDLER_PCB::handleGetDrcTaskResult( const HANDLER_CONTEXT<kiapi::board::tasks::GetDrcTaskResult>& aCtx )
{
    headlessUnreachable( "API_HANDLER_PCB::handleGetDrcTaskResult" );
}
