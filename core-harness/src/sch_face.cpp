/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper core harness: eeschema's face, which every program with eeschema's code has (the core, the command line,
 * and the importer module, whose schematics go no further than its import: sch_import.cpp).
 *
 * eeschema's objects call KifaceSch() where pcbnew's call Kiface() (KiCad patch "eeschema: build the schematic engine
 * into the web core"), and this file defines it. Compiled against eeschema's headers only.
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "schematic.h"

#include <eeschema_settings.h>
#include <kiface_base.h>
#include <pgm_base.h>
#include <settings/settings_manager.h>
#include <symbol_editor/symbol_editor_settings.h>


namespace
{
/// eeschema's IFACE::OnKifaceStart (eeschema/eeschema.cpp) minus the job handler, the API
/// handlers and the git merge drivers.
struct HEADLESS_SCH_KIFACE : public KIFACE_BASE
{
    HEADLESS_SCH_KIFACE() :
            KIFACE_BASE( "eeschema", KIWAY::FACE_SCH )
    {
    }

    bool OnKifaceStart( PGM_BASE* aProgram, int aCtlBits, KIWAY* aKiway ) override
    {
        InitSettings( new EESCHEMA_SETTINGS );

        // Symbol editor settings before the kiface's own, as eeschema does (legacy-config migration
        // moves values into them).
        aProgram->GetSettingsManager().RegisterSettings( new SYMBOL_EDITOR_SETTINGS );
        aProgram->GetSettingsManager().RegisterSettings( KifaceSettings() );

        return start_common( aCtlBits );
    }

    wxWindow* CreateKiWindow( wxWindow* aParent, int aClassId, KIWAY* aKiway,
                              int aCtlBits = 0 ) override
    {
        return nullptr;
    }

    void* IfaceOrAddress( int aDataId ) override { return nullptr; }
};


HEADLESS_SCH_KIFACE g_schKiface;

} // namespace


/// eeschema's objects reach their KIFACE through this (they are compiled with Kiface=KifaceSch).
KIFACE_BASE& KifaceSch()
{
    return g_schKiface;
}


KIFACE* SHAREDCOPPER::SchKiface()
{
    return &g_schKiface;
}
