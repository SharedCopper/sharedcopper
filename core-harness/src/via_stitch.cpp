/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's via stitching without a frame (via_stitch.h): DIALOG_VIA_STITCH_PROPERTIES' own
 * logic with its controls as a request, and VIA_STITCH_TOOL's edits. Derived from KiCad sources
 * (dialogs/dialog_via_stitch_properties.cpp, generators/pcb_via_stitch.cpp; Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 */

#include "via_stitch.h"

#include "capture.h"
#include "harness.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <generators/pcb_via_stitch.h>
#include <generators/via_stitch_tool.h>
#include <netclass.h>
#include <netinfo.h>
#include <pcb_track.h>
#include <project/net_settings.h>
#include <tools/generator_tool.h>

#include <boost/random/mersenne_twister.hpp>
#include <boost/random/uniform_real_distribution.hpp>
#include <nlohmann/json.hpp>

#include <cmath>
#include <initializer_list>
#include <limits>
#include <optional>

using json = nlohmann::json;

namespace
{
/// How many pitches the preview tile shows on a side (the dialog's PREVIEW_TILE_PITCHES)
constexpr int PREVIEW_TILE_PITCHES = 6;


json errJson( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage }, { "ops", json::array() } };
}


const char* modeName( PCB_VIA_STITCH_MODE aMode )
{
    return aMode == PCB_VIA_STITCH_MODE::GUARD ? "guard" : "stitch";
}


const char* layoutName( PCB_VIA_STITCH_LAYOUT aLayout )
{
    switch( aLayout )
    {
    case PCB_VIA_STITCH_LAYOUT::STAGGERED: return "staggered";
    case PCB_VIA_STITCH_LAYOUT::POISSON:   return "poisson";
    default:                               return "plain";
    }
}


/// An integer control (nm, a net code), or an error
std::string intControl( const json& aControls, const char* aKey, std::optional<int>& aValue )
{
    if( !aControls.contains( aKey ) || aControls[aKey].is_null() )
        return "";

    const json& v = aControls[aKey];

    if( !v.is_number() )
        return std::string( aKey ) + ": a number";

    double d = v.get<double>();

    if( !std::isfinite( d ) || std::abs( d ) > std::numeric_limits<int>::max() )
        return std::string( aKey ) + ": out of range";

    aValue = static_cast<int>( std::lround( d ) );
    return "";
}


/// The stitch a request names: the stitch {"kiid"}, or the stitch a via {"kiid"} belongs to
PCB_VIA_STITCH* stitchOf( BOARD* aBoard, const json& aReq )
{
    if( !aReq.is_object() || !aReq.contains( "kiid" ) || !aReq["kiid"].is_string() )
        return nullptr;

    BOARD_ITEM* item = aBoard->ResolveItem( KIID( aReq["kiid"].get<std::string>() ), true );

    if( !item )
        return nullptr;

    if( PCB_VIA_STITCH* stitch = dynamic_cast<PCB_VIA_STITCH*>( item ) )
        return stitch;

    EDA_GROUP* parent = item->GetParentGroup();
    return parent ? dynamic_cast<PCB_VIA_STITCH*>( parent->AsEdaItem() ) : nullptr;
}


/// The items a request's {"kiids"} name
std::vector<EDA_ITEM*> itemsOf( BOARD* aBoard, const json& aReq )
{
    std::vector<EDA_ITEM*> items;

    if( !aReq.is_object() || !aReq.contains( "kiids" ) || !aReq["kiids"].is_array() )
        return items;

    for( const json& kiid : aReq["kiids"] )
    {
        if( !kiid.is_string() )
            continue;

        if( BOARD_ITEM* item = aBoard->ResolveItem( KIID( kiid.get<std::string>() ), true ) )
            items.push_back( item );
    }

    return items;
}


