/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper platform layer for KiCad's kiplatform library (browser / Node, Emscripten).
 * Replaces KiCad libs/kiplatform/os/unix/printing.cpp (GTK + Poppler); printing belongs to
 * the browser UI, not the core. Built through KiCad patch 0004 (KICAD_WEB_LAYER).
 */

#include <printing.h>

namespace KIPLATFORM
{
namespace PRINTING
{
    PRINT_RESULT PrintPDF( const std::string& aFile, int aCurrentPage )
    {
        return PRINT_RESULT::UNSUPPORTED;
    }

    void ResetPrintToFilePath( wxPrintData& aData )
    {
    }
} // namespace PRINTING
} // namespace KIPLATFORM
