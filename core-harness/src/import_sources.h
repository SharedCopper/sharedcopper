/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the designs among another tool's files (import_sources.cpp), for import_project.cpp to convert.
 */

#ifndef SHAREDCOPPER_IMPORT_SOURCES_H
#define SHAREDCOPPER_IMPORT_SOURCES_H

#include "sch_import.h"

#include <core/utf8.h>
#include <wx/arrstr.h>
#include <wx/string.h>

#include <map>
#include <set>
#include <string>
#include <vector>

namespace SHAREDCOPPER
{
/// One KiCad project to make
struct IMPORT_DESIGN
{
    wxString name;
    wxString schematic; ///< empty for a board alone
    wxString board;     ///< empty for a schematic alone
    wxString pcbId;     ///< the board within an EasyEDA Pro project

    std::map<std::string, UTF8> schProperties; ///< what the schematic's importer is told besides the file

    std::vector<wxString> symbolLibraries;
    std::vector<wxString> footprintLibraries;
    wxArrayString         footprintNicknames; ///< the libraries the importers name the source's footprints by

    bool     kicad = false; ///< an older KiCad's own (.pro, .sch): brought up to date, not imported (import_kicad.h)
    wxString project;       ///< its .pro, or empty

    std::set<wxString> sources; ///< every file it uses
};


/// The files given, and the designs among them
class IMPORT_SOURCES
{
public:
    IMPORT_SOURCES( const wxString& aDir, REPORTER& aReporter ) :
            m_dir( aDir ),
            m_reporter( aReporter )
    {
    }

    /// Opens the zips, reads what each file is, and groups them. Throws IO_ERROR for a project that can't be read.
    const std::vector<IMPORT_DESIGN>& Designs();

    /// Every file looked at (after Designs())
    const std::vector<wxString>& Files() const { return m_files; }

    /// A path under the folder given, with "/".
    wxString Relative( const wxString& aPath ) const;

    /// The schematics and boards that @p aDesign doesn't use
    std::vector<wxString> Unused( const IMPORT_DESIGN& aDesign ) const;

    /// The file that @p aProject names, wherever its author's computer had it; empty if it isn't here.
    wxString Find( const wxString& aProject, const wxString& aNamed ) const;

private:
    struct SOURCE_FILE
    {
        wxString   path;
        SCH_SOURCE sch = SCH_SOURCE::NONE;
        bool       board = false;
        bool       kicadBoard = false;
    };

    void     unzip();
    void     list();
    wxString inFolder( const wxString& aFolder, const wxString& aStem, const wxString& aExt ) const;
    void     missing( const wxString& aNamed );
    void     take( IMPORT_DESIGN& aDesign, const wxString& aPath );
    void     symbolFolders( const wxString& aFolder, wxString& aPaths ) const;

    void altiumProject( const wxString& aProject );
    void altiumFolders();
    void easyEdaPro( const SOURCE_FILE& aFile );
    void easyPcProject( const wxString& aProject );
    void gedaProject( const wxString& aProject );
    void gedaSheets( const wxString& aPath, std::set<wxString>& aSheets ) const;
    void kicadProject( const wxString& aProject );
    void kicadFiles( IMPORT_DESIGN& aDesign );
    void kicadSheets( const wxString& aPath, std::set<wxString>& aSheets, bool aNote = false );
    void pairs();

    wxString                     m_dir;
    REPORTER&                    m_reporter;
    std::vector<wxString>        m_files;
    std::map<wxString, wxString> m_byLower; ///< lower-case path to path: a Windows tool's project doesn't mind the case
    std::vector<SOURCE_FILE>     m_recognized;
    std::vector<IMPORT_DESIGN>   m_designs;
    std::set<wxString>           m_taken;
};
} // namespace SHAREDCOPPER

#endif