/// DIALOG_VIA_STITCH_PROPERTIES::buildStitchPreview()
int buildStitchPreview( const PCB_VIA_STITCH& aStitch, std::vector<VECTOR2I>& aSamples )
{
    const int             pitch = aStitch.GetPitch();
    PCB_VIA_STITCH_LAYOUT layout = aStitch.GetLayout();

    if( layout == PCB_VIA_STITCH_LAYOUT::POISSON )
    {
        // The seed only affects the per-seed sub-tile origin shift: a 2x2 grid of tiles with the
        // seed-driven shift applied, matching what buildPlacementCells does for the real placement
        const std::vector<VECTOR2D>& tile = PCB_VIA_STITCH::bakedPoissonTile();
        const int                    tileSize = pitch * PCB_VIA_STITCH::POISSON_TILE_PITCHES;
        const int                    numTiles = 2;
        const int                    previewExtent = tileSize * numTiles;

        boost::random::mt19937                           seedRng( aStitch.GetSeed() );
        boost::random::uniform_real_distribution<double> uniform( 0.0, 1.0 );

        const double offsetX = uniform( seedRng ) * tileSize;
        const double offsetY = uniform( seedRng ) * tileSize;

        const int firstTileX = (int) std::floor( ( 0.0 - offsetX ) / (double) tileSize );
        const int firstTileY = (int) std::floor( ( 0.0 - offsetY ) / (double) tileSize );
        const int lastTileX = (int) std::floor( ( (double) previewExtent - offsetX ) / (double) tileSize );
        const int lastTileY = (int) std::floor( ( (double) previewExtent - offsetY ) / (double) tileSize );

        for( int ty = firstTileY; ty <= lastTileY; ++ty )
        {
            for( int tx = firstTileX; tx <= lastTileX; ++tx )
            {
                for( const VECTOR2D& s : tile )
                {
                    VECTOR2I pt( (int) std::round( offsetX + ( tx + s.x ) * tileSize ),
                                 (int) std::round( offsetY + ( ty + s.y ) * tileSize ) );

                    // Clip to the preview window
                    if( pt.x < 0 || pt.x > previewExtent || pt.y < 0 || pt.y > previewExtent )
                        continue;

                    aSamples.push_back( pt );
                }
            }
        }

        return previewExtent;
    }

    for( int row = 0; row < PREVIEW_TILE_PITCHES; ++row )
    {
        int xShift = ( layout == PCB_VIA_STITCH_LAYOUT::STAGGERED && ( row % 2 ) ) ? pitch / 2 : 0;

        for( int col = 0; col < PREVIEW_TILE_PITCHES; ++col )
            aSamples.emplace_back( col * pitch + xShift, row * pitch );
    }

    return pitch * PREVIEW_TILE_PITCHES;
}


