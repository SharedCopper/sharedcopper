/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's board statistics and inspection reports without a frame (pcb_inspect.h).
 */

#include "pcb_inspect.h"
#include "harness.h"
#include "pcb_drc.h"

#include <base_units.h>
#include <board.h>
#include <board_item.h>
#include <board_statistics_report.h>
#include <drc/drc_exclusion.h>
#include <drc/drc_item.h>
#include <pcb_marker.h>
#include <project.h>
#include <reporter.h>
#include <tools/board_inspection_reports.h>
#include <units_provider.h>

#include <wx/filename.h>
#include <wx/translation.h>

#include <nlohmann/json.hpp>

using json = nlohmann::json;

namespace
{
std::string utf8( const wxString& aStr )
{
    return std::string( aStr.ToUTF8() );
}


UNITS_PROVIDER& unitsProvider()
{
    static UNITS_PROVIDER units( pcbIUScale, EDA_UNITS::MM );
    return units;
}


json err( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage } };
}


/// A page of the report (DIALOG_BOOK_REPORTER's AddHTMLPage): WX_HTML_REPORT_BOX's lines, each a line of HTML
class PAGE_REPORTER : public REPORTER
{
public:
    REPORTER& Report( const wxString& aText, SEVERITY aSeverity = RPT_SEVERITY_UNDEFINED ) override
    {
        m_lines.push_back( aText );
        return *this;
    }

    bool      HasMessage() const override { return !m_lines.empty(); }
    EDA_UNITS GetUnits() const override { return EDA_UNITS::MM; }

    wxString              m_title;
    std::vector<wxString> m_lines;
    /// A page with the dialog's layer chooser (items sharing several copper layers): each layer's lines
    std::vector<INSPECTION_LAYER_REPORT> m_layers;
};


/// The report's pages as the dialog's notebook has them
struct PAGES
{
    std::vector<std::unique_ptr<PAGE_REPORTER>> m_pages;

    INSPECTION_PAGE_FN AddPage()
    {
        return [this]( const wxString& aTitle ) -> REPORTER*
        {
            m_pages.push_back( std::make_unique<PAGE_REPORTER>() );
            m_pages.back()->m_title = aTitle;
            return m_pages.back().get();
        };
    }

    INSPECTION_LAYERS_PAGE_FN AddLayersPage()
    {
        return [this]( const wxString& aTitle, const std::vector<INSPECTION_LAYER_REPORT>& aReports )
        {
            m_pages.push_back( std::make_unique<PAGE_REPORTER>() );
            m_pages.back()->m_title = aTitle;
            m_pages.back()->m_layers = aReports;
        };
    }

    json Json() const
    {
        json pages = json::array();

        for( const std::unique_ptr<PAGE_REPORTER>& page : m_pages )
        {
            json lines = json::array();

            for( const wxString& line : page->m_lines )
                lines.push_back( utf8( line ) );

            json p = { { "title", utf8( page->m_title ) }, { "lines", lines } };

            if( !page->m_layers.empty() )
            {
                p["layers"] = json::array();

                for( const INSPECTION_LAYER_REPORT& layer : page->m_layers )
                {
                    json layerLines = json::array();

                    for( const wxString& line : layer.m_Messages )
                        layerLines.push_back( utf8( line ) );

                    p["layers"].push_back( { { "layer", (int) layer.m_Layer },
                                             { "name", utf8( layer.m_LayerName ) },
                                             { "lines", layerLines } } );
                }
            }

            pages.push_back( p );
        }

        return json{ { "ok", true }, { "pages", pages } };
    }
};


BOARD_ITEM* itemOf( BOARD* aBoard, const json& aIn, const char* aKey )
{
    if( !aIn.contains( aKey ) || !aIn[aKey].is_string() )
        return nullptr;

    return aBoard->ResolveItem( KIID( aIn[aKey].get<std::string>() ), true );
}


