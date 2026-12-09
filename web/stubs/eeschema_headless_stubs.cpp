/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper headless core: definitions for eeschema symbols whose real implementation needs a
 * library the web core does not have. Compiled into the core harness (core-harness/CMakeLists.txt,
 * with eeschema's headers), native and wasm alike.
 */

#include <cstdio>
#include <cstdlib>

#include <wx/string.h>

#include <sch_edit_frame.h>
#include <sch_sheet_path.h>
#include <sim/simulator.h>
#include <sim/spice_simulator.h>
#include <widgets/hierarchy_pane.h>

class KIWAY;
class wxWindow;

// eeschema/dialogs/panel_sym_lib_table.h (its header needs the dialog's generated base class).
void InvokeSchEditSymbolLibTable( KIWAY* aKiway, wxWindow* aParent );


[[noreturn]] static void headlessUnreachable( const char* aWhat )
{
    fprintf( stderr, "SharedCopper headless core: %s is editor-only and not available\n", aWhat );
    abort();
}


// The editor frames are linked (engine code dynamic_casts to them: SCH_COMMIT, items' GetMsgPanelInfo,
// ERC), and their event tables keep these alive; the frames themselves are never created headless.
void HIERARCHY_PANE::UpdateHierarchyTree( bool aClear )
{
    headlessUnreachable( "HIERARCHY_PANE::UpdateHierarchyTree" );
}


void HIERARCHY_PANE::UpdateHierarchySelection()
{
    headlessUnreachable( "HIERARCHY_PANE::UpdateHierarchySelection" );
}


void InvokeSchEditSymbolLibTable( KIWAY* aKiway, wxWindow* aParent )
{
    headlessUnreachable( "InvokeSchEditSymbolLibTable" );
}


// eeschema/dialogs/dialog_annotate.cpp: the frame's Annotate dialog, which ReadyToNetlist() opens
// (reached through BACK_ANNOTATE's frame path; without a frame it checks annotation itself).
int SCH_EDIT_FRAME::ModalAnnotate( const wxString& aMessage )
{
    headlessUnreachable( "SCH_EDIT_FRAME::ModalAnnotate" );
}


// eeschema/sim/spice_simulator.cpp makes an NGSPICE, which loads the ngspice shared library; the
// web core has no ngspice (spice_simulator.cpp and ngspice.cpp are out of its source set). This is
// what the desktop returns when ngspice cannot be loaded: no simulator. The one engine caller,
// KIBIS (IBIS models), then throws "Could not create simulator instance".
std::shared_ptr<SPICE_SIMULATOR> SIMULATOR::CreateInstance( const std::string& )
{
    return nullptr;
}
