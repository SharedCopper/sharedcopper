/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: what the project's two halves share in the core (project_sync.h's updates, cvpcb.h's
 * footprint assignment): the schematic's netlist as pcbnew and CvPcb read it, and where a project's
 * library footprints come from.
 */

#ifndef SHAREDCOPPER_PROJECT_LIBS_H
#define SHAREDCOPPER_PROJECT_LIBS_H

#include <nlohmann/json.hpp>
#include <wx/string.h>

#include <map>
#include <optional>
#include <string>

class BOARD;
class FOOTPRINT;
class LIB_ID;
class NETLIST;
class PROJECT;

namespace SHAREDCOPPER
{
/// Where library footprints come from: the project's footprint library table first (as KiCad's
/// project table hides a global library of the same name), then the official libraries' root
/// (@a aLibRoot/<nickname>.pretty, the libraries the page fetched).
class LIBRARY_SOURCE
{
public:
    LIBRARY_SOURCE( PROJECT* aProject, const std::string& aLibRoot );

    bool InProject( const wxString& aNickname ) const { return m_project_rows.count( aNickname ) > 0; }

    /// The library's folder in the core's filesystem.
    std::string Dir( const wxString& aNickname ) const;

    bool Available( const wxString& aNickname ) const;

    /// The project's own libraries (enabled rows of its fp-lib-table that are not the official
    /// library of the same name through ${KICAD10_FOOTPRINT_DIR}): nickname -> folder.
    const std::map<wxString, std::string>& ProjectRows() const { return m_project_rows; }

    /// A project library's URI as its table writes it.
    std::string ProjectUri( const wxString& aNickname ) const
    {
        auto it = m_project_uris.find( aNickname );
        return it != m_project_uris.end() ? it->second : std::string();
    }

    /// A library footprint as LoadFootprintFromProject() gives it: new UUIDs, the library's
    /// nickname, no nets, made ready for @a aBoard. nullptr if there is none.
    FOOTPRINT* Load( BOARD* aBoard, const LIB_ID& aId ) const;

private:
    std::string                     m_libRoot;
    std::map<wxString, std::string> m_project_rows;
    std::map<wxString, std::string> m_project_uris;
};

/// The schematic's netlist as pcbnew (FetchNetlistFromSchematic()) and CvPcb (readSchematicNetlist())
/// read it, after eeschema's ReadyToNetlist() checks (@a aNotAnnotatedMessage: the caller's message
/// when the schematic is not fully annotated, empty for Update PCB's). The error reply, or nothing.
std::optional<nlohmann::json> ReadSchematicNetlist( int aSch, bool aAllowDuplicateSheetNames, NETLIST& aNetlist,
                                                    const wxString& aNotAnnotatedMessage = wxEmptyString );
} // namespace SHAREDCOPPER

#endif
