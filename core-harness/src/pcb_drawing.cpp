/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper board drawing tools (see pcb_drawing.h): pcbnew's DRAWING_TOOL one UI event per call
 * (KiCad patch 0094), its commits captured as ops (capture.h). Derived from KiCad sources
 * (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "pcb_drawing.h"
#include "capture.h"
#include "dimension_properties.h"
#include "fp_pads.h"
#include "collab.h"
#include "harness.h"
#include "selection.h"
#include "text_controls.h"
#include "text_properties.h"
#include "via_stack.h"
#include "via_stitch.h"
#include "view_controls.h"
#include "viewer.h"

#include <board.h>
#include <wx/base64.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <kicad_clipboard.h>
#include <eda_units.h>
#include <footprint_editor_settings.h>
#include <gal/painter.h>
#include <generators/pcb_tuning_pattern.h>
#include <generators/pcb_via_stack.h>
#include <generators/pcb_via_stitch.h>
#include <geometry/shape_arc.h>
#include <geometry/shape_circle.h>
#include <geometry/shape_compound.h>
#include <geometry/shape_line_chain.h>
#include <geometry/shape_poly_set.h>
#include <geometry/shape_segment.h>
#include <geometry/shape_simple.h>
#include <pcb_dimension.h>
#include <pcb_grid_item.h>
#include <pcb_reference_image.h>
#include <pcb_shape.h>
#include <netinfo.h>
#include <pad.h>
#include <pcb_table.h>
#include <pcb_tablecell.h>
#include <pcb_track.h>
#include <pcbnew_settings.h>
#include <preview_items/polygon_geom_manager.h>
#include <router/pns_arc.h>
#include <router/pns_itemset.h>
#include <router/pns_kicad_iface.h>
#include <router/pns_line.h>
#include <router/pns_meander.h>
#include <router/pns_meander_placer_base.h>
#include <router/pns_meander_skew_placer.h>
#include <router/pns_router.h>
#include <router/pns_segment.h>
#include <settings/settings_manager.h>
#include <pgm_base.h>
#include <tool/actions.h>
#include <tool/tool_manager.h>
#include <tools/drawing_tool.h>
#include <tools/generator_tool.h>
#include <tools/graphic_edit_tool.h>
#include <tools/pad_tool.h>
#include <tools/pcb_actions.h>
#include <tools/pcb_selection_tool.h>
#include <view/view.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <limits>
#include <map>
#include <memory>
#include <optional>
#include <vector>

using json = nlohmann::json;

namespace
{

/// The tools by name: their action (setTransitions()'s)
const std::map<std::string, const TOOL_ACTION*>& toolActions()
{
    static const std::map<std::string, const TOOL_ACTION*> actions = {
        { "line", &PCB_ACTIONS::drawLine },
        { "rectangle", &PCB_ACTIONS::drawRectangle },
        { "circle", &PCB_ACTIONS::drawCircle },
        { "ellipse", &PCB_ACTIONS::drawEllipse },
        { "arc", &PCB_ACTIONS::drawArc },
        { "ellipseArc", &PCB_ACTIONS::drawEllipseArc },
        { "bezier", &PCB_ACTIONS::drawBezier },
        { "polygon", &PCB_ACTIONS::drawPolygon },
        { "tuneSingle", &PCB_ACTIONS::tuneSingleTrack },
        { "tuneDiffPair", &PCB_ACTIONS::tuneDiffPair },
        { "tuneSkew", &PCB_ACTIONS::tuneSkew },
        { "text", &PCB_ACTIONS::placeText },
        { "textBox", &PCB_ACTIONS::drawTextBox },
        { "table", &PCB_ACTIONS::drawTable },
        { "alignedDimension", &PCB_ACTIONS::drawAlignedDimension },
        { "orthogonalDimension", &PCB_ACTIONS::drawOrthogonalDimension },
        { "centerDimension", &PCB_ACTIONS::drawCenterDimension },
        { "radialDimension", &PCB_ACTIONS::drawRadialDimension },
        { "leader", &PCB_ACTIONS::drawLeader },
        { "image", &PCB_ACTIONS::placeReferenceImage },
        { "importGraphics", &PCB_ACTIONS::placeImportedGraphics },
        { "via", &PCB_ACTIONS::drawVia },
        { "viaStitch", &PCB_ACTIONS::drawViaStitchArea },
        { "viaStack", &PCB_ACTIONS::placeViaStack },
        // (the footprint editor's)
        { "pad", &PCB_ACTIONS::placePad },
        { "padTht", &PCB_ACTIONS::placeThtPad },
        { "padSmd", &PCB_ACTIONS::placeSmdPad },
        { "padNpth", &PCB_ACTIONS::placeNpthPad },
        { "padPaste", &PCB_ACTIONS::placePasteAperturePad },
        { "point", &PCB_ACTIONS::placePoint },
        { "subGrid", &PCB_ACTIONS::placeSubGrid },
        { "anchor", &PCB_ACTIONS::setAnchor },
    };
    return actions;
}


/// The length tuning tools' names and their modes' (pcbnew's Tune Length of a Single Track, of a
/// Differential Pair, Tune Skew of a Differential Pair)
const std::map<std::string, std::string>& tuningModes()
{
    static const std::map<std::string, std::string> modes = {
        { "tuneSingle", "single" },
        { "tuneDiffPair", "diffPair" },
        { "tuneSkew", "skew" },
    };
    return modes;
}


/// The arc modes by name: the Draw Arc action of each (PCB_ACTIONS::DrawArcForMode())
const std::map<std::string, ARC_DRAW_MODE>& arcModes()
{
    static const std::map<std::string, ARC_DRAW_MODE> modes = {
        { "center", ARC_DRAW_MODE::CENTER_START_END },
        { "startEndMid", ARC_DRAW_MODE::START_END_MID },
        { "startEndCenter", ARC_DRAW_MODE::START_END_CENTER },
        { "tangent", ARC_DRAW_MODE::TANGENT },
        { "startDirEnd", ARC_DRAW_MODE::START_DIR_END },
    };
    return modes;
}


std::string arcModeName( ARC_DRAW_MODE aMode )
{
    for( const auto& [name, mode] : arcModes() )
    {
        if( mode == aMode )
            return name;
    }

    return "";
}


int kicadMods( int aMods )
{
    return ( aMods & 1 ? MD_SHIFT : 0 ) | ( aMods & 2 ? MD_CTRL : 0 ) | ( aMods & 4 ? MD_ALT : 0 );
}


std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


struct STATE
{
    DRAWING_TOOL*            tool = nullptr;
    GRAPHIC_EDIT_TOOL*       edit = nullptr; ///< Trim Shape and Extend Line or Arc
    bool                     needsReset = true;
    std::string              name;
    std::vector<json>        groups;     ///< this call's pushes
    std::vector<BOARD_ITEM*> orphans;
    json                     lastGroup;  ///< the last push (what the line tool's Backspace undoes)
    json                     retracted;  ///< this call's undo of the last push
    VECTOR2D                 pointer;
    bool                     staggered = false; ///< the microvia stack its dialog asked for steps away
    PCB_LAYER_ID             resumeOn = UNDEFINED_LAYER; ///< the router waits for this stack: the layer it goes on
};

std::map<int, STATE> g_states;


/// The board's drawing tool, registered on first use; nullptr without a viewer.
DRAWING_TOOL* toolOf( int aBoard, STATE& st )
{
    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );

    if( !tools || !tools->GetView() || !SHAREDCOPPER::GetSessionControls( aBoard ) )
        return nullptr;

    // The tool selects what it draws and clears the selection through the selection tool
    SHAREDCOPPER::SelectionGet( aBoard );

    if( !st.tool )
    {
        st.tool = tools->GetTool<DRAWING_TOOL>();

        if( !st.tool )
        {
            st.tool = new DRAWING_TOOL;
            st.tool->SetIsFootprintEditor( SHAREDCOPPER::ForFootprintEditor( tools ) );

            // A footprint with constraints is none that KiCad 10 can read, and then its file stays in a format it can't
            // open. So here lines get none by themselves.
            if( FOOTPRINT_EDITOR_SETTINGS* cfg = GetAppSettings<FOOTPRINT_EDITOR_SETTINGS>( "fpedit" ) )
                cfg->m_AutoConstraints = false;

            tools->RegisterTool( st.tool );
        }

        STATE* raw = &st;

        st.tool->SetHostHandlers(
                [tools, raw]()
                {
                    return SHAREDCOPPER::MakeCaptureCommit( tools, &raw->groups, &raw->orphans );
                },
                [aBoard, raw]()
                {
                    // PopCommandFromUndoList() + PutDataInPreviousState(): the last push's ops
                    // inverted, as the page's undo inverts them
                    BOARD* board = SHAREDCOPPER::GetBoard( aBoard );
                    json   inverse = json::array();

                    for( auto it = raw->lastGroup.rbegin(); it != raw->lastGroup.rend(); ++it )
                    {
                        const json&       op = *it;
                        const std::string kind = op.value( "kind", "" );
                        const std::string kiid = op.value( "kiid", "" );
                        bool exists = board && board->ResolveItem( KIID( kiid ), true ) != nullptr;

                        if( kind == "add" && exists )
                        {
                            inverse.push_back( { { "kind", "remove" }, { "kiid", kiid } } );
                        }
                        else if( kind == "remove" && !exists && op.contains( "before" ) )
                        {
                            json add = { { "kind", "add" }, { "kiid", kiid }, { "state", op["before"] } };

                            if( op.contains( "parent" ) )
                                add["parent"] = op["parent"];

                            inverse.push_back( add );
                        }
                        else if( kind == "modify" && exists && op.contains( "before" ) )
                        {
                            if( op.value( "complete", false ) && op.contains( "props" ) && !op["props"].empty() )
                            {
                                inverse.push_back( { { "kind", "props" }, { "kiid", kiid }, { "state", op["before"] },
                                                     { "props", op["props"] } } );
                            }
                            else
                            {
                                inverse.push_back( { { "kind", "modify" }, { "kiid", kiid }, { "state", op["before"] } } );
                            }
                        }
                    }

                    raw->lastGroup = json();

                    if( inverse.empty() )
                        return;

                    json r = json::parse( SHAREDCOPPER::CollabApply( aBoard, inverse.dump(), true ) );

                    if( r.value( "ok", false ) )
                        raw->retracted = r["ops"];
                } );
    }

    if( st.needsReset )
    {
        st.tool->Reset( TOOL_BASE::MODEL_RELOAD );

        if( PAD_TOOL* pads = SHAREDCOPPER::FpPadTool( aBoard ) )
            pads->Reset( TOOL_BASE::MODEL_RELOAD );

        st.needsReset = false;
    }

    return st.tool;
}


/// A shape's outline as polylines, nm
void addLines( const SHAPE* aShape, int aMaxError, json& aLines )
{
    auto chain = [&]( const SHAPE_LINE_CHAIN& aChain )
    {
        json pts = json::array();

        for( int i = 0; i < aChain.PointCount(); i++ )
            pts.push_back( { aChain.CPoint( i ).x, aChain.CPoint( i ).y } );

        if( aChain.IsClosed() && aChain.PointCount() )
            pts.push_back( { aChain.CPoint( 0 ).x, aChain.CPoint( 0 ).y } );

        aLines.push_back( pts );
    };

    switch( aShape->Type() )
    {
    case SH_SEGMENT:
    {
        const SEG& seg = static_cast<const SHAPE_SEGMENT*>( aShape )->GetSeg();
        aLines.push_back( { { seg.A.x, seg.A.y }, { seg.B.x, seg.B.y } } );
        break;
    }
    case SH_ARC: chain( static_cast<const SHAPE_ARC*>( aShape )->ConvertToPolyline( aMaxError ) ); break;
    case SH_LINE_CHAIN: chain( *static_cast<const SHAPE_LINE_CHAIN*>( aShape ) ); break;
    case SH_SIMPLE: chain( static_cast<const SHAPE_SIMPLE*>( aShape )->Vertices() ); break;
    case SH_CIRCLE:
    {
        const SHAPE_CIRCLE* circle = static_cast<const SHAPE_CIRCLE*>( aShape );
        SHAPE_ARC arc( circle->GetCenter(), circle->GetCenter() + VECTOR2I( circle->GetRadius(), 0 ), ANGLE_360 );
        chain( arc.ConvertToPolyline( aMaxError ) );
        break;
    }
    case SH_POLY_SET:
    {
        const SHAPE_POLY_SET* set = static_cast<const SHAPE_POLY_SET*>( aShape );

        for( int i = 0; i < set->OutlineCount(); i++ )
            chain( set->COutline( i ) );

        break;
    }
    case SH_COMPOUND:
        for( const SHAPE* sub : static_cast<const SHAPE_COMPOUND*>( aShape )->Shapes() )
            addLines( sub, aMaxError, aLines );

        break;
    default: break;
    }
}


/// A shape's outline as polylines (what the preview shows), nm
json linesOf( const PCB_SHAPE& aShape )
{
    json lines = json::array();

    for( SHAPE* raw : aShape.MakeEffectiveShapes( true ) )
    {
        std::unique_ptr<SHAPE> shape( raw );
        addLines( shape.get(), aShape.GetMaxError(), lines );
    }

    return lines;
}


/// A text's strokes or a table's cells as polylines (what the preview shows), nm
json linesOf( const BOARD_ITEM& aItem )
{
    json lines = json::array();

    // (the canvas draws the grid and its outline)
    if( aItem.Type() == PCB_GRID_ITEM_T )
        return lines;

    if( aItem.Type() == PCB_TABLE_T )
    {
        for( PCB_TABLECELL* cell : static_cast<const PCB_TABLE&>( aItem ).GetCells() )
        {
            for( SHAPE* raw : cell->MakeEffectiveShapes( true ) )
            {
                std::unique_ptr<SHAPE> shape( raw );
                addLines( shape.get(), cell->GetMaxError(), lines );
            }
        }

        return lines;
    }

    if( std::shared_ptr<SHAPE> shape = aItem.GetEffectiveShape( aItem.GetLayer() ) )
        addLines( shape.get(), aItem.GetMaxError(), lines );

    return lines;
}


json minOptMax( long long aMin, long long aOpt, long long aMax )
{
    return { { "min", aMin }, { "opt", aOpt }, { "max", aMax } };
}


/// The tuning tool's settings (its dialog's): lengths in nm; a target is null when unconstrained.
json tuningSettingsJson( const PNS::MEANDER_SETTINGS& aSettings )
{
    json s;
    const MINOPTMAX<long long>& length = aSettings.m_targetLength;
    const MINOPTMAX<int>&       skew = aSettings.m_targetSkew;

    s["targetLength"] = length.Opt() == PNS::MEANDER_SETTINGS::LENGTH_UNCONSTRAINED
                                ? json()
                                : minOptMax( length.Min(), length.Opt(), length.Max() );
    s["targetSkew"] = skew.Opt() == PNS::MEANDER_SETTINGS::SKEW_UNCONSTRAINED
                              ? json()
                              : minOptMax( skew.Min(), skew.Opt(), skew.Max() );
    s["spacing"] = aSettings.m_spacing;
    s["minAmplitude"] = aSettings.m_minAmplitude;
    s["maxAmplitude"] = aSettings.m_maxAmplitude;
    s["cornerStyle"] = aSettings.m_cornerStyle == PNS::MEANDER_STYLE_CHAMFER ? "chamfer" : "round";
    s["cornerRadius"] = aSettings.m_cornerRadiusPercentage;
    s["singleSided"] = aSettings.m_singleSided;
    s["overrideRules"] = aSettings.m_overrideCustomRules;
    s["timeDomain"] = aSettings.m_isTimeDomain;
    return s;
}


/// @a aSettings with what @a aIn sets (tuningSettingsJson()'s fields, each optional); an error, or "".
std::string applyTuningSettings( const json& aIn, PNS::MEANDER_SETTINGS& aSettings )
{
    if( !aIn.is_object() )
        return "the settings are not an object";

    auto range = [&]( const char* aKey, auto aSet, long long aUnconstrained ) -> std::string
    {
        if( !aIn.contains( aKey ) )
            return "";

        const json& r = aIn[aKey];

        if( r.is_null() )
        {
            aSet( aUnconstrained, aUnconstrained, aUnconstrained );
            return "";
        }

        if( !r.is_object() || !r.value( "opt", json() ).is_number_integer() )
            return std::string( aKey ) + " needs min, opt and max (nm)";

        long long opt = r["opt"].get<long long>();
        long long min = r.value( "min", opt );
        long long max = r.value( "max", opt );

        if( min < 0 || min > opt || opt > max )
            return std::string( aKey ) + ": min <= opt <= max";

        aSet( min, opt, max );
        return "";
    };

    std::string err = range(
            "targetLength",
            [&]( long long aMin, long long aOpt, long long aMax )
            {
                aSettings.m_targetLength.SetMin( aMin );
                aSettings.m_targetLength.SetOpt( aOpt );
                aSettings.m_targetLength.SetMax( aMax );
            },
            PNS::MEANDER_SETTINGS::LENGTH_UNCONSTRAINED );

    if( err.empty() )
    {
        err = range(
                "targetSkew",
                [&]( long long aMin, long long aOpt, long long aMax )
                {
                    aSettings.m_targetSkew.SetMin( (int) aMin );
                    aSettings.m_targetSkew.SetOpt( (int) aOpt );
                    aSettings.m_targetSkew.SetMax( (int) aMax );
                },
                PNS::MEANDER_SETTINGS::SKEW_UNCONSTRAINED );
    }

    if( !err.empty() )
        return err;

    auto distance = [&]( const char* aKey, int& aField ) -> bool
    {
        if( !aIn.contains( aKey ) )
            return true;

        if( !aIn[aKey].is_number_integer() || aIn[aKey].get<long long>() < 0
            || aIn[aKey].get<long long>() > std::numeric_limits<int>::max() )
        {
            return false;
        }

        aField = aIn[aKey].get<int>();
        return true;
    };

    if( !distance( "spacing", aSettings.m_spacing ) || !distance( "minAmplitude", aSettings.m_minAmplitude )
        || !distance( "maxAmplitude", aSettings.m_maxAmplitude )
        || !distance( "cornerRadius", aSettings.m_cornerRadiusPercentage ) )
    {
        return "spacing, the amplitudes and the corner radius are non-negative integers";
    }

    if( aSettings.m_cornerRadiusPercentage > 100 )
        return "the corner radius is a percentage (0 to 100)";

    if( aSettings.m_maxAmplitude < aSettings.m_minAmplitude )
        return "the maximum amplitude is below the minimum";

    if( aIn.contains( "cornerStyle" ) )
    {
        const std::string style = aIn.value( "cornerStyle", "" );

        if( style != "round" && style != "chamfer" )
            return "cornerStyle is round or chamfer";

        aSettings.m_cornerStyle = style == "chamfer" ? PNS::MEANDER_STYLE_CHAMFER : PNS::MEANDER_STYLE_ROUND;
    }

    for( auto [key, field] : { std::pair<const char*, bool*>{ "singleSided", &aSettings.m_singleSided },
                               std::pair<const char*, bool*>{ "overrideRules", &aSettings.m_overrideCustomRules } } )
    {
        if( !aIn.contains( key ) )
            continue;

        if( !aIn[key].is_boolean() )
            return std::string( key ) + " is true or false";

        *field = aIn[key].get<bool>();
    }

    return "";
}


/// The tuned path (the meander placer's) as the router's preview tracks: {"layer", "width",
/// "pts": [x0, y0, x1, y1, ...]}
json tunedTracks( GENERATOR_TOOL& aGenerators, PNS::MEANDER_PLACER_BASE& aPlacer )
{
    json             tracks = json::array();
    PNS_KICAD_IFACE* iface = aGenerators.GetInterface();

    auto pts = []( const SHAPE_LINE_CHAIN& aChain )
    {
        json p = json::array();

        for( int i = 0; i < aChain.PointCount(); i++ )
        {
            p.push_back( aChain.CPoint( i ).x );
            p.push_back( aChain.CPoint( i ).y );
        }

        return p;
    };

    PNS::ITEM_SET path = aPlacer.TunedPath();

    for( PNS::ITEM* item : path )
    {
        switch( item->Kind() )
        {
        case PNS::ITEM::LINE_T:
        {
            const PNS::LINE* line = static_cast<const PNS::LINE*>( item );

            if( line->PointCount() > 1 )
            {
                tracks.push_back( { { "layer", (int) iface->GetBoardLayerFromPNSLayer( line->Layer() ) },
                                    { "width", line->Width() },
                                    { "pts", pts( line->CLine() ) } } );
            }

            break;
        }

        case PNS::ITEM::SEGMENT_T:
        {
            const PNS::SEGMENT* seg = static_cast<const PNS::SEGMENT*>( item );
            tracks.push_back( { { "layer", (int) iface->GetBoardLayerFromPNSLayer( seg->Layer() ) },
                                { "width", seg->Width() },
                                { "pts", { seg->Seg().A.x, seg->Seg().A.y, seg->Seg().B.x, seg->Seg().B.y } } } );
            break;
        }

        case PNS::ITEM::ARC_T:
        {
            const PNS::ARC* arc = static_cast<const PNS::ARC*>( item );
            tracks.push_back( { { "layer", (int) iface->GetBoardLayerFromPNSLayer( arc->Layer() ) },
                                { "width", arc->Width() },
                                { "pts", pts( static_cast<const SHAPE_ARC*>( arc->Shape( -1 ) )->ConvertToPolyline() ) } } );
            break;
        }

        default: break;
        }
    }

    return tracks;
}


/// The tuning tool's state: the track it would tune, or the pattern being placed with its tuning
json tuningJson( TOOL_MANAGER* aTools, DRAWING_TOOL& aTool, const std::string& aMode )
{
    json t;
    t["mode"] = aMode;

    if( const BOARD_CONNECTED_ITEM* picked = aTool.HostTuningPicked() )
    {
        t["picked"] = utf8( picked->m_Uuid.AsString() );
        t["net"] = utf8( picked->GetNetname() );
    }

    PNS::MEANDER_SETTINGS settings;

    if( aTool.HostTuningSettings( &settings ) )
        t["settings"] = tuningSettingsJson( settings );

    const PCB_TUNING_PATTERN* pattern = aTool.HostTuningPattern();
    GENERATOR_TOOL*           generators = aTools ? aTools->GetTool<GENERATOR_TOOL>() : nullptr;
    PNS::ROUTER*              router = generators ? generators->Router() : nullptr;
    t["placing"] = pattern != nullptr;

    if( !pattern || !router || !router->RoutingInProgress() )
        return t;

    auto* placer = dynamic_cast<PNS::MEANDER_PLACER_BASE*>( router->Placer() );

    if( !placer )
        return t;

    const PNS::MEANDER_SETTINGS& tuned = pattern->GetSettings();
    const bool                   timeDomain = tuned.m_isTimeDomain;

    // Lengths in nm, delays (time domain) in ps
    auto ps = []( long long aValue )
    {
        return EDA_UNIT_UTILS::UI::ToUserUnit( pcbIUScale, EDA_UNITS::PS, (double) aValue );
    };

    if( auto* skew = dynamic_cast<PNS::MEANDER_SKEW_PLACER*>( placer ) )
    {
        t["skew"] = timeDomain ? ps( skew->CurrentSkew() ) : (double) skew->CurrentSkew();
        const MINOPTMAX<int>& target = timeDomain ? tuned.m_targetSkewDelay : tuned.m_targetSkew;

        if( target.Opt() != PNS::MEANDER_SETTINGS::SKEW_UNCONSTRAINED )
        {
            t["target"] = timeDomain ? json{ { "min", ps( target.Min() ) }, { "opt", ps( target.Opt() ) },
                                             { "max", ps( target.Max() ) } }
                                     : minOptMax( target.Min(), target.Opt(), target.Max() );
        }
    }
    else
    {
        t["length"] = timeDomain ? ps( placer->TuningDelayResult() ) : (double) placer->TuningLengthResult();
        const MINOPTMAX<long long>& target = timeDomain ? tuned.m_targetLengthDelay : tuned.m_targetLength;
        const long long unconstrained = timeDomain ? PNS::MEANDER_SETTINGS::DELAY_UNCONSTRAINED
                                                   : PNS::MEANDER_SETTINGS::LENGTH_UNCONSTRAINED;

        if( target.Opt() != unconstrained )
        {
            t["target"] = timeDomain ? json{ { "min", ps( target.Min() ) }, { "opt", ps( target.Opt() ) },
                                             { "max", ps( target.Max() ) } }
                                     : minOptMax( target.Min(), target.Opt(), target.Max() );
        }
    }

    t["timeDomain"] = timeDomain;
    t["ruleTarget"] = pattern->HasRuleTarget();
    t["net"] = utf8( pattern->GetLastNetName() );

    switch( placer->TuningStatus() )
    {
    case PNS::MEANDER_PLACER_BASE::TOO_SHORT: t["status"] = "short"; break;
    case PNS::MEANDER_PLACER_BASE::TOO_LONG: t["status"] = "long"; break;
    case PNS::MEANDER_PLACER_BASE::TUNED: t["status"] = "tuned"; break;
    }

    t["tracks"] = tunedTracks( *generators, *placer );
    return t;
}


json stateJson( int aBoard, STATE& st )
{
    BOARD*        board = SHAREDCOPPER::GetBoard( aBoard );
    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );
    DRAWING_TOOL* tool = st.tool;

    json j;
    j["ok"] = true;
    j["tool"] = ( tool && tool->HostRunning() ) || ( st.edit && st.edit->HostRunning() ) ? st.name : "";
    j["inProgress"] = tool && tool->HostInProgress();
    j["step"] = tool ? tool->HostStep() : 0;

    PCB_LAYER_ID layer = F_SilkS;

    if( tools && tools->GetView() )
        layer = tools->GetView()->GetPainter()->GetSettings()->GetActiveLayer();

    j["layer"] = (int) layer;
    j["layerName"] = board ? utf8( board->GetLayerName( layer ) ) : "";

    if( board )
        j["width"] = board->GetDesignSettings().GetLineThickness( layer );

    if( PCBNEW_SETTINGS* cfg = GetAppSettings<PCBNEW_SETTINGS>( "pcbnew" ) )
        j["arcMode"] = arcModeName( cfg->m_ArcDrawMode );

    if( tool )
    {
        if( const PCB_SHAPE* shape = tool->HostShape() )
        {
            j["width"] = shape->GetWidth();
            j["preview"] = { { "lines", linesOf( *shape ) } };
        }
        else if( const POLYGON_GEOM_MANAGER* poly = tool->HostPolygon() )
        {
            json lines = json::array();

            for( const SHAPE_LINE_CHAIN& c : { poly->GetLockedInPoints(), poly->GetLeaderLinePoints(),
                                                poly->GetLoopLinePoints() } )
            {
                json pts = json::array();

                for( int i = 0; i < c.PointCount(); i++ )
                    pts.push_back( { c.CPoint( i ).x, c.CPoint( i ).y } );

                lines.push_back( pts );
            }

            j["preview"] = { { "lines", lines } };
        }
        else if( const BOARD_ITEM* item = tool->HostItem() )
        {
            j["preview"] = { { "lines", linesOf( *item ) } };

            // Place Vias: the via that follows the pointer
            if( item->Type() == PCB_VIA_T )
            {
                const PCB_VIA* via = static_cast<const PCB_VIA*>( item );

                j["preview"]["via"] = { { "x", via->GetPosition().x },
                                        { "y", via->GetPosition().y },
                                        { "size", via->GetWidth( PADSTACK::ALL_LAYERS ) },
                                        { "drill", via->GetDrillValue() } };
            }

            // Add Pad: the pad that follows the pointer
            if( item->Type() == PCB_PAD_T )
            {
                const PAD* pad = static_cast<const PAD*>( item );

                if( pad->HasHole() )
                    addLines( pad->GetEffectiveHoleShape().get(), pad->GetMaxError(), j["preview"]["lines"] );

                j["preview"]["pad"] = { { "x", pad->GetPosition().x },
                                        { "y", pad->GetPosition().y },
                                        { "number", utf8( pad->GetNumber() ) },
                                        { "back", !pad->IsOnLayer( F_Cu ) && pad->IsOnLayer( B_Cu ) } };
            }
        }

        // Place Microvia Stack: the vias and tracks that follow the pointer, and the presets to choose from
        if( st.name == "viaStack" && tool->HostRunning() && board )
        {
            json lines = json::array();
            json vias = json::array();

            for( const BOARD_ITEM* item : tool->HostItems() )
            {
                if( item->Type() == PCB_VIA_T )
                {
                    const PCB_VIA* via = static_cast<const PCB_VIA*>( item );

                    addLines( via->GetEffectiveShape( via->TopLayer() ).get(), via->GetMaxError(), lines );
                    vias.push_back( { { "x", via->GetPosition().x },
                                      { "y", via->GetPosition().y },
                                      { "size", via->GetWidth( via->TopLayer() ) },
                                      { "drill", via->GetDrillValue() },
                                      { "from", utf8( board->GetLayerName( via->TopLayer() ) ) },
                                      { "to", utf8( board->GetLayerName( via->BottomLayer() ) ) } } );
                }
                else
                {
                    json line = linesOf( *item );
                    lines.insert( lines.end(), line.begin(), line.end() );
                }
            }

            if( !vias.empty() )
                j["preview"] = { { "lines", lines }, { "stack", vias } };

            j["viaStack"] = SHAREDCOPPER::ViaStackPresets( board );
            const json& presets = j["viaStack"]["presets"];
            j["viaStack"]["staggered"] =
                    presets.empty() ? st.staggered : presets[j["viaStack"]["preset"].get<int>()]["staggered"].get<bool>();
        }

        // Place Vias' "Select Net:" menu the tool waits for
        if( std::vector<int> nets = tool->HostChoices(); !nets.empty() && board )
        {
            json choices = json::array();

            for( int code : nets )
            {
                NETINFO_ITEM* net = board->FindNet( code );
                choices.push_back( { { "code", code },
                                     { "name", code && net ? utf8( net->GetNetname() ) : "<no net>" } } );
            }

            j["choices"] = choices;
        }

        // Place Reference Images' file dialog the tool waits for (PcbDrawEvent's "image")
        if( tool->HostWantsImage() )
            j["wantsImage"] = true;

        // A new text's, text box's, table's or via stitch's dialog the tool waits for
        if( BOARD_ITEM* item = tool->HostDialogItem() )
        {
            if( PCB_VIA_STITCH* stitch = dynamic_cast<PCB_VIA_STITCH*>( item ) )
                j["dialog"] = SHAREDCOPPER::ViaStitchDialogOf( board, stitch );
            else if( PCB_VIA_STACK* stack = dynamic_cast<PCB_VIA_STACK*>( item ) )
                j["dialog"] = SHAREDCOPPER::ViaStackDialogOf( board, stack );
            else if( BaseType( item->Type() ) == PCB_DIMENSION_T )
                j["dialog"] = SHAREDCOPPER::DimensionDialogOf( board, static_cast<PCB_DIMENSION_BASE*>( item ) );
            else
                j["dialog"] = SHAREDCOPPER::TextDialogOf( board, item );
        }
    }

    if( tool && tool->HostRunning() )
    {
        if( auto mode = tuningModes().find( st.name ); mode != tuningModes().end() )
            j["tuning"] = tuningJson( tools, *tool, mode->second );
    }

    // pcbnew's info bar (a tool may end with its message: a microvia stack whose layers the board does not have)
    if( wxString message = tool ? tool->HostTakeMessage() : wxString(); !message.IsEmpty() )
        j["message"] = utf8( message );

    json sel = json::parse( SHAREDCOPPER::SelectionGet( aBoard ) );
    j["selection"] = sel.value( "selection", json::array() );
    return j;
}


