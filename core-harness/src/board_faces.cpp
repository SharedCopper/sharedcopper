/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the board module's faces (headless_app.h). kicad-web-board is kicad-web-core without the
 * schematic: a page that shows a board alone loads it. It has pcbnew's face only, no schematic project
 * or self-check, and no jobs (kicad-cli's exports run on the server, in the full core).
 */

#include "headless_app.h"

#include <cli/exit_codes.h>


const SHAREDCOPPER::HEADLESS_FACES& SHAREDCOPPER::HeadlessFaces()
{
    static const HEADLESS_FACES faces = {
        []( KIWAY::FACE_T ) -> KIFACE* { return nullptr; },
        []( PGM_BASE&, KIWAY& ) { return true; },
        []( JOB*, REPORTER*, PROGRESS_REPORTER* ) { return int( CLI::EXIT_CODES::ERR_UNKNOWN ); },
        nullptr,
        nullptr,
        nullptr,
        nullptr,
        nullptr,
    };

    return faces;
}