/// DIALOG_VIA_STITCH_PROPERTIES::buildGuardPreview(): a sample net's tracks, and the fence along them
int buildGuardPreview( BOARD* aBoard, const PCB_VIA_STITCH& aStitch, std::vector<VECTOR2I>& aSamples,
                       json& aTracks, int& aTrackWidth )
{
    const int pitch = aStitch.GetPitch();
    const int extent = pitch * PREVIEW_TILE_PITCHES;

    int viaSize = aStitch.ViaTemplate()->GetWidth( PADSTACK::ALL_LAYERS );

    if( viaSize <= 0 )
        viaSize = pcbIUScale.mmToIU( 0.6 );

    BOARD_DESIGN_SETTINGS& bds = aBoard->GetDesignSettings();

    const int trackWidth = std::max( bds.GetCurrentTrackWidth(), pcbIUScale.mmToIU( 0.05 ) );

    // Determine the clearance for a semi-accurate preview
    int clearance = bds.m_NetSettings->GetDefaultNetclass()->GetClearance();

    for( int code : { aStitch.GetNetCode(), aStitch.GetGuardedNetCode() } )
    {
        NETINFO_ITEM* net = aBoard->FindNet( code );

        if( net && net->GetNetClass() )
        {
            if( net->GetNetClass()->HasClearance() )
                clearance = std::max( clearance, net->GetNetClass()->GetClearance() );
        }
    }

    const std::vector<VECTOR2I> corners = {
        { extent * 12 / 100, extent * 78 / 100 },
        { extent * 38 / 100, extent * 78 / 100 },
        { extent * 62 / 100, extent * 22 / 100 },
        { extent * 88 / 100, extent * 22 / 100 },
    };

    const int polyApproxError = bds.m_MaxError;
    const int safetyMargin = polyApproxError + pcbIUScale.mmToIU( 0.002 );
    const int margin = viaSize / 2 + clearance + safetyMargin;

    SHAPE_POLY_SET envelope;
    SHAPE_POLY_SET guarded;

    for( size_t ii = 1; ii < corners.size(); ++ii )
    {
        PCB_TRACK track( aBoard );
        track.SetLayer( F_Cu );
        track.SetWidth( trackWidth );
        track.SetStart( corners[ii - 1] );
        track.SetEnd( corners[ii] );

        track.TransformShapeToPolygon( envelope, F_Cu, margin, polyApproxError, ERROR_OUTSIDE );
        track.TransformShapeToPolygon( guarded, F_Cu, 0, polyApproxError, ERROR_OUTSIDE );

        aTracks.push_back( { corners[ii - 1].x, corners[ii - 1].y, corners[ii].x, corners[ii].y } );
    }

    envelope.Simplify();
    guarded.Simplify();

    aSamples = PCB_VIA_STITCH::SampleGuardEnvelope( envelope, guarded, pitch,
                                                    []( const VECTOR2I& )
                                                    {
                                                        return true;
                                                    } );

    aTrackWidth = trackWidth;
    return extent;
}


json err( const std::string& aMessage )
{
    return errJson( aMessage );
}
} // namespace


json SHAREDCOPPER::ViaStitchDialogOf( BOARD* aBoard, const PCB_VIA_STITCH* aStitch )
{
    // TransferDataToWindow()
    VECTOR2I pos = aStitch->GetPosition();

    json controls = { { "net", aStitch->GetNetCode() },
                      { "guardedNet", aStitch->GetGuardedNetCode() },
                      { "x", pos.x },
                      { "y", pos.y },
                      { "pitch", aStitch->GetPitch() },
                      { "mode", modeName( aStitch->GetMode() ) },
                      { "layout", layoutName( aStitch->GetLayout() ) },
                      { "seed", aStitch->GetSeed() },
                      { "viaSize", aStitch->GetViaSize() },
                      { "viaDrill", aStitch->GetViaDrill() } };

    return json{ { "ok", true },
                 { "kind", "viaStitch" },
                 { "title", std::string( _( "Via Stitching Properties" ).utf8_str() ) },
                 { "controls", controls } };
}