std::string noViewer()
{
    return R"({"ok":false,"error":"the board's drawing tools need its viewer","tool":""})";
}


/// The board's Trim Shape and Extend Line or Arc, registered on first use (toolOf() was there first: there is a viewer)
GRAPHIC_EDIT_TOOL* editToolOf( int aBoard, STATE& st )
{
    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );

    if( !st.edit )
    {
        st.edit = tools->GetTool<GRAPHIC_EDIT_TOOL>();

        if( !st.edit )
        {
            st.edit = new GRAPHIC_EDIT_TOOL;
            tools->RegisterTool( st.edit );
        }

        STATE* raw = &st;

        st.edit->SetHostCommitFactory(
                [tools, raw]()
                {
                    return SHAREDCOPPER::MakeCaptureCommit( tools, &raw->groups, &raw->orphans );
                } );
    }

    return st.edit;
}


/// After a call into the tool: the ops of what it pushed (one group), or of its undo
void collect( int aBoard, STATE& st, json& aOut )
{
    if( !st.retracted.is_null() )
    {
        aOut["ops"] = st.retracted;
        aOut["retract"] = true;
        st.retracted = json();
    }
    else if( !st.groups.empty() )
    {
        json ops = SHAREDCOPPER::MergeOpGroups( aBoard, st.groups );
        st.groups.clear();

        for( BOARD_ITEM* item : st.orphans )
            delete item;

        st.orphans.clear();
        SHAREDCOPPER::ViewerAfterCommit( aBoard );

        if( !ops.empty() )
        {
            aOut["ops"] = ops;
            st.lastGroup = ops;
        }

        // A stack the router handed over is placed: the route goes on at its last via
        if( const PCB_LAYER_ID on = std::exchange( st.resumeOn, UNDEFINED_LAYER ); on != UNDEFINED_LAYER )
        {
            for( const json& op : ops )
            {
                if( op.value( "kind", "" ) != "add" )
                    continue;

                BOARD_ITEM*    item = SHAREDCOPPER::GetBoard( aBoard )->ResolveItem( KIID( op.value( "kiid", "" ) ), true );
                const PCB_VIA* via = dynamic_cast<const PCB_VIA*>( item );

                if( via && ( via->TopLayer() == on || via->BottomLayer() == on ) )
                    aOut["resume"] = { { "x", via->GetPosition().x }, { "y", via->GetPosition().y }, { "layer", (int) on } };
            }
        }
    }
}


