/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: what the project's two halves share in the core (project_sync.h's updates, cvpcb.h's
 * footprint assignment): the schematic's netlist as pcbnew and CvPcb read it, and where a project's
 * library footprints come from.
 */

#ifndef SHAREDCOPPER_PROJECT_LIBS_H
#define SHAREDCOPPER_PROJECT_LIBS_H

#include "lib_tables.h"

#include <nlohmann/json.hpp>
#include <wx/string.h>

#include <optional>
#include <string>

class BOARD;
class FOOTPRINT;
class LIB_ID;
class NETLIST;
class PROJECT;

namespace SHAREDCOPPER
{
/// Library footprints as the boards' commands load them, from the libraries of the project and the user
/// (lib_tables.h). @a aProject: nullptr without one. @a aLibRoot holds the official libraries the page fetched.
class LIBRARY_SOURCE
{
public:
    LIBRARY_SOURCE( PROJECT* aProject, const std::string& aLibRoot ) :
            m_libs( LIB_KIND::FOOTPRINT, aProject, aLibRoot )
    {
    }

    const LIBRARIES& Libraries() const { return m_libs; }

    /// A library footprint as LoadFootprintFromProject() gives it: new UUIDs, the library's
    /// nickname, no nets, made ready for @a aBoard. nullptr (with @a aError) if there is none.
    FOOTPRINT* Load( BOARD* aBoard, const LIB_ID& aId, std::string* aError = nullptr ) const;

private:
    LIBRARIES m_libs;
};

/// The schematic's netlist as pcbnew (FetchNetlistFromSchematic()) and CvPcb (readSchematicNetlist())
/// read it, after eeschema's ReadyToNetlist() checks (@a aNotAnnotatedMessage: the caller's message
/// when the schematic is not fully annotated, empty for Update PCB's). The error reply, or nothing.
std::optional<nlohmann::json> ReadSchematicNetlist( int aSch, bool aAllowDuplicateSheetNames, NETLIST& aNetlist,
                                                    const wxString& aNotAnnotatedMessage = wxEmptyString );
} // namespace SHAREDCOPPER

#endif
