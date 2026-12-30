/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * SharedCopper core harness: headless program setup (see headless_app.cpp).
 */

#ifndef SHAREDCOPPER_HEADLESS_APP_H
#define SHAREDCOPPER_HEADLESS_APP_H

#include <kiway.h>
#include <nlohmann/json_fwd.hpp>
#include <wx/string.h>

#include <optional>
#include <string>

class JOB;
class NETLIST;
class PGM_BASE;
class PROJECT;
class PROGRESS_REPORTER;
class REPORTER;

namespace SHAREDCOPPER
{
/// Initialise wx, PGM_BASE and the headless kifaces (pcbnew's, and the program's HeadlessFaces())
/// once, like kicad-cli does before a job.
bool StartHeadless( int aArgc, char** aArgv, wxString* aError );

/// The program's KIWAY: its faces are the statically linked headless kifaces.
KIWAY* HeadlessKiway();

/// What a program links besides pcbnew's face; each program defines HeadlessFaces() once (the core and the
/// command line: headless_faces.cpp; the board module, without eeschema: board_faces.cpp; the importer
/// module: import_embind.cpp). The board's code reaches the schematic only through here, so a program
/// without it links none of eeschema.
struct HEADLESS_FACES
{
    /// The other faces (eeschema, cvpcb's footprint services), or nullptr
    KIFACE* ( *face )( KIWAY::FACE_T aFace );
    /// Start them
    bool ( *start )( PGM_BASE& aProgram, KIWAY& aKiway );
    /// The jobs sent to pcbnew's face
    int ( *job )( JOB* aJob, REPORTER* aReporter, PROGRESS_REPORTER* aProgressReporter );
    /// An open schematic's project (sch_netlist.h SchProject), or nullptr without the schematic
    PROJECT* ( *schProject )( int aSch );
    /// The eeschema face's self-check, JSON (schematic.h SchSelfCheck), or nullptr without it
    std::string ( *schSelfCheck )();
    /// A board changed (a commit): the schematics it serves draw their decoupling links again
    /// (decoupling_common.h SchDecouplingBoardChanged), or nullptr without the schematic
    void ( *schBoardChanged )( int aBoard );
    /// Its drawing sheet files changed: every open schematic draws its sheet again (sch_viewer.h
    /// SchViewerDrawingSheetsChanged), or nullptr without the schematic
    void ( *schDrawingSheetsChanged )();
    /// An open schematic's netlist, for the DRC's parity tests (project_libs.h ReadSchematicNetlist), or nullptr without it
    std::optional<nlohmann::json> ( *schNetlist )( int aSch, bool aAllowDuplicateSheetNames, NETLIST& aNetlist,
                                                   const wxString& aNotAnnotatedMessage );
};

const HEADLESS_FACES& HeadlessFaces();
} // namespace SHAREDCOPPER

#endif