void setPointer( int aBoard, STATE& st, double aX, double aY )
{
    st.pointer = VECTOR2D( aX, aY );

    if( SHAREDCOPPER::WEB_VIEW_CONTROLS* c = SHAREDCOPPER::GetSessionControls( aBoard ) )
        c->SetMouse( st.pointer );
}


void stop( STATE& st )
{
    if( st.tool && st.tool->HostRunning() )
        st.tool->HostStop();

    if( st.edit )
        st.edit->HostStop();

    st.name.clear();
}


/// An event for Trim Shape or Extend Line or Arc: what is under the pointer is what they work on, so it isn't snapped.
std::string editEvent( int aBoard, STATE& st, const json& aReq )
{
    const std::string type = aReq.value( "type", "" );
    wxString          why;

    if( type == "motion" || type == "click" || type == "double" )
    {
        setPointer( aBoard, st, aReq.value( "x", 0.0 ), aReq.value( "y", 0.0 ) );

        const VECTOR2I at( KiROUND( st.pointer.x ), KiROUND( st.pointer.y ) );

        if( type == "motion" )
            st.edit->HostMotion( at );
        else
            why = st.edit->HostClick( at );
    }
    else if( type == "action" && aReq.value( "action", "" ) == "cancel" )
    {
        stop( st );
    }

    json j = stateJson( aBoard, st );

    if( !why.IsEmpty() )
        j["message"] = utf8( why );

    collect( aBoard, st, j );
    return j.dump();
}

} // namespace


