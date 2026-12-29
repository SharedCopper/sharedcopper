/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper Gerber viewer: the program's start (kicad-web-gerber). As headless_app.h, with gerbview's face.
 */

#ifndef SHAREDCOPPER_GERBER_APP_H
#define SHAREDCOPPER_GERBER_APP_H

#include <wx/string.h>

namespace SHAREDCOPPER
{
/// Initialise wx, PGM_BASE, and gerbview's settings, once.
bool StartGerber( int aArgc, char** aArgv, wxString* aError );
} // namespace SHAREDCOPPER

#endif