std::string SHAREDCOPPER::ViaStitchDialogApply( BOARD* aBoard, PCB_VIA_STITCH* aStitch, const json& aControls,
                                                bool aApply )
{
    if( !aControls.is_object() )
        return "controls: an object";

    using CONTROL = std::pair<const char*, std::optional<int>*>;

    std::optional<int> net, guardedNet, x, y, pitch, viaSize, viaDrill;

    for( const CONTROL& c : std::initializer_list<CONTROL>{ { "net", &net },
                                                           { "guardedNet", &guardedNet },
                                                           { "x", &x },
                                                           { "y", &y },
                                                           { "pitch", &pitch },
                                                           { "viaSize", &viaSize },
                                                           { "viaDrill", &viaDrill } } )
    {
        if( std::string e = intControl( aControls, c.first, *c.second ); !e.empty() )
            return e;
    }

    for( const std::optional<int>& code : { net, guardedNet } )
    {
        if( code && ( *code < 0 || !aBoard->FindNet( *code ) ) )
            return "That net is not on this board.";
    }

    std::optional<PCB_VIA_STITCH_MODE> mode;

    if( aControls.contains( "mode" ) )
    {
        std::string m = aControls["mode"].is_string() ? aControls["mode"].get<std::string>() : "";

        if( m == "stitch" )
            mode = PCB_VIA_STITCH_MODE::STITCH;
        else if( m == "guard" )
            mode = PCB_VIA_STITCH_MODE::GUARD;
        else
            return "mode: \"stitch\" or \"guard\"";
    }

    std::optional<PCB_VIA_STITCH_LAYOUT> layout;

    if( aControls.contains( "layout" ) )
    {
        std::string l = aControls["layout"].is_string() ? aControls["layout"].get<std::string>() : "";

        if( l == "plain" )
            layout = PCB_VIA_STITCH_LAYOUT::PLAIN;
        else if( l == "staggered" )
            layout = PCB_VIA_STITCH_LAYOUT::STAGGERED;
        else if( l == "poisson" )
            layout = PCB_VIA_STITCH_LAYOUT::POISSON;
        else
            return "layout: \"plain\", \"staggered\" or \"poisson\"";
    }

    std::optional<uint32_t> seed;

    if( aControls.contains( "seed" ) && !aControls["seed"].is_null() )
    {
        // The dialog's ToULong(): a value it cannot read leaves the seed as it is
        const json& s = aControls["seed"];

        if( s.is_number_unsigned() && s.get<uint64_t>() <= std::numeric_limits<uint32_t>::max() )
            seed = static_cast<uint32_t>( s.get<uint64_t>() );
        else if( !s.is_number() )
            return "seed: a number";
    }

    if( pitch && *pitch < 0 )
        return "Pitch cannot be negative.";

    // The via's own dialog (Configure...: DIALOG_TRACK_VIA_PROPERTIES) checks its diameter and drill
    int diameter = viaSize.value_or( aStitch->GetViaSize() );
    int drill = viaDrill.value_or( aStitch->GetViaDrill() );

    if( viaSize || viaDrill )
    {
        if( std::optional<PCB_VIA::VIA_PARAMETER_ERROR> error = PCB_VIA::ValidateViaParameters( diameter, drill ) )
            return std::string( error->m_Message.utf8_str() );
    }

    if( !aApply )
        return "";

    // TransferDataFromWindow()
    if( net )
        aStitch->SetNetCode( *net );

    if( guardedNet )
        aStitch->SetGuardedNetCode( *guardedNet );

    if( pitch )
        aStitch->SetPitch( *pitch );

    if( mode )
        aStitch->SetMode( *mode );

    if( layout )
        aStitch->SetLayout( *layout );

    if( seed )
        aStitch->SetSeed( *seed );

    // Position: translate the outline to land on the requested first vertex
    VECTOR2I pos = aStitch->GetPosition();
    VECTOR2I delta = VECTOR2I( x.value_or( pos.x ), y.value_or( pos.y ) ) - pos;

    if( delta != VECTOR2I( 0, 0 ) )
        aStitch->Move( delta );

    // The via template's edits (its Configure...)
    if( viaSize )
        aStitch->SetViaSize( *viaSize );

    if( viaDrill )
        aStitch->SetViaDrill( *viaDrill );

    return "";
}


