/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the footprint libraries DRC compares a board's footprints with
 * (DRC_TEST_PROVIDER_LIBRARY_PARITY: "The current configuration does not include the footprint library", "does not
 * match copy in library"). KiCad's test asks the process's one LIBRARY_MANAGER, which knows no project's tables here
 * and no user's; for the length of a run it is given a table of the libraries this board names, each as the
 * project's and the user's own tables say (lib_tables.h).
 */

#ifndef SHAREDCOPPER_DRC_LIBRARIES_H
#define SHAREDCOPPER_DRC_LIBRARIES_H

#include <string>

class BOARD;
class PROJECT;

namespace SHAREDCOPPER
{
class DRC_LIBRARIES
{
public:
    /// The libraries are loaded once it is made. @a aProject: whose tables count (nullptr: none).
    /// @a aOfficialRoot holds the official libraries that were fetched.
    DRC_LIBRARIES( BOARD& aBoard, const PROJECT* aProject, const std::string& aOfficialRoot );
    ~DRC_LIBRARIES();

    DRC_LIBRARIES( const DRC_LIBRARIES& ) = delete;
    DRC_LIBRARIES& operator=( const DRC_LIBRARIES& ) = delete;

private:
    std::string m_dir; ///< the table's folder
};

/// What DRC needs fetched first: {"ok", "libs": [LibNeed()]} of the libraries the board's footprints name. @a aSch: the
/// project's schematic, or 0.
std::string DrcLibraryNeeds( int aBoard, int aSch, const std::string& aOfficialRoot );
} // namespace SHAREDCOPPER

#endif
