/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the symbol editor's canvas. One symbol of a library document (sym_library.h), one unit and body
 * style of it, drawn as SYMBOL_EDIT_FRAME draws it. It is a schematic viewer (sch_viewer.cpp) that shows a
 * library's symbol in place of a sheet: its handles are the schematic viewer's, and so are the camera, render,
 * pixel, statistics and SchViewerConfigure() calls (sch_viewer.h).
 */

#ifndef SHAREDCOPPER_SYM_VIEWER_H
#define SHAREDCOPPER_SYM_VIEWER_H

#include <string>

class LIB_SYMBOL;

namespace SHAREDCOPPER
{
/// A viewer of the library behind @a aLib, showing no symbol yet. @a aCanvasKey as SchViewerCreate()'s.
/// @return a handle, or 0 (SchViewerGpuError() says why for WebGPU). A library has one viewer at a time.
int SymViewerCreate( int aLib, int aWidth, int aHeight, int aCanvasKey );

void SymViewerFreeAllOf( int aLib );

/// Show a symbol (its KIID; "" for none), and which unit and body style of it (from 1). Zooms to fit when the
/// symbol is another one than before. False if the library has no such symbol.
bool SymViewerShow( int aViewer, const std::string& aKiid, int aUnit, int aBodyStyle );

/// What is shown: {"kiid" ("" for none), "unit", "bodyStyle"}
std::string SymViewerShown( int aViewer );

/// The symbol editor's View menu, as JSON, every key optional: {"pinTypes": the pins' electrical types,
/// "hiddenPins", "hiddenFields", "pinAltIcons", "dimDerived": a derived symbol's pins and graphics, which are its
/// parent's, dimmed}. KiCad's defaults: all but "pinAltIcons" on.
void SymViewerSetDisplay( int aViewer, const std::string& aJson );

/// Around a change of the library (sym_library.cpp): the view lets go of the items, and shows the symbol again,
/// or nothing if it is gone. Suspends nest.
void SymViewerSuspend( int aLib );
void SymViewerResume( int aLib );

// For the symbol editor's tools (sym_tools.cpp):

/// What the library's viewer shows
struct SYM_VIEW_STATE
{
    LIB_SYMBOL* symbol = nullptr;
    int         unit = 1;
    int         bodyStyle = 1;
    bool        hiddenPins = true;
    bool        hiddenFields = true;
};

SYM_VIEW_STATE SymViewerState( int aLib );

/// Items of the symbol shown came, went, or changed places: show it again.
void SymViewerRedraw( int aLib );

/// Items changed, and their view knows: draw the next frame.
void SymViewerRefresh( int aLib );
} // namespace SHAREDCOPPER

#endif