std::string SHAREDCOPPER::ViaStitchPreview( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" ).dump();

    json req = json::parse( aJson, nullptr, false );

    if( !req.is_object() )
        return err( "bad request" ).dump();

    // The dialog's working copy
    PCB_VIA_STITCH stitch( board );
    stitch.InitializeDefaults( board );

    const json controls = req.value( "controls", json::object() );

    if( std::string e = ViaStitchDialogApply( board, &stitch, controls ); !e.empty() )
        return err( e ).dump();

    json out = { { "ok", true }, { "vias", json::array() }, { "tracks", json::array() } };

    if( stitch.GetPitch() <= 0 )
    {
        out["extent"] = 0;
        return out.dump();
    }

    std::vector<VECTOR2I> samples;
    int                   trackWidth = 0;
    int                   extent = stitch.GetMode() == PCB_VIA_STITCH_MODE::GUARD
                                           ? buildGuardPreview( board, stitch, samples, out["tracks"], trackWidth )
                                           : buildStitchPreview( stitch, samples );

    for( const VECTOR2I& pt : samples )
        out["vias"].push_back( { pt.x, pt.y } );

    out["extent"] = extent;
    out["viaSize"] = stitch.GetViaSize();
    out["viaDrill"] = stitch.GetViaDrill();
    out["trackWidth"] = trackWidth;
    return out.dump();
}


std::string SHAREDCOPPER::BoardViaStitchProperties( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" ).dump();

    PCB_VIA_STITCH* stitch = stitchOf( board, json::parse( aJson, nullptr, false ) );

    if( !stitch )
        return err( "That via stitching area no longer exists." ).dump();

    json j = ViaStitchDialogOf( board, stitch );
    j["kiid"] = std::string( stitch->m_Uuid.AsString().utf8_str() );
    return j.dump();
}


std::string SHAREDCOPPER::BoardSetViaStitchProperties( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" ).dump();

    json            req = json::parse( aJson, nullptr, false );
    PCB_VIA_STITCH* stitch = stitchOf( board, req );

    if( !stitch )
        return err( "That via stitching area no longer exists." ).dump();

    if( !req.contains( "controls" ) || !req["controls"].is_object() )
        return err( "bad controls" ).dump();

    GENERATOR_TOOL* genTool = GetGeneratorTool( aBoard );

    if( !genTool )
        return err( "the board has no generator tool" ).dump();

    // The dialog refuses before it changes anything
    if( std::string e = ViaStitchDialogApply( board, stitch, req["controls"], false ); !e.empty() )
        return err( e ).dump();

    // PCB_VIA_STITCH::ShowPropertiesDialog()
    return PushEdit(
                   aBoard,
                   [&]( BOARD_COMMIT& aCommit )
                   {
                       aCommit.Modify( stitch );
                       ViaStitchDialogApply( board, stitch, req["controls"] );

                       stitch->EditStart( genTool, board, &aCommit );
                       stitch->Update( genTool, board, &aCommit );
                       stitch->EditFinish( genTool, board, &aCommit );
                   },
                   _( "Edit Via Stitching" ) )
            .dump();
}


std::string SHAREDCOPPER::BoardExcludeStitchVias( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" ).dump();

    GENERATOR_TOOL* genTool = GetGeneratorTool( aBoard );

    if( !genTool )
        return err( "the board has no generator tool" ).dump();

    std::vector<EDA_ITEM*> items = itemsOf( board, json::parse( aJson, nullptr, false ) );
    bool                   any = false;

    json r = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                any = VIA_STITCH_TOOL::ExcludeVias( board, genTool, aCommit, items );
            },
            _( "Exclude Via From Stitching" ) );

    if( !any )
        return err( "No selected via belongs to a via stitching area." ).dump();

    return r.dump();
}


std::string SHAREDCOPPER::BoardClearStitchExclusions( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" ).dump();

    GENERATOR_TOOL* genTool = GetGeneratorTool( aBoard );

    if( !genTool )
        return err( "the board has no generator tool" ).dump();

    std::vector<EDA_ITEM*> items = itemsOf( board, json::parse( aJson, nullptr, false ) );
    bool                   any = false;

    json r = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                any = VIA_STITCH_TOOL::ClearExclusions( board, genTool, aCommit, items );
            },
            _( "Clear Via Stitching Exclusions" ) );

    if( !any )
        return err( "No exclusions to clear." ).dump();

    return r.dump();
}