std::string SHAREDCOPPER::PcbDrawTool( int aBoard, const std::string& aJson )
{
    STATE&        st = g_states[aBoard];
    DRAWING_TOOL* tool = toolOf( aBoard, st );

    if( !tool )
        return noViewer();

    json req = json::parse( aJson, nullptr, false );

    if( !req.is_object() )
        return R"({"ok":false,"error":"bad request","tool":""})";

    const std::string name = req.value( "tool", "" );
    json              out;

    stop( st );
    collect( aBoard, st, out );
    st.lastGroup = json();

    if( name == "trim" || name == "extend" )
    {
        editToolOf( aBoard, st )->HostStart( name == "trim" );
        st.name = name;

        if( req.contains( "at" ) && req["at"].is_array() && req["at"].size() == 2 )
        {
            setPointer( aBoard, st, req["at"][0].get<double>(), req["at"][1].get<double>() );
            st.edit->HostMotion( VECTOR2I( KiROUND( st.pointer.x ), KiROUND( st.pointer.y ) ) );
        }
    }
    else if( !name.empty() )
    {
        auto it = toolActions().find( name );

        if( it == toolActions().end() )
            return json{ { "ok", false }, { "error", "unknown tool " + name }, { "tool", "" } }.dump();

        const TOOL_ACTION* action = it->second;

        // The tuning tools lay their patterns out with the generator tool's router; a via stitch is
        // generated with the generator tool
        if( ( tuningModes().count( name ) || name == "viaStitch" ) && !SHAREDCOPPER::GetGeneratorTool( aBoard ) )
            return json{ { "ok", false }, { "error", "the board has no generator tool" }, { "tool", "" } }.dump();

        if( name == "arc" && req.contains( "arcMode" ) )
        {
            auto m = arcModes().find( req.value( "arcMode", "" ) );

            if( m == arcModes().end() )
                return json{ { "ok", false }, { "error", "unknown arc mode" }, { "tool", "" } }.dump();

            action = &PCB_ACTIONS::DrawArcForMode( m->second );
        }

        // Place Vias' layer pair (the page's current one: pcbnew's frame keeps it on its screen)
        if( req.contains( "layerPair" ) )
        {
            const json& pair = req["layerPair"];
            BOARD*      board = SHAREDCOPPER::GetBoard( aBoard );
            bool        valid = pair.is_array() && pair.size() == 2 && pair[0].is_number_integer()
                         && pair[1].is_number_integer() && pair[0] != pair[1];

            for( int i = 0; valid && i < 2; i++ )
            {
                int layer = pair[i].get<int>();
                valid = IsCopperLayer( layer ) && board->IsLayerEnabled( ToLAYER_ID( layer ) );
            }

            if( !valid )
            {
                return json{ { "ok", false },
                             { "error", "layerPair is two different copper layers of the board" },
                             { "tool", "" } }
                        .dump();
            }

            tool->SetHostLayerPair( ToLAYER_ID( pair[0].get<int>() ), ToLAYER_ID( pair[1].get<int>() ) );
        }

        // Place Microvia Stack's preset (pcbnew's toolbar keeps its index in the board's settings)
        if( name == "viaStack" && req.contains( "preset" ) && req["preset"].is_number_integer() )
            SHAREDCOPPER::GetBoard( aBoard )->GetDesignSettings().SetViaStackIndex( std::max( 0, req["preset"].get<int>() ) );

        // A stepped stack at the end of a track (the router's "stack"): its first via is fixed there
        st.resumeOn = UNDEFINED_LAYER;

        if( name == "viaStack" && req.contains( "handover" ) )
        {
            const json& h = req["handover"];
            BOARD*      board = SHAREDCOPPER::GetBoard( aBoard );
            const int   from = h.is_object() ? h.value( "from", -1 ) : -1;
            const int   to = h.is_object() ? h.value( "to", -1 ) : -1;

            if( from < 0 || to < 0 || from >= PCB_LAYER_ID_COUNT || to >= PCB_LAYER_ID_COUNT
                || !PCB_VIA_STACK::IsSpanValid( board, ToLAYER_ID( from ), ToLAYER_ID( to ) ) )
            {
                return json{ { "ok", false }, { "error", "handover needs two copper layers of the board" }, { "tool", "" } }.dump();
            }

            tool->SeedViaStackStart( VECTOR2I( KiROUND( h.value( "x", 0.0 ) ), KiROUND( h.value( "y", 0.0 ) ) ),
                                     ToLAYER_ID( from ), ToLAYER_ID( to ) );
            st.resumeOn = ToLAYER_ID( to );
        }

        TOOL_EVENT evt = action->MakeEvent();

        // Import Graphics: the importer module's items (pcbnew's clipboard text) and the dialog's
        // choices, which pcbnew's dialog gives the tool
        DRAWING_TOOL::IMPORTED_GRAPHICS imported;

        if( name == "importGraphics" )
        {
            const json& im = req.contains( "import" ) ? req["import"] : json();

            if( !im.is_object() )
                return json{ { "ok", false }, { "error", "importGraphics needs \"import\"" }, { "tool", "" } }.dump();

            const std::string text = im.value( "text", std::string() );
            CLIPBOARD_IO      io;
            io.SetReader( [&]() { return wxString::FromUTF8( text ); } );
            std::unique_ptr<BOARD_ITEM> parsed( text.empty() ? nullptr : io.Parse() );
            BOARD*                      clip = parsed && parsed->Type() == PCB_T ? static_cast<BOARD*>( parsed.get() ) : nullptr;
            BOARD*                      board = SHAREDCOPPER::GetBoard( aBoard );

            if( clip )
            {
                for( BOARD_ITEM* item : clip->GetItemSet() )
                {
                    if( item->Type() == PCB_MARKER_T || item->Type() == PCB_GROUP_T || item->Type() == PCB_GENERATOR_T )
                        continue;

                    // New UUIDs, as a paste gives them; no net (the clipboard board's nets go with it:
                    // RemoveAll() below frees them)
                    item->SetParentGroup( nullptr );
                    item->SetParent( board );
                    item->ResetUuidDirect();

                    // (every connected type, whatever its layer: a shape off copper is not
                    // IsConnected() but still points at a net)
                    if( BOARD_CONNECTED_ITEM* connected = dynamic_cast<BOARD_CONNECTED_ITEM*>( item ) )
                        connected->SetNetCode( NETINFO_LIST::UNCONNECTED );

                    imported.items.emplace_back( item );
                }

                clip->RemoveAll();
            }

            imported.group = im.value( "group", false );
            imported.fixDiscontinuities = im.value( "fixDiscontinuities", false );
            imported.tolerance = KiROUND( im.value( "tolerance", 0.0 ) );
            imported.interactive = im.value( "interactive", true );

            // pcbnew's "No graphic items found in file."
            if( imported.items.empty() )
                return json{ { "ok", false }, { "error", "No graphic items found in file." }, { "tool", "" } }.dump();

            evt.SetParameter( &imported );
        }

        // A hotkey's action has the pointer's position, a toolbar button's none
        if( req.contains( "at" ) && req["at"].is_array() && req["at"].size() == 2 )
        {
            setPointer( aBoard, st, req["at"][0].get<double>(), req["at"][1].get<double>() );
            evt.SetMousePosition( st.pointer );
            evt.SetHasPosition( true );
        }
        else
        {
            evt.SetHasPosition( false );
        }

        if( !tool->HostStart( evt ) )
        {
            // Import Graphics' Place at: placed by the start, the tool not running
            if( name == "importGraphics" && !imported.interactive )
            {
                json j = stateJson( aBoard, st );

                for( auto& [k, v] : out.items() )
                    j[k] = v;

                collect( aBoard, st, j );
                return j.dump();
            }

            const wxString why = tool->HostTakeMessage();
            return json{ { "ok", false },
                         { "error", why.IsEmpty() ? std::string( "the tool did not start" ) : utf8( why ) },
                         { "tool", "" } }
                    .dump();
        }

        st.name = name;
    }

    json j = stateJson( aBoard, st );

    for( auto& [k, v] : out.items() )
        j[k] = v;

    collect( aBoard, st, j );
    return j.dump();
}