/// The frame's active layer as the page has it ("layer": a PCB_LAYER_ID), F.Cu as a new frame's
BOARD_INSPECTION_CONTEXT contextOf( BOARD* aBoard, const json& aIn )
{
    int layer = aIn.value( "layer", (int) F_Cu );

    if( layer < 0 || layer >= PCB_LAYER_ID_COUNT )
        layer = F_Cu;

    return BOARD_INSPECTION_CONTEXT{ aBoard, &unitsProvider(), ToLAYER_ID( layer ) };
}
} // namespace


std::string SHAREDCOPPER::PcbInspectClearance( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "No board is open." ).dump();

    json        in = json::parse( aJson.empty() ? "{}" : aJson, nullptr, false );
    BOARD_ITEM* a = in.is_object() ? itemOf( board, in, "a" ) : nullptr;
    BOARD_ITEM* b = in.is_object() ? itemOf( board, in, "b" ) : nullptr;

    if( !a || !b )
        return err( "Select two items for clearance resolution." ).dump();

    // BOARD_INSPECTION_TOOL::InspectClearance()
    if( a == b )
        return err( utf8( _( "Select two different items for clearance resolution." ) ) ).dump();

    PAGES    pages;
    wxString error;

    if( !ReportClearanceResolution( contextOf( board, in ), a, b, pages.AddPage(), pages.AddLayersPage(), &error ) )
        return err( error.IsEmpty() ? "No clearance resolution for these items." : utf8( error ) ).dump();

    return pages.Json().dump();
}


std::string SHAREDCOPPER::PcbInspectConstraints( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "No board is open." ).dump();

    json        in = json::parse( aJson.empty() ? "{}" : aJson, nullptr, false );
    BOARD_ITEM* item = in.is_object() ? itemOf( board, in, "item" ) : nullptr;

    if( !item )
        return err( "Select an item for constraints resolution." ).dump();

    PAGES pages;
    ReportConstraintsResolution( contextOf( board, in ), item, pages.AddPage() );
    return pages.Json().dump();
}


std::string SHAREDCOPPER::PcbInspectDrcItem( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "No board is open." ).dump();

    json        in = json::parse( aJson.empty() ? "{}" : aJson, nullptr, false );
    std::string key = in.is_object() ? in.value( "key", "" ) : "";
    PCB_MARKER* marker = nullptr;

    for( PCB_MARKER* m : board->Markers() )
    {
        if( DrcExclusionKey( DRC_EXCLUSION::FromMarker( *m ).GetSortKey() ) == key )
        {
            marker = m;
            break;
        }
    }

    if( !marker )
        return err( "This violation is no longer on the board. Run DRC again." ).dump();

    PAGES pages;

    if( !ReportDRCItemResolution( contextOf( board, in ), marker->GetRCItem(), pages.AddPage() ) )
        return err( "No resolution report for this violation." ).dump();

    return pages.Json().dump();
}


std::string SHAREDCOPPER::PcbInspectDrcCodes()
{
    // BOARD_INSPECTION_TOOL::InspectDRCErrorMenuText(): which report a violation's Inspect opens
    json out = json::object();

    // (KiCad's menu also offers it for DRCE_STARVED_THERMAL, which InspectDRCError() has no report for)
    for( int code : { DRCE_CLEARANCE, DRCE_EDGE_CLEARANCE, DRCE_HOLE_CLEARANCE, DRCE_DRILLED_HOLES_TOO_CLOSE } )
    {
        out[utf8( DRC_ITEM::Create( code )->GetSettingsKey() )] = "clearance";
    }

    for( int code : { DRCE_TEXT_HEIGHT, DRCE_LINE_WIDTH, DRCE_DP_UNCOUPLED_LENGTH_TOO_LONG, DRCE_TRACK_WIDTH,
                      DRCE_TRACK_ANGLE, DRCE_TRACK_SEGMENT_LENGTH, DRCE_VIA_DIAMETER, DRCE_ANNULAR_WIDTH,
                      DRCE_DRILL_OUT_OF_RANGE, DRCE_MICROVIA_DRILL_OUT_OF_RANGE, DRCE_CONNECTION_WIDTH,
                      DRCE_ASSERTION_FAILURE } )
    {
        out[utf8( DRC_ITEM::Create( code )->GetSettingsKey() )] = "constraints";
    }

    return out.dump();
}


