/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the schematic half of importing another tool's project (sch_import.h). Compiled against eeschema's
 * headers only.
 */

#include "sch_import.h"
#include "headless_app.h"

#include <eeschema_helpers.h>
#include <netlist_exporters/netlist_exporter_kicad.h>
#include <reporter.h>
#include <richio.h>
#include <sch_import_job.h>
#include <sch_io/sch_io_mgr.h>
#include <schematic.h>

#include <wx/file.h>

#include <memory>


SHAREDCOPPER::SCH_SOURCE SHAREDCOPPER::RecognizeSchematic( const wxString& aPath )
{
    switch( SCH_IO_MGR::GuessPluginTypeFromSchPath( aPath, KICTL_NONKICAD_ONLY ) )
    {
    case SCH_IO_MGR::SCH_FILE_UNKNOWN:  return SCH_SOURCE::NONE;
    case SCH_IO_MGR::SCH_ALTIUM:        return SCH_SOURCE::ALTIUM;
    case SCH_IO_MGR::SCH_EASYEDAPRO:
    case SCH_IO_MGR::SCH_EASYEDAPRO_V3: return SCH_SOURCE::EASYEDA_PRO;
    case SCH_IO_MGR::SCH_EASYPC:        return SCH_SOURCE::EASYPC;
    case SCH_IO_MGR::SCH_GEDA:          return SCH_SOURCE::GEDA;
    default:                            return SCH_SOURCE::OTHER;
    }
}


int SHAREDCOPPER::RunSchImport( JOB* aJob, REPORTER& aReporter )
{
    return RunSchImportJob( aJob, aReporter );
}


bool SHAREDCOPPER::ConvertSymbolLibrary( const wxString& aFrom, const wxString& aTo, REPORTER& aReporter )
{
    try
    {
        return SCH_IO_MGR::ConvertLibrary( nullptr, aFrom, aTo, &aReporter ) && wxFileExists( aTo );
    }
    catch( const IO_ERROR& ioe )
    {
        aReporter.Report( ioe.What(), RPT_SEVERITY_WARNING );
        return false;
    }
}


bool SHAREDCOPPER::WriteSchematicNetlist( const wxString& aSchematic, PROJECT& aProject, const wxString& aOut,
                                          wxString* aError )
{
    std::unique_ptr<SCHEMATIC> schematic( EESCHEMA_HELPERS::LoadSchematic( aSchematic, false, false, &aProject, true ) );

    if( !schematic )
    {
        *aError = wxS( "the converted schematic could not be read back" );
        return false;
    }

    STRING_FORMATTER formatter;

    try
    {
        // (as eeschema answers MAIL_SCH_GET_NETLIST, which the desktop's import asks for)
        NETLIST_EXPORTER_KICAD exporter( schematic.get(), HeadlessKiway() );
        exporter.Format( &formatter, GNL_ALL | GNL_OPT_KICAD );
    }
    catch( const IO_ERROR& ioe )
    {
        *aError = ioe.What();
    }

    schematic->SetProject( nullptr );

    if( !aError->IsEmpty() )
        return false;

    const std::string& text = formatter.GetString();
    wxFile             file( aOut, wxFile::write );

    if( file.IsOpened() && file.Write( text.data(), text.size() ) == text.size() )
        return true;

    *aError = wxS( "the netlist could not be written" );
    return false;
}
