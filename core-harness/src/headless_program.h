/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper core harness: what every headless program starts with, whichever of KiCad's faces it has
 * (headless_app.cpp: pcbnew's and the others; gerber_app.cpp: gerbview's).
 */

#ifndef SHAREDCOPPER_HEADLESS_PROGRAM_H
#define SHAREDCOPPER_HEADLESS_PROGRAM_H

#include <pgm_base.h>

#include <wx/string.h>

namespace SHAREDCOPPER
{
struct HEADLESS_PGM : public PGM_BASE
{
    void MacOpenFile( const wxString& aFileName ) override {}
};

/// wx without a GUI, its log on stderr, UTF-8 text, and PGM_BASE's settings. What comes after it is the
/// program's: a KIWAY and its faces.
bool StartHeadlessProgram( PGM_BASE& aProgram, int aArgc, char** aArgv, wxString* aError );
} // namespace SHAREDCOPPER

#endif
