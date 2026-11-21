/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * KiCadWeb core harness: headless program setup (see headless_app.cpp).
 */

#ifndef KICADWEB_HEADLESS_APP_H
#define KICADWEB_HEADLESS_APP_H

#include <wx/string.h>

namespace KICADWEB
{
/// Initialise wx, PGM_BASE and the headless pcbnew kiface once, like kicad-cli does before a job.
bool StartHeadless( int aArgc, char** aArgv, wxString* aError );
} // namespace KICADWEB

#endif
