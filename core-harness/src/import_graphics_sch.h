/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Import Graphics into a schematic or a symbol (EE_GRAPHIC_TOOL::ImportGraphics() with eeschema's two
 * importers): the items as eeschema's clipboard, which the editors place as they place a paste. Compiled against
 * eeschema's headers; import_graphics.cpp, against pcbnew's, reads the file.
 */

#ifndef SHAREDCOPPER_IMPORT_GRAPHICS_SCH_H
#define SHAREDCOPPER_IMPORT_GRAPHICS_SCH_H

#include <memory>
#include <string>

class GRAPHICS_IMPORTER;

namespace SHAREDCOPPER
{
/// An importer, and what it made as the editor's clipboard has it
class SCH_GRAPHICS
{
public:
    virtual ~SCH_GRAPHICS() = default;

    virtual GRAPHICS_IMPORTER& Importer() = 0;

    /**
     * The importer's items, taken from it.
     *
     * @param aGroup two or more go in a group (on a schematic: a symbol has none).
     * @param aCount how many there are.
     */
    virtual std::string Text( bool aGroup, size_t& aCount ) = 0;
};

/// @param aSymbol for the symbol editor, else for a schematic.
std::unique_ptr<SCH_GRAPHICS> MakeSchGraphics( bool aSymbol );
} // namespace SHAREDCOPPER

#endif