std::string SHAREDCOPPER::PcbBoardStatistics( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "No board is open." ).dump();

    json in = json::parse( aJson.empty() ? "{}" : aJson, nullptr, false );

    if( in.is_discarded() || !in.is_object() )
        return err( "Bad options." ).dump();

    // DIALOG_BOARD_STATISTICS::getDataFromPCB()
    BOARD_STATISTICS_OPTIONS options;
    options.excludeFootprintsWithoutPads = in.value( "excludeNoPads", false );
    options.subtractHolesFromBoardArea = in.value( "subtractHoles", false );
    options.subtractHolesFromCopperAreas = in.value( "subtractHolesCopper", false );

    BOARD_STATISTICS_DATA data;
    InitializeBoardStatisticsData( data );
    ComputeBoardStatistics( board, options, data );

    const UNITS_PROVIDER& units = unitsProvider();

    // DIALOG_BOARD_STATISTICS::updateWidgets(), row for row
    json components = json::array();
    int  front = 0;
    int  back = 0;

    for( const BOARD_STATISTICS_FP_ENTRY& line : data.footprintEntries )
    {
        components.push_back( { { "title", utf8( line.title ) },
                                { "front", line.frontCount },
                                { "back", line.backCount },
                                { "total", line.frontCount + line.backCount } } );
        front += line.frontCount;
        back += line.backCount;
    }

    components.push_back( { { "title", utf8( _( "Total:" ) ) }, { "front", front }, { "back", back },
                            { "total", front + back } } );

    json pads = json::array();
    int  totalPads = 0;

    for( const BOARD_STATISTICS_INFO_ENTRY<PAD_ATTRIB>& line : data.padEntries )
    {
        pads.push_back( { { "title", utf8( line.title ) }, { "count", line.quantity } } );
        totalPads += line.quantity;
    }

    pads.push_back( { { "title", utf8( _( "Total:" ) ) }, { "count", totalPads }, { "total", true } } );

    for( const BOARD_STATISTICS_INFO_ENTRY<PAD_PROP>& line : data.padPropertyEntries )
        pads.push_back( { { "title", utf8( line.title ) }, { "count", line.quantity } } );

    json vias = json::array();
    int  totalVias = 0;

    for( const BOARD_STATISTICS_INFO_ENTRY<VIATYPE>& line : data.viaEntries )
    {
        vias.push_back( { { "title", utf8( line.title ) }, { "count", line.quantity } } );
        totalVias += line.quantity;
    }

    vias.push_back( { { "title", utf8( _( "Total:" ) ) }, { "count", totalVias }, { "total", true } } );

    auto area = [&]( double aValue )
    {
        return utf8( units.MessageTextFromValue( aValue, true, EDA_DATA_TYPE::AREA ) );
    };

    const wxString unknown = _( "unknown" );
    json           rows = json::array();
    auto row = [&]( const wxString& aTitle, const wxString& aValue )
    {
        rows.push_back( { { "title", utf8( aTitle ) }, { "value", utf8( aValue ) } } );
    };

    // The board grid's rows in its order (ROW_BOARD_DIMS .. ROW_BACK_COMPONENT_DENSITY)
    if( data.hasOutline )
    {
        row( _( "Dimensions:" ), wxString::Format( wxT( "%s x %s" ),
                                                   units.MessageTextFromValue( data.boardWidth, false ),
                                                   units.MessageTextFromValue( data.boardHeight, true ) ) );
        row( _( "Area:" ), units.MessageTextFromValue( data.boardArea, true, EDA_DATA_TYPE::AREA ) );
    }
    else
    {
        row( _( "Dimensions:" ), unknown );
        row( _( "Area:" ), unknown );
    }

    row( _( "Front copper area:" ), area( data.frontCopperArea ) );
    row( _( "Back copper area:" ), area( data.backCopperArea ) );
    row( _( "Min track clearance:" ), FormatBoardStatisticsMinimum( data.minClearanceTrackToTrack, units ) );
    row( _( "Min track width:" ), FormatBoardStatisticsMinimum( data.minTrackWidth, units ) );
    row( _( "Min drill diameter:" ), FormatBoardStatisticsMinimum( data.minDrillSize, units ) );
    row( _( "Board stackup thickness:" ),
         units.MessageTextFromValue( data.boardThickness, true, EDA_DATA_TYPE::DISTANCE ) );
    row( _( "Front footprint area:" ), area( data.frontFootprintCourtyardArea ) );
    // The dialog leaves the densities empty without an outline
    row( _( "Front footprint density:" ),
         data.hasOutline ? wxString::Format( "%.2f %%", data.frontFootprintDensity ) : wxString() );
    row( _( "Back footprint area:" ), area( data.backFootprintCourtyardArea ) );
    row( _( "Back footprint density:" ),
         data.hasOutline ? wxString::Format( "%.2f %%", data.backFootprintDensity ) : wxString() );

    // DIALOG_BOARD_STATISTICS::updateDrillGrid()
    json drills = json::array();

    for( const DRILL_LINE_ITEM& line : data.drillEntries )
    {
        wxString shape;

        switch( line.shape )
        {
        case PAD_DRILL_SHAPE::CIRCLE: shape = _( "Round" ); break;
        case PAD_DRILL_SHAPE::OBLONG: shape = _( "Slot" ); break;
        default: shape = _( "???" ); break;
        }

        drills.push_back( {
                { "count", line.m_Qty },
                { "shape", utf8( shape ) },
                { "xSize", utf8( units.MessageTextFromValue( line.xSize ) ) },
                { "ySize", utf8( units.MessageTextFromValue( line.ySize ) ) },
                { "plated", utf8( line.isPlated ? _( "PTH" ) : _( "NPTH" ) ) },
                { "source", utf8( line.isPad ? _( "Pad" ) : _( "Via" ) ) },
                { "startLayer", utf8( line.startLayer == UNDEFINED_LAYER ? _( "N/A" )
                                                                         : board->GetLayerName( line.startLayer ) ) },
                { "stopLayer", utf8( line.stopLayer == UNDEFINED_LAYER ? _( "N/A" )
                                                                       : board->GetLayerName( line.stopLayer ) ) },
        } );
    }

    // PCB_EXPORT_JOBS::JobExportStats()'s names, so the report reads as kicad-cli's
    wxString projectName;

    if( board->GetProject() )
        projectName = board->GetProject()->GetProjectName();

    wxFileName boardFile( board->GetFileName() );
    wxFileName reportFile( boardFile );
    reportFile.SetName( boardFile.GetName() + wxT( "_report" ) );
    reportFile.SetExt( wxT( "txt" ) );

    json kicadJson = json::parse(
            utf8( FormatBoardStatisticsJson( data, board, units, projectName, boardFile.GetName() ) ), nullptr,
            false );

    return json{ { "ok", true },
                 { "components", components },
                 { "pads", pads },
                 { "vias", vias },
                 { "board", rows },
                 { "drills", drills },
                 { "report", utf8( FormatBoardStatisticsReport( data, board, units, projectName,
                                                                boardFile.GetName() ) ) },
                 { "json", kicadJson },
                 { "fileName", utf8( reportFile.GetFullName() ) } }
            .dump();
}