std::string SHAREDCOPPER::PcbDrawEvent( int aBoard, const std::string& aJson )
{
    STATE&        st = g_states[aBoard];
    DRAWING_TOOL* tool = toolOf( aBoard, st );

    if( !tool )
        return noViewer();

    json req = json::parse( aJson, nullptr, false );

    if( !req.is_object() )
        return R"({"ok":false,"error":"bad request","tool":""})";

    if( st.edit && st.edit->HostRunning() )
        return editEvent( aBoard, st, req );

    if( !tool->HostRunning() )
    {
        st.name.clear();
        json j = stateJson( aBoard, st );
        j["ok"] = false;
        j["error"] = "no drawing tool is running";
        return j.dump();
    }

    const std::string type = req.value( "type", "" );
    const int         mods = kicadMods( req.value( "mods", 0 ) );
    TOOL_EVENT        evt;

    if( type == "motion" || type == "click" || type == "double" )
    {
        setPointer( aBoard, st, req.value( "x", 0.0 ), req.value( "y", 0.0 ) );

        if( type == "motion" )
            evt = TOOL_EVENT( TC_MOUSE, TA_MOUSE_MOTION, BUT_NONE | mods );
        else if( type == "click" )
            evt = TOOL_EVENT( TC_MOUSE, TA_MOUSE_CLICK, BUT_LEFT | mods );
        else
            evt = TOOL_EVENT( TC_MOUSE, TA_MOUSE_DBLCLICK, BUT_LEFT | mods );

        evt.SetMousePosition( st.pointer );
    }
    else if( type == "action" )
    {
        static const std::map<std::string, const TOOL_ACTION*> actions = {
            { "cancel", &ACTIONS::cancelInteractive },
            { "finish", &ACTIONS::finishInteractive },
            { "deleteLastPoint", &ACTIONS::deleteLastPoint },
            { "closeOutline", &PCB_ACTIONS::closeOutline },
            { "arcPosture", &ACTIONS::arcPosture },
            { "cycleArcMode", &ACTIONS::cycleArcDrawMode },
            { "incWidth", &PCB_ACTIONS::incWidth },
            { "decWidth", &PCB_ACTIONS::decWidth },
            { "spacingIncrease", &PCB_ACTIONS::spacingIncrease },
            { "spacingDecrease", &PCB_ACTIONS::spacingDecrease },
            { "amplIncrease", &PCB_ACTIONS::amplIncrease },
            { "amplDecrease", &PCB_ACTIONS::amplDecrease },
            { "trackViaSizeChanged", &PCB_ACTIONS::trackViaSizeChanged },
            { "changeDimensionArrows", &PCB_ACTIONS::changeDimensionArrows },
            { "rotateCcw", &PCB_ACTIONS::rotateCcw },
            { "rotateCw", &PCB_ACTIONS::rotateCw },
            { "flip", &PCB_ACTIONS::flip },
        };

        const std::string  name = req.value( "action", "" );
        const TOOL_ACTION* action = nullptr;

        if( name == "arcMode" )
        {
            auto m = arcModes().find( req.value( "arcMode", "" ) );

            if( m != arcModes().end() )
                action = &PCB_ACTIONS::DrawArcForMode( m->second );
        }
        else if( auto it = actions.find( name ); it != actions.end() )
        {
            action = it->second;
        }

        if( !action )
            return json{ { "ok", false }, { "error", "unknown action " + name }, { "tool", st.name } }.dump();

        // Actions carry the cursor's position (TOOL_MANAGER::doRunAction())
        evt = action->MakeEvent();
        evt.SetMousePosition( st.pointer );
    }
    else if( type == "choose" )
    {
        // Place Vias' "Select Net:" menu closed: a net code, or null (cancelled)
        if( tool->HostChoices().empty() )
            return json{ { "ok", false }, { "error", "no net choice is open" }, { "tool", st.name } }.dump();

        json              net = req.value( "net", json() );
        std::vector<int>  nets = tool->HostChoices();
        std::optional<int> code;

        if( net.is_number_integer() )
        {
            if( std::find( nets.begin(), nets.end(), net.get<int>() ) == nets.end() )
                return json{ { "ok", false }, { "error", "not one of the choices" }, { "tool", st.name } }.dump();

            code = net.get<int>();
        }
        else if( !net.is_null() )
        {
            return json{ { "ok", false }, { "error", "bad net" }, { "tool", st.name } }.dump();
        }

        tool->HostChoose( code );

        json j = stateJson( aBoard, st );
        collect( aBoard, st, j );
        return j.dump();
    }
    else if( type == "image" )
    {
        // Place Reference Images' file dialog closed: the file's bytes (base64), or null (cancelled)
        if( !tool->HostWantsImage() )
            return json{ { "ok", false }, { "error", "no image is asked for" }, { "tool", st.name } }.dump();

        json data = req.value( "data", json() );

        if( !data.is_string() && !data.is_null() )
            return json{ { "ok", false }, { "error", "bad data" }, { "tool", st.name } }.dump();

        wxMemoryBuffer bytes;

        if( data.is_string() )
        {
            const std::string& text = data.get_ref<const std::string&>();
            size_t             errorAt = 0;

            bytes = wxBase64Decode( text.data(), text.size(), wxBase64DecodeMode_Strict, &errorAt );

            if( bytes.IsEmpty() )
                return json{ { "ok", false }, { "error", "bad data" }, { "tool", st.name } }.dump();
        }

        bool read = tool->HostImage( data.is_string() ? &bytes : nullptr );

        json j = stateJson( aBoard, st );
        collect( aBoard, st, j );

        // pcbnew's message box, with the file's name the host gives, and the formats the page offers
        if( !read )
        {
            j["ok"] = false;
            j["error"] = utf8( wxString::Format( _( "Could not load image from '%s'." ),
                                                 wxString::FromUTF8( req.value( "name", std::string() ) ) )
                               + wxS( " Use a PNG, JPEG, or BMP file." ) );
        }

        return j.dump();
    }
    else if( type == "tuning" )
    {
        // The tuning tool's settings dialog's OK
        PNS::MEANDER_SETTINGS settings;

        if( !tool->HostTuningSettings( &settings ) )
            return json{ { "ok", false }, { "error", "no tuning tool is running" }, { "tool", st.name } }.dump();

        if( std::string why = applyTuningSettings( req.value( "settings", json() ), settings ); !why.empty() )
            return json{ { "ok", false }, { "error", why }, { "tool", st.name } }.dump();

        tool->HostSetTuningSettings( settings );

        json j = stateJson( aBoard, st );
        collect( aBoard, st, j );
        return j.dump();
    }
    else
    {
        return json{ { "ok", false }, { "error", "unknown event " + type }, { "tool", st.name } }.dump();
    }

    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );
    PCB_LAYER_ID  layerBefore = tools->GetView()->GetPainter()->GetSettings()->GetActiveLayer();

    if( !tool->HostEvent( evt ) )
        st.name.clear();

    // The tuning tool's first click makes the track's layer the active one (the frame's
    // SetActiveLayer()): the viewer's too
    if( PCB_LAYER_ID layer = tools->GetView()->GetPainter()->GetSettings()->GetActiveLayer(); layer != layerBefore )
    {
        if( int v = SHAREDCOPPER::ViewerOfBoard( aBoard ) )
            SHAREDCOPPER::ViewerSetActiveLayer( v, layer );
    }

    json j = stateJson( aBoard, st );
    collect( aBoard, st, j );
    return j.dump();
}


