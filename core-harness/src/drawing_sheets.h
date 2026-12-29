/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: drawing sheets (.kicad_wks) and page settings (DIALOG_PAGES_SETTINGS), what the board's and the
 * schematic's halves share. Common headers only.
 *
 * KiCad's drawing sheet is one per program (DS_DATA_MODEL::GetTheInstance()): each editor loads its project's into it.
 * This program holds several documents (a page's board and schematic, a server's many), so each has a model of its
 * own here, loaded from the name its project gives (pcbnew.page_layout_descr_file,
 * schematic.page_layout_descr_file) the first time the document is used, and made KiCad's instance whenever a
 * document is looked up (harness.cpp session(), schematic.cpp session()) or drawn.
 */

#ifndef SHAREDCOPPER_DRAWING_SHEETS_H
#define SHAREDCOPPER_DRAWING_SHEETS_H

#include <string>

#include <nlohmann/json.hpp>
#include <wx/string.h>

class DS_DATA_MODEL;
class EMBEDDED_FILES;
class PAGE_INFO;
class PROJECT;
class TITLE_BLOCK;

namespace SHAREDCOPPER
{
/// A document's drawing sheet: whose it is, and the name the project gives it.
struct DRAWING_SHEET
{
    const void*           document = nullptr;
    PROJECT*              project = nullptr;
    wxString              name;               ///< "": KiCad's default; "empty.kicad_wks": none
    const EMBEDDED_FILES* embedded = nullptr; ///< the document's, for "kicad-embed://<file>"
};

/// Make @a aSheet KiCad's drawing sheet, loading it when it is new or its name changed. One that can't be read is
/// KiCad's default, as in KiCad (DrawingSheetProblem()).
void UseDrawingSheet( const DRAWING_SHEET& aSheet );

/// KiCad's own instance again: before a loader that writes to it.
void ReleaseDrawingSheet();

/// Load a document's sheet again at its next use (null: every document's): its file changed, or a job's
/// "drawing-sheet" option replaced it.
void ReloadDrawingSheet( const void* aDocument );

/// The document goes.
void ForgetDrawingSheet( const void* aDocument );

/// Why the document shows KiCad's default instead of the sheet its project names, or "".
std::string DrawingSheetProblem( const void* aDocument );

/// The page as a piece's state: {"paper": {"type", "portrait"}, or {"type": "User", "width", "height"} in mm;
/// "title_block": {"title", "date", "rev", "company", "comment_1" .. "comment_9"}}.
nlohmann::json PageJson( const PAGE_INFO& aPage, const TITLE_BLOCK& aTitle );

/// Set what @a aState has.
void PageSet( PAGE_INFO& aPage, TITLE_BLOCK& aTitle, const nlohmann::json& aState );

/// The paper in the form PageJson() gives: a standard one without a size, a custom one without an orientation.
void PageNormalize( nlohmann::json& aState );

/// The dialog's checks (@a aAt: the page's pointer in its piece). A message, @a aInvalid the pointer refused.
std::string PageCheck( const nlohmann::json& aState, int aMaxMils, const std::string& aAt, std::string* aInvalid );

/// The page sizes to choose from: {"papers": [{"type", "width", "height"}] (mm, landscape), "minSize", "maxSize" (mm)}
nlohmann::json PagePapers( int aMaxMils );

/// What Page Settings offers: PagePapers(), "projectSheets": [paths in the project], "embeddedSheets": [names],
/// "problem".
nlohmann::json PageChoices( const DRAWING_SHEET& aSheet, int aMaxMils );

/// While it lives, a model of its own is KiCad's drawing sheet.
class DRAWING_SHEET_SCOPE
{
public:
    explicit DRAWING_SHEET_SCOPE( DS_DATA_MODEL& aModel );
    ~DRAWING_SHEET_SCOPE();

    DRAWING_SHEET_SCOPE( const DRAWING_SHEET_SCOPE& ) = delete;
    DRAWING_SHEET_SCOPE& operator=( const DRAWING_SHEET_SCOPE& ) = delete;

private:
    DS_DATA_MODEL* m_before;
};

/// Read a .kicad_wks file's text (or the clipboard's) into @a aModel, KiCad's drawing sheet now (DRAWING_SHEET_SCOPE).
/// @return what KiCad says is wrong with it, or "".
std::string ReadDrawingSheet( DS_DATA_MODEL& aModel, const std::string& aText );

/// What a page looks like with a drawing sheet: @a layout (a .kicad_wks file's text) when given, else @a sheet's.
struct PAGE_PREVIEW
{
    DRAWING_SHEET      sheet;
    const PAGE_INFO*   page = nullptr;
    const TITLE_BLOCK* title = nullptr;
    const std::string* layout = nullptr;
    wxString           fileName;
    wxString           sheetName;
    wxString           sheetPath;
    wxString           pageNumber = wxS( "1" );
    int                pageCount = 1;
    bool               firstPage = true;
    double             iuPerMil = 254;
    bool               asFile = false; ///< the drawing sheet's .kicad_wks text too
};

/// {"ok", "svg" (one color, "currentColor"), "problem" (why the sheet is KiCad's default instead), "file" (asFile)}.
nlohmann::json PagePreview( const PAGE_PREVIEW& aPreview );
} // namespace SHAREDCOPPER

#endif
