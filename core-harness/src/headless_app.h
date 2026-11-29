/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * KiCadWeb core harness: headless program setup (see headless_app.cpp).
 */

#ifndef KICADWEB_HEADLESS_APP_H
#define KICADWEB_HEADLESS_APP_H

#include <kiway.h>
#include <wx/string.h>

class JOB;
class PGM_BASE;
class PROGRESS_REPORTER;
class REPORTER;

namespace KICADWEB
{
/// Initialise wx, PGM_BASE and the headless kifaces (pcbnew's, and the program's HeadlessFaces())
/// once, like kicad-cli does before a job.
bool StartHeadless( int aArgc, char** aArgv, wxString* aError );

/// The program's KIWAY: its faces are the statically linked headless kifaces.
KIWAY* HeadlessKiway();

/// What a program links besides pcbnew's face; each program defines HeadlessFaces() once (the core and the
/// command line: headless_faces.cpp; the importer module: import_embind.cpp).
struct HEADLESS_FACES
{
    /// The other faces (eeschema, cvpcb's footprint services), or nullptr
    KIFACE* ( *face )( KIWAY::FACE_T aFace );
    /// Start them
    bool ( *start )( PGM_BASE& aProgram, KIWAY& aKiway );
    /// The jobs sent to pcbnew's face
    int ( *job )( JOB* aJob, REPORTER* aReporter, PROGRESS_REPORTER* aProgressReporter );
};

const HEADLESS_FACES& HeadlessFaces();
} // namespace KICADWEB

#endif