std::string SHAREDCOPPER::PcbDrawLayer( int aBoard, int aLayer )
{
    STATE&        st = g_states[aBoard];
    DRAWING_TOOL* tool = toolOf( aBoard, st );

    if( !tool )
        return noViewer();

    BOARD* board = GetBoard( aBoard );

    if( aLayer < 0 || aLayer >= PCB_LAYER_ID_COUNT || !board->IsLayerEnabled( ToLAYER_ID( aLayer ) ) )
        return json{ { "ok", false }, { "error", "the board has no such layer" }, { "tool", st.name } }.dump();

    if( int v = ViewerOfBoard( aBoard ) )
        ViewerSetActiveLayer( v, aLayer );

    // PCB_BASE_FRAME::SetActiveLayer() posts layerChanged for the running tool
    if( tool->HostRunning() )
    {
        TOOL_EVENT evt = PCB_ACTIONS::layerChanged.MakeEvent();
        evt.SetMousePosition( st.pointer );

        if( !tool->HostEvent( evt ) )
            st.name.clear();
    }

    json j = stateJson( aBoard, st );
    collect( aBoard, st, j );
    return j.dump();
}


std::string SHAREDCOPPER::PcbDrawDialog( int aBoard, const std::string& aJson )
{
    STATE&        st = g_states[aBoard];
    DRAWING_TOOL* tool = toolOf( aBoard, st );

    if( !tool )
        return noViewer();

    json        req = json::parse( aJson, nullptr, false );
    BOARD_ITEM* item = tool->HostDialogItem();

    if( !req.is_object() )
        return R"({"ok":false,"error":"bad request","tool":""})";

    if( !item )
    {
        json j = stateJson( aBoard, st );
        j["ok"] = false;
        j["error"] = "no dialog is open";
        return j.dump();
    }

    json warnings = json::array();
    bool ok = req.value( "ok", false );

    if( BaseType( item->Type() ) == PCB_DIMENSION_T )
    {
        // A new leader's dialog: the leader is on the board, so its OK is a commit of its own (pcbnew's
        // OnEditItemRequest() after the leader's commit)
        if( ok )
        {
            BOARD*              board = GetBoard( aBoard );
            PCB_DIMENSION_BASE* dim = static_cast<PCB_DIMENSION_BASE*>( item );
            const json          controls = req.contains( "controls" ) ? req["controls"] : json();
            TOOL_MANAGER*       tools = GetToolManager( aBoard );
            std::string         error = DimensionDialogApply(
                    board, dim, controls,
                    [tools, &st]()
                    {
                        return MakeCaptureCommit( tools, &st.groups, &st.orphans );
                    } );

            if( !error.empty() )
            {
                json j = stateJson( aBoard, st );
                j["ok"] = false;
                j["error"] = error;
                return j.dump();
            }
        }
    }
    else if( PCB_VIA_STITCH* stitch = dynamic_cast<PCB_VIA_STITCH*>( item ); ok && stitch )
    {
        // A via stitch's dialog refuses before it changes anything
        const json  controls = req.contains( "controls" ) ? req["controls"] : json::object();
        std::string error = ViaStitchDialogApply( GetBoard( aBoard ), stitch, controls, false );

        if( !error.empty() )
        {
            json j = stateJson( aBoard, st );
            j["ok"] = false;
            j["error"] = error;
            return j.dump();
        }

        ViaStitchDialogApply( GetBoard( aBoard ), stitch, controls );
    }
    else if( PCB_VIA_STACK* stack = dynamic_cast<PCB_VIA_STACK*>( item ) )
    {
        const json  controls = req.contains( "controls" ) ? req["controls"] : json::object();
        std::string error = ok ? ViaStackDialogApply( GetBoard( aBoard ), stack, controls ) : std::string();

        if( !error.empty() )
        {
            json j = stateJson( aBoard, st );
            j["ok"] = false;
            j["error"] = error;
            return j.dump();
        }

        st.staggered = stack->GetStyle() == VIA_STACK_STYLE::STAGGERED;
    }
    else if( ok )
    {
        // The dialog refuses before it changes anything: try on a copy first, then the item
        std::unique_ptr<BOARD_ITEM> trial( static_cast<BOARD_ITEM*>( item->Clone() ) );
        const json                  controls = req.contains( "controls" ) ? req["controls"] : json();
        std::string                 error = TextDialogApply( GetBoard( aBoard ), trial.get(), controls, warnings );

        if( !error.empty() )
        {
            json j = stateJson( aBoard, st );
            j["ok"] = false;
            j["error"] = error;
            return j.dump();
        }

        warnings = json::array();
        TextDialogApply( GetBoard( aBoard ), item, controls, warnings );
    }

    tool->HostDialogDone( ok );

    json j = stateJson( aBoard, st );

    if( !warnings.empty() )
        j["warnings"] = warnings;

    collect( aBoard, st, j );
    return j.dump();
}


