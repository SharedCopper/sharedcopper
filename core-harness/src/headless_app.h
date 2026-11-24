/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * KiCadWeb core harness: headless program setup (see headless_app.cpp).
 */

#ifndef KICADWEB_HEADLESS_APP_H
#define KICADWEB_HEADLESS_APP_H

#include <wx/string.h>

class KIWAY;

namespace KICADWEB
{
/// Initialise wx, PGM_BASE and the headless kifaces (pcbnew, eeschema, cvpcb's footprint services)
/// once, like kicad-cli does before a job.
bool StartHeadless( int aArgc, char** aArgv, wxString* aError );

/// The program's KIWAY: its faces are the statically linked headless kifaces.
KIWAY* HeadlessKiway();
} // namespace KICADWEB

#endif