std::string SHAREDCOPPER::PcbDrawState( int aBoard )
{
    STATE& st = g_states[aBoard];

    if( !toolOf( aBoard, st ) )
        return noViewer();

    return stateJson( aBoard, st ).dump();
}


const PCB_GRID_ITEM* SHAREDCOPPER::PcbDrawGrid( int aBoard )
{
    auto it = g_states.find( aBoard );

    if( it == g_states.end() || !it->second.tool || !it->second.tool->HostRunning() )
        return nullptr;

    return dynamic_cast<const PCB_GRID_ITEM*>( it->second.tool->HostItem() );
}


std::string SHAREDCOPPER::PcbImportGraphicsSetup( int aBoard )
{
    BOARD* board = SHAREDCOPPER::GetBoard( aBoard );

    if( !board )
        return R"({"ok":false,"error":"bad board handle"})";

    // DIALOG_IMPORT_GRAPHICS' From: choices (the frame's user defined origin is the page's view, not the board's)
    // and the layers its layer box lists
    const BOARD_DESIGN_SETTINGS& bds = board->GetDesignSettings();
    json                         j;
    j["ok"] = true;
    j["origins"] = { { "page", { 0, 0 } },
                     { "aux", { bds.GetAuxOrigin().x, bds.GetAuxOrigin().y } },
                     { "grid", { bds.GetGridOrigin().x, bds.GetGridOrigin().y } } };
    j["layers"] = SHAREDCOPPER::TEXT_CONTROLS::LayersFor( board, Edge_Cuts );
    return j.dump();
}


void SHAREDCOPPER::PcbDrawViewChanged( int aBoard )
{
    auto it = g_states.find( aBoard );

    if( it == g_states.end() )
        return;

    stop( it->second );
    it->second.groups.clear();

    for( BOARD_ITEM* item : it->second.orphans )
        delete item;

    it->second.orphans.clear();
    it->second.needsReset = true;
}


void SHAREDCOPPER::PcbDrawForget( int aBoard )
{
    auto it = g_states.find( aBoard );

    if( it == g_states.end() )
        return;

    stop( it->second );
    g_states.erase( it );
}
