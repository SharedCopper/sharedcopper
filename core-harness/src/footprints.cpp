/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper footprints from libraries (see footprints.h). Placement follows pcbnew's
 * BOARD_EDITOR_CONTROL::PlaceFootprint; changes and updates run the code of pcbnew's Change
 * Footprints / Update Footprints dialogs (footprint_exchange.h, KiCad patch 0031) with the library
 * loaded as PCB_BASE_FRAME::LoadFootprint loads it. Derived from KiCad sources (Copyright The
 * KiCad Developers, GPL-3.0-or-later).
 */

#include "footprints.h"
#include "capture.h"
#include "design_parts.h"
#include "fp_library.h"
#include "harness.h"
#include "project_libs.h"
#include "report_collector.h"
#include "headless_app.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <footprint.h>
#include <footprint_exchange.h>
#include <lib_id.h>
#include <netlist_reader/pcb_netlist_utils.h>
#include <pad.h>
#include <pcb_field.h>
#include <pcb_shape.h>
#include <pcb_text.h>
#include <zones.h>
#include <pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.h>
#include <pcbnew_settings.h>
#include <geometry/shape_poly_set.h>
#include <tool/tool_manager.h>

#include <wx/filename.h>

#include <nlohmann/json.hpp>

#include <map>
#include <memory>
#include <optional>
#include <ranges>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


json errorJson( const std::string& aWhy )
{
    return { { "ok", false }, { "error", aWhy } };
}


/// KiCad's reader on one library directory; nullptr (and @a aError) if it can't load the footprint.
std::unique_ptr<FOOTPRINT> loadFootprint( const std::string& aLibDir, const std::string& aName, std::string* aError )
{
    try
    {
        PCB_IO_KICAD_SEXPR         io;
        std::unique_ptr<FOOTPRINT> fp =
                io.FootprintLoad( wxString::FromUTF8( aLibDir ), wxString::FromUTF8( aName ), false );

        if( !fp )
            *aError = "no footprint " + aName + " in " + aLibDir;

        return fp;
    }
    catch( const IO_ERROR& e )
    {
        *aError = utf8( e.What() );
        return nullptr;
    }
}


/// The library nickname of a .pretty directory (KiCad's global table names each official library
/// after its directory).
std::string nicknameOf( const std::string& aLibDir )
{
    wxFileName dir = wxFileName::DirName( wxString::FromUTF8( aLibDir ) );
    wxString   last = dir.GetDirs().IsEmpty() ? wxString() : dir.GetDirs().Last();
    last.EndsWith( wxS( ".pretty" ), &last );
    return utf8( last );
}


/// The outlines, and the holes in them as outlines too: what is in an odd number of them is filled.
json polysJson( const SHAPE_POLY_SET& aPolys )
{
    json out = json::array();

    for( int o = 0; o < aPolys.OutlineCount(); o++ )
    {
        for( const SHAPE_LINE_CHAIN& chain : aPolys.CPolygon( o ) )
        {
            json pts = json::array();

            for( int i = 0; i < chain.PointCount(); i++ )
            {
                pts.push_back( chain.CPoint( i ).x );
                pts.push_back( chain.CPoint( i ).y );
            }

            out.push_back( pts );
        }
    }

    return out;
}


/// What the page draws of a footprint (FootprintPreview() in footprints.h).
json previewJson( FOOTPRINT& aFootprint )
{
    const int maxError = 5000; // 5 µm: plenty for a preview
    struct LAYER_CLASS
    {
        const char*               name;
        std::vector<PCB_LAYER_ID> layers;
    };
    const LAYER_CLASS classes[] = { { "courtyard", { F_CrtYd } }, { "fab", { F_Fab } },
                                    { "copper", { F_Cu } },       { "back", { B_Cu } },
                                    { "silk", { F_SilkS } } };

    json layers = json::object();

    for( const LAYER_CLASS& lc : classes )
    {
        SHAPE_POLY_SET polys;

        for( PCB_LAYER_ID layer : lc.layers )
        {
            for( PAD* pad : aFootprint.Pads() )
            {
                if( pad->IsOnLayer( layer ) )
                    pad->TransformShapeToPolygon( polys, layer, 0, maxError, ERROR_INSIDE );
            }

            for( BOARD_ITEM* item : aFootprint.GraphicalItems() )
            {
                if( !item->IsOnLayer( layer ) )
                    continue;

                // (its letters; as a shape it is the box around them)
                if( PCB_TEXT* text = dynamic_cast<PCB_TEXT*>( item ) )
                    text->TransformTextToPolySet( polys, 0, maxError, ERROR_INSIDE );
                else
                    item->TransformShapeToPolygon( polys, layer, 0, maxError, ERROR_INSIDE );
            }
        }

        polys.Simplify();
        layers[lc.name] = polysJson( polys );
    }

    SHAPE_POLY_SET holes;

    for( PAD* pad : aFootprint.Pads() )
    {
        if( pad->HasHole() )
            pad->TransformHoleToPolygon( holes, 0, maxError, ERROR_INSIDE );
    }

    holes.Simplify();
    layers["hole"] = polysJson( holes );

    BOX2I bb = aFootprint.GetBoundingBox( false );
    json  j;
    j["ok"] = true;
    j["descr"] = utf8( aFootprint.GetLibDescription() );
    j["tags"] = utf8( aFootprint.GetKeywords() );
    j["pads"] = aFootprint.GetPadCount();
    j["bbox"] = { bb.GetX(), bb.GetY(), bb.GetWidth(), bb.GetHeight() };
    j["layers"] = layers;
    return j;
}

} // namespace


std::unique_ptr<FOOTPRINT> SHAREDCOPPER::LoadLibraryFootprint( const std::string& aLibDir, const std::string& aName,
                                                              std::string* aError )
{
    return loadFootprint( aLibDir, aName, aError );
}


std::string SHAREDCOPPER::FootprintPreview( const std::string& aLibDir, const std::string& aName )
{
    std::string                err;
    std::unique_ptr<FOOTPRINT> fp = loadFootprint( aLibDir, aName, &err );

    if( !fp )
        return errorJson( err ).dump();

    json j = previewJson( *fp );
    j["lib"] = nicknameOf( aLibDir );
    j["name"] = aName;
    return j.dump();
}


std::string SHAREDCOPPER::FootprintShapes( FOOTPRINT& aFootprint )
{
    return previewJson( aFootprint ).dump();
}


std::string SHAREDCOPPER::CompareFootprint( int aBoard, int aSch, const std::string& aKiid, const std::string& aLibRoot )
{
    BOARD*      board = GetBoard( aBoard );
    BOARD_ITEM* item = board ? board->ResolveItem( KIID( wxString::FromUTF8( aKiid ) ), true ) : nullptr;

    if( !item || item->Type() != PCB_FOOTPRINT_T )
        return errorJson( "no footprint " + aKiid ).dump();

    // BOARD_INSPECTION_TOOL::DiffFootprint()
    FOOTPRINT*     fp = static_cast<FOOTPRINT*>( item );
    const LIB_ID   id = fp->GetFPID();
    const wxString lib = id.GetLibNickname();
    const wxString name = id.GetLibItemName();
    json           j = { { "ok", true },
                         { "reference", utf8( fp->GetReference() ) },
                         { "lib", utf8( lib ) },
                         { "name", utf8( name ) },
                         { "differences", json::array() } };

    // As FOOTPRINT_DIFF_WIDGET shows it: turned and flipped back to how the library has it
    std::unique_ptr<FOOTPRINT> placed( static_cast<FOOTPRINT*>( fp->Clone() ) );
    placed->Move( -placed->GetPosition() );

    if( placed->IsFlipped() )
        placed->Flip( { 0, 0 }, FLIP_DIRECTION::TOP_BOTTOM );

    if( placed->GetOrientation() != ANGLE_0 )
        placed->Rotate( { 0, 0 }, -placed->GetOrientation() );

    j["placed"] = previewJson( *placed );

    if( lib.IsEmpty() )
    {
        j["missing"] = "This footprint doesn't name a library.";
        return j.dump();
    }

    LIBRARY_SOURCE source( LibProject( aSch ), aLibRoot );
    j["library"] = json::parse( LibNeed( source.Libraries(), lib ) );

    if( !source.Libraries().Available( lib ) )
        return j.dump();

    std::string                err;
    std::unique_ptr<FOOTPRINT> saved = loadFootprint( source.Libraries().Path( lib ), utf8( name ), &err );

    if( !saved )
    {
        j["missing"] = "The library no longer has " + utf8( name ) + ".";
        return j.dump();
    }

    REPORT_COLLECTOR reporter;
    j["same"] = !fp->FootprintNeedsUpdate( saved.get(), 0, &reporter );
    j["differences"] = reporter.Json();
    j["saved"] = previewJson( *saved );
    return j.dump();
}


namespace
{
/// The request's "selected" footprints, or all of them.
std::vector<FOOTPRINT*> requestedFootprints( const BOARD& aBoard, const json& aIn )
{
    std::optional<std::set<std::string>> selected;

    if( aIn.contains( "selected" ) && aIn["selected"].is_array() )
        selected = aIn["selected"].get<std::set<std::string>>();

    std::vector<FOOTPRINT*> out;

    for( FOOTPRINT* footprint : aBoard.Footprints() )
    {
        if( !selected || selected->contains( utf8( footprint->m_Uuid.AsString() ) ) )
            out.push_back( footprint );
    }

    return out;
}


std::string fpidText( const LIB_ID& aId )
{
    return utf8( aId.Format() );
}


/// A footprint of the board as its library would have it: as PCB_IO_KICAD_SEXPR::FootprintSave() saves one, and without
/// what the part on the board says.
std::unique_ptr<FOOTPRINT> libraryFootprint( const BOARD& aBoard, const FOOTPRINT& aPlaced )
{
    std::unique_ptr<FOOTPRINT> footprint( static_cast<FOOTPRINT*>( aPlaced.Clone() ) );

    footprint->SetOrientation( ANGLE_0 );

    if( footprint->IsFlipped() )
        footprint->Flip( footprint->GetPosition(), FLIP_DIRECTION::TOP_BOTTOM );

    // Turning a part sets its texts upright, so turning it back leaves some of them upside down
    for( PCB_FIELD* field : footprint->GetFields() )
        field->KeepUpright();

    for( BOARD_ITEM* item : footprint->GraphicalItems() )
    {
        if( PCB_TEXT* text = dynamic_cast<PCB_TEXT*>( item ) )
            text->KeepUpright();
    }

    footprint->SetPosition( { 0, 0 } );
    footprint->SetParentGroup( nullptr );
    footprint->SetParent( nullptr );
    footprint->ClearAllNets();

    footprint->SetReference( wxS( "REF**" ) );
    footprint->SetValue( footprint->GetFPID().GetUniStringLibItemName() );
    footprint->GetField( FIELD_T::DATASHEET )->SetText( wxEmptyString );
    footprint->GetField( FIELD_T::DESCRIPTION )->SetText( wxEmptyString );
    std::erase_if( footprint->GetFields(),
                   []( PCB_FIELD* aField )
                   {
                       if( aField->IsMandatory() )
                           return false;

                       delete aField;
                       return true;
                   } );

    std::vector<wxString> variants;

    for( const auto& [name, variant] : footprint->GetVariants() )
        variants.push_back( name );

    for( const wxString& name : variants )
        footprint->DeleteVariant( name );

    footprint->SetPath( KIID_PATH() );
    footprint->SetSheetname( wxEmptyString );
    footprint->SetSheetfile( wxEmptyString );
    footprint->SetLocked( false );
    footprint->SetDNP( false );

    // A model that the board keeps goes along
    const wxString prefix = wxString( FILEEXT::KiCadUriPrefix ) + wxS( "://" );

    for( const FP_3DMODEL& model : footprint->Models() )
    {
        wxString name;

        if( !model.m_Filename.StartsWith( prefix, &name ) || footprint->GetEmbeddedFiles()->HasFile( name ) )
            continue;

        const auto& files = aBoard.GetEmbeddedFiles()->EmbeddedFileMap();

        if( auto it = files.find( name ); it != files.end() && it->second )
            footprint->GetEmbeddedFiles()->AddFile( new EMBEDDED_FILES::EMBEDDED_FILE( *it->second ) );
    }

    return footprint;
}
} // namespace


std::string SHAREDCOPPER::BoardLibraryParts( int aBoard, const std::string& aJson )
{
    BOARD*     board = GetBoard( aBoard );
    const json in = json::parse( aJson, nullptr, false );

    if( !board || !in.is_object() )
        return errorJson( "bad board handle or request" ).dump();

    DESIGN_PARTS<FOOTPRINT, FOOTPRINT> parts(
            []( FOOTPRINT& aPlaced, const FOOTPRINT& aPart )
            {
                return !aPlaced.FootprintNeedsUpdate( &aPart, BOARD_ITEM::COMPARE_FLAGS::DRC );
            } );
    int unnamed = 0;

    for( FOOTPRINT* footprint : requestedFootprints( *board, in ) )
    {
        const LIB_ID& id = footprint->GetFPID();

        if( id.GetLibItemName().empty() )
        {
            unnamed++;
            continue;
        }

        parts.Add( fpidText( id ), id.GetUniStringLibItemName(), { footprint->GetReference() }, *footprint,
                   [&]() { return libraryFootprint( *board, *footprint ); } );
    }

    const json out = parts.Json(
            []( FOOTPRINT& aPart, const wxString& aName )
            {
                aPart.SetFPID( LIB_ID( wxEmptyString, aName ) );
                aPart.SetValue( aName );
                return FpLibraryText( aPart );
            } );
    return json{ { "ok", true }, { "parts", out }, { "unnamed", unnamed } }.dump();
}


std::string SHAREDCOPPER::BoardLinkParts( int aBoard, const std::string& aJson )
{
    BOARD*     board = GetBoard( aBoard );
    const json in = json::parse( aJson, nullptr, false );

    if( !board || !in.is_object() )
        return errorJson( "bad board handle or request" ).dump();

    std::map<std::string, LIB_ID> to;

    for( const json& link : in.value( "links", json::array() ) )
    {
        LIB_ID id;

        if( id.Parse( UTF8( link.value( "to", "" ) ) ) >= 0 || !id.IsValid() )
            return errorJson( "bad library id " + link.value( "to", "" ) ).dump();

        to[link.value( "from", "" )] = id;
    }

    std::vector<std::pair<FOOTPRINT*, LIB_ID>> changes;

    for( FOOTPRINT* footprint : requestedFootprints( *board, in ) )
    {
        if( auto it = to.find( fpidText( footprint->GetFPID() ) ); it != to.end() && it->second != footprint->GetFPID() )
            changes.emplace_back( footprint, it->second );
    }

    json result = { { "ok", true }, { "ops", json::array() } };

    if( !changes.empty() )
    {
        result = PushEdit(
                aBoard,
                [&]( BOARD_COMMIT& aCommit )
                {
                    for( const auto& [footprint, id] : changes )
                    {
                        aCommit.Modify( footprint );
                        footprint->SetFPID( id );
                    }
                },
                _( "Update Library Identifiers" ) );
    }

    result["count"] = changes.size();
    return result.dump();
}


std::string SHAREDCOPPER::EditAddFootprint( int aBoard, const std::string& aLibDir, const std::string& aName, double aX,
                                            double aY, const std::string& aOptsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorJson( "bad board handle" ).dump();

    json        opts = json::parse( aOptsJson, nullptr, false );
    std::string err;

    std::unique_ptr<FOOTPRINT> fp = loadFootprint( aLibDir, aName, &err );

    if( !fp )
        return errorJson( err ).dump();

    std::string lib = opts.is_object() ? opts.value( "lib", nicknameOf( aLibDir ) ) : nicknameOf( aLibDir );
    fp->SetFPID( LIB_ID( wxString::FromUTF8( lib ), wxString::FromUTF8( aName ) ) );

    // As BOARD_EDITOR_CONTROL::PlaceFootprint
    fp->SetLink( niluuid );

    for( PAD* pad : fp->Pads() )
        pad->SetNetCode( 0 ); // library pads carry orphaned nets

    if( fp->IsFlipped() )
        fp->Flip( fp->GetPosition(), FLIP_DIRECTION::LEFT_RIGHT );

    fp->SetOrientation( ANGLE_0 );
    return PlaceNewFootprint( aBoard, std::move( fp ), VECTOR2I( KiROUND( aX ), KiROUND( aY ) ), aOptsJson, wxS( "Place Footprint" ) );
}


std::string SHAREDCOPPER::PlaceNewFootprint( int aBoard, std::unique_ptr<FOOTPRINT> aFootprint, const VECTOR2I& aAt,
                                             const std::string& aOptsJson, const wxString& aMessage )
{
    BOARD*     board = GetBoard( aBoard );
    const json opts = json::parse( aOptsJson, nullptr, false );

    if( !board || !GetToolManager( aBoard ) )
        return errorJson( "bad board handle" ).dump();

    aFootprint->SetParent( board );
    aFootprint->SetPosition( aAt );

    if( opts.is_object() && opts.contains( "rotation" ) && opts["rotation"].is_number() )
        aFootprint->SetOrientationDegrees( opts["rotation"].get<double>() );

    if( opts.is_object() && opts.value( "side", "front" ) == "back" )
    {
        FLIP_DIRECTION dir = FLIP_DIRECTION::LEFT_RIGHT;

        if( PCBNEW_SETTINGS* cfg = dynamic_cast<PCBNEW_SETTINGS*>( GetToolManager( aBoard )->GetSettings() ) )
            dir = cfg->m_FlipDirection;

        aFootprint->Flip( aAt, dir );
    }

    FOOTPRINT* added = aFootprint.get();
    json       r = SHAREDCOPPER::PushEdit( aBoard, [&]( BOARD_COMMIT& c ) { c.Add( aFootprint.release() ); }, aMessage );
    r["kiid"] = utf8( added->m_Uuid.AsString() );
    return r.dump();
}


namespace
{

const char* zoneConnectionName( ZONE_CONNECTION aConnection )
{
    switch( aConnection )
    {
    case ZONE_CONNECTION::INHERITED:   return "inherited";
    case ZONE_CONNECTION::NONE:        return "none";
    case ZONE_CONNECTION::THERMAL:     return "thermal";
    case ZONE_CONNECTION::FULL:        return "solid";
    case ZONE_CONNECTION::THT_THERMAL: return "thermal_pth";
    }

    return "?";
}


const char* severityName( SEVERITY aSeverity )
{
    switch( aSeverity )
    {
    case RPT_SEVERITY_ERROR:   return "error";
    case RPT_SEVERITY_WARNING: return "warning";
    case RPT_SEVERITY_INFO:    return "info";
    case RPT_SEVERITY_ACTION:  return "action";
    default:                   return "other";
    }
}


json optionalJson( const std::optional<int>& aValue )
{
    return aValue ? json( *aValue ) : json( nullptr );
}


json optionalJson( const std::optional<double>& aValue )
{
    return aValue ? json( *aValue ) : json( nullptr );
}


json textJson( const BOARD& aBoard, const PCB_TEXT& aText )
{
    VECTOR2I rel = aText.GetFPRelativePosition();
    json     j;
    j["text"] = utf8( aText.GetText() );
    j["layer"] = utf8( aBoard.GetLayerName( aText.GetLayer() ) );
    j["visible"] = aText.IsVisible();
    j["x"] = rel.x;
    j["y"] = rel.y;
    j["angle"] = aText.GetTextAngle().AsDegrees();
    j["size"] = { aText.GetTextSize().x, aText.GetTextSize().y };
    j["thickness"] = aText.GetTextThickness();
    j["mirrored"] = aText.IsMirrored();
    j["keepUpright"] = aText.IsKeepUpright();
    j["uuid"] = utf8( aText.m_Uuid.AsString() );
    return j;
}


json footprintJson( const BOARD& aBoard, const FOOTPRINT& aFp )
{
    json j;
    j["kiid"] = utf8( aFp.m_Uuid.AsString() );
    j["libId"] = utf8( aFp.GetFPID().Format().wx_str() );
    j["ref"] = utf8( aFp.GetReference() );
    j["value"] = utf8( aFp.GetFieldValueForVariant( aBoard.GetCurrentVariant(), aFp.Value().GetName() ) );
    j["x"] = aFp.GetPosition().x;
    j["y"] = aFp.GetPosition().y;
    j["orientation"] = aFp.GetOrientation().AsDegrees();
    j["layer"] = utf8( aBoard.GetLayerName( aFp.GetLayer() ) );
    j["locked"] = aFp.IsLocked();
    j["attributes"] = aFp.GetAttributes();
    j["zoneConnection"] = zoneConnectionName( aFp.GetLocalZoneConnection() );
    j["clearance"] = optionalJson( aFp.GetLocalClearance() );
    j["solderMaskMargin"] = optionalJson( aFp.GetLocalSolderMaskMargin() );
    j["solderPasteMargin"] = optionalJson( aFp.GetLocalSolderPasteMargin() );
    j["solderPasteRatio"] = optionalJson( aFp.GetLocalSolderPasteMarginRatio() );
    j["path"] = utf8( aFp.GetPath().AsString() );
    j["models"] = json::array();

    for( const FP_3DMODEL& model : aFp.Models() )
        j["models"].push_back( utf8( model.m_Filename ) );

    j["pads"] = json::array();

    for( const PAD* pad : aFp.Pads() )
    {
        json p;
        p["number"] = utf8( pad->GetNumber() );
        p["uuid"] = utf8( pad->m_Uuid.AsString() );
        p["net"] = utf8( pad->GetNetname() );
        p["x"] = pad->GetPosition().x;
        p["y"] = pad->GetPosition().y;
        p["copper"] = pad->IsOnCopperLayer();
        p["zoneConnection"] = zoneConnectionName( pad->GetLocalZoneConnection() );
        p["clearance"] = optionalJson( pad->GetLocalClearance() );
        j["pads"].push_back( p );
    }

    j["fields"] = json::array();

    for( const PCB_FIELD* field : aFp.GetFields() )
    {
        json f = textJson( aBoard, *field );
        f["name"] = utf8( field->GetName() );
        j["fields"].push_back( f );
    }

    j["texts"] = json::array();

    for( const BOARD_ITEM* item : aFp.GraphicalItems() )
    {
        if( item->Type() == PCB_TEXT_T )
            j["texts"].push_back( textJson( aBoard, *static_cast<const PCB_TEXT*>( item ) ) );
    }

    return j;
}


/// The request's options over KiCad's dialog defaults for the mode.
FOOTPRINT_EXCHANGE_OPTIONS exchangeOptions( bool aUpdateMode, const json& aOverrides )
{
    FOOTPRINT_EXCHANGE_OPTIONS opts = FOOTPRINT_EXCHANGE_OPTIONS::Defaults( aUpdateMode );

    if( !aOverrides.is_object() )
        return opts;

    auto take = [&]( const char* aName, bool& aField )
    {
        if( aOverrides.contains( aName ) && aOverrides[aName].is_boolean() )
            aField = aOverrides[aName].get<bool>();
    };

    take( "matchPadPositions", opts.matchPadPositions );
    take( "removeExtraTexts", opts.removeExtraTexts );
    take( "resetTextLayers", opts.resetTextLayers );
    take( "resetTextEffects", opts.resetTextEffects );
    take( "resetTextPositions", opts.resetTextPositions );
    take( "resetTextContent", opts.resetTextContent );
    take( "resetFabricationAttrs", opts.resetFabricationAttrs );
    take( "resetClearanceOverrides", opts.resetClearanceOverrides );
    take( "reset3DModels", opts.reset3DModels );
    take( "resetTransform", opts.resetTransform );
    return opts;
}


json optionsJson( const FOOTPRINT_EXCHANGE_OPTIONS& aOpts )
{
    return { { "matchPadPositions", aOpts.matchPadPositions },
             { "removeExtraTexts", aOpts.removeExtraTexts },
             { "resetTextLayers", aOpts.resetTextLayers },
             { "resetTextEffects", aOpts.resetTextEffects },
             { "resetTextPositions", aOpts.resetTextPositions },
             { "resetTextContent", aOpts.resetTextContent },
             { "resetFabricationAttrs", aOpts.resetFabricationAttrs },
             { "resetClearanceOverrides", aOpts.resetClearanceOverrides },
             { "reset3DModels", aOpts.reset3DModels },
             { "resetTransform", aOpts.resetTransform } };
}


std::optional<FOOTPRINT_EXCHANGE_MATCH> matchModeFrom( const std::string& aBy )
{
    if( aBy == "all" )
        return FOOTPRINT_EXCHANGE_MATCH::ALL;
    if( aBy == "selected" )
        return FOOTPRINT_EXCHANGE_MATCH::SELECTION;
    if( aBy == "reference" )
        return FOOTPRINT_EXCHANGE_MATCH::REFERENCE;
    if( aBy == "value" )
        return FOOTPRINT_EXCHANGE_MATCH::VALUE;
    if( aBy == "libId" )
        return FOOTPRINT_EXCHANGE_MATCH::FPID;
    return std::nullopt;
}

} // namespace


std::string SHAREDCOPPER::EditExchangeFootprints( int aBoard, const std::string& aLibRoot, const std::string& aRequestJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorJson( "bad board handle" ).dump();

    json req = json::parse( aRequestJson, nullptr, false );

    if( !req.is_object() )
        return errorJson( "the request is not a JSON object" ).dump();

    std::string mode = req.value( "mode", "change" );

    if( mode != "change" && mode != "update" )
        return errorJson( "mode must be change or update" ).dump();

    bool                       updateMode = mode == "update";
    FOOTPRINT_EXCHANGE_OPTIONS opts = exchangeOptions( updateMode, req.value( "options", json::object() ) );

    // Which footprint goes to which library footprint: an explicit list ({ref | kiid, libId}),
    // or one of the dialog's match modes with one library id
    std::map<FOOTPRINT*, LIB_ID> targets;

    auto parseId = [&]( const std::string& aText, LIB_ID* aId ) -> bool
    {
        return aId->Parse( wxString::FromUTF8( aText ) ) < 0 && aId->IsValid();
    };

    if( req.contains( "exchanges" ) )
    {
        if( !req["exchanges"].is_array() || req["exchanges"].empty() )
            return errorJson( "exchanges must be a non-empty array" ).dump();

        for( const json& e : req["exchanges"] )
        {
            FOOTPRINT*  fp = nullptr;
            std::string who;

            if( e.contains( "kiid" ) && e["kiid"].is_string() )
            {
                who = e["kiid"].get<std::string>();
                BOARD_ITEM* item = board->ResolveItem( KIID( wxString::FromUTF8( who ) ), true );
                fp = item && item->Type() == PCB_FOOTPRINT_T ? static_cast<FOOTPRINT*>( item ) : nullptr;
            }
            else if( e.contains( "ref" ) && e["ref"].is_string() )
            {
                who = e["ref"].get<std::string>();
                int count = 0;

                for( FOOTPRINT* candidate : board->Footprints() )
                {
                    if( utf8( candidate->GetReference() ) == who )
                    {
                        fp = candidate;
                        count++;
                    }
                }

                if( count > 1 )
                    return errorJson( "more than one footprint is " + who ).dump();
            }
            else
            {
                return errorJson( "each exchange needs a ref or a kiid" ).dump();
            }

            if( !fp )
                return errorJson( "no footprint " + who ).dump();

            if( targets.count( fp ) )
                return errorJson( who + " is listed twice" ).dump();

            LIB_ID id = fp->GetFPID();

            if( !updateMode && ( !e.contains( "libId" ) || !e["libId"].is_string()
                                 || !parseId( e["libId"].get<std::string>(), &id ) ) )
            {
                return errorJson( "exchange of " + who + " needs a valid libId" ).dump();
            }

            targets[fp] = id;
        }
    }
    else if( req.contains( "match" ) && req["match"].is_object() )
    {
        const json& m = req["match"];
        std::optional<FOOTPRINT_EXCHANGE_MATCH> by = matchModeFrom( m.value( "by", "" ) );

        if( !by )
            return errorJson( "match.by must be all, selected, reference, value or libId" ).dump();

        // "All footprints" is a mode of the update dialog only
        if( !updateMode && *by == FOOTPRINT_EXCHANGE_MATCH::ALL )
            return errorJson( "the change dialog has no match-all mode" ).dump();

        LIB_ID newId;

        if( !updateMode && !parseId( req.value( "libId", "" ), &newId ) )
            return errorJson( "change needs a valid libId" ).dump();

        FOOTPRINT*  current = nullptr;
        std::string currentKiid = m.value( "current", "" );

        if( !currentKiid.empty() )
        {
            BOARD_ITEM* item = board->ResolveItem( KIID( wxString::FromUTF8( currentKiid ) ), true );
            current = item && item->Type() == PCB_FOOTPRINT_T ? static_cast<FOOTPRINT*>( item ) : nullptr;
        }

        wxString spec = wxString::FromUTF8( m.value( "spec", "" ) );

        for( FOOTPRINT* fp : board->Footprints() )
        {
            if( FootprintExchangeMatches( fp, *by, spec, current ) )
                targets[fp] = updateMode ? fp->GetFPID() : newId;
        }
    }
    else
    {
        return errorJson( "the request needs exchanges or match" ).dump();
    }

    // As PCB_BASE_FRAME::LoadFootprint: the library footprint as the library adapter loads it (new UUIDs, the
    // library's nickname, no nets), made ready for this board, from the libraries of the project whose schematic
    // is open in this core ("sch": its handle) and the user (project_libs.h)
    std::string    loadError;
    LIBRARY_SOURCE source( LibProject( req.value( "sch", 0 ) ), aLibRoot );

    auto loader = [&]( const LIB_ID& aId ) -> FOOTPRINT*
    {
        FOOTPRINT* fp = source.Load( board, aId, &loadError );

        if( fp )
            fp->ClearAllNets();

        return fp;
    };

    // Every library footprint must exist before anything changes (the dialog would skip a missing
    // one and change the rest; a request is all or nothing)
    for( const auto& [fp, id] : targets )
    {
        std::unique_ptr<FOOTPRINT> probe( loader( id ) );

        if( !probe )
        {
            return errorJson( "library footprint " + utf8( id.Format().wx_str() ) + " not found for "
                              + utf8( fp->GetReference() ) + ( loadError.empty() ? "" : ": " + loadError ) )
                    .dump();
        }
    }

    FLIP_DIRECTION dir = FLIP_DIRECTION::LEFT_RIGHT;

    if( PCBNEW_SETTINGS* cfg = dynamic_cast<PCBNEW_SETTINGS*>( GetToolManager( aBoard )->GetSettings() ) )
        dir = cfg->m_FlipDirection;

    json results = json::array();
    std::vector<FOOTPRINT*> exchanged;

    json r = SHAREDCOPPER::PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& c )
            {
                // The dialog's order: from the last footprint on the board to the first
                for( FOOTPRINT* fp : std::ranges::reverse_view( board->Footprints() ) )
                {
                    auto it = targets.find( fp );

                    if( it == targets.end() )
                        continue;

                    json                      before = footprintJson( *board, *fp );
                    FOOTPRINT_EXCHANGE_RESULT res = ExchangeFootprintFromLibrary(
                            board, fp, it->second, updateMode, opts, dir, loader, c );

                    json j;
                    j["ref"] = before["ref"];
                    j["kiid"] = before["kiid"];
                    j["from"] = before["libId"];
                    j["to"] = utf8( it->second.Format().wx_str() );
                    j["message"] = utf8( res.message );
                    j["severity"] = severityName( res.severity );
                    j["updated"] = res.updated;
                    j["shifted"] = res.shifted;
                    j["padChanges"] = { { "moved", res.padChanges.moved },
                                        { "added", res.padChanges.added },
                                        { "removed", res.padChanges.removed } };
                    j["before"] = before;
                    results.push_back( j );
                    exchanged.push_back( res.newFootprint );
                }
            },
            updateMode ? wxS( "Update Footprint" ) : wxS( "Change Footprint" ) );

    // The footprints as they are on the board now
    for( size_t i = 0; i < exchanged.size(); i++ )
    {
        if( exchanged[i] )
            results[i]["after"] = footprintJson( *board, *exchanged[i] );
    }

    r["mode"] = mode;
    r["options"] = optionsJson( opts );
    r["results"] = results;
    return r.dump();
}


std::string SHAREDCOPPER::FootprintInfo( int aBoard, const std::string& aKiidOrRef )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return "null";

    BOARD_ITEM* item = board->ResolveItem( KIID( wxString::FromUTF8( aKiidOrRef ) ), true );

    if( item && item->Type() == PCB_FOOTPRINT_T )
        return footprintJson( *board, *static_cast<FOOTPRINT*>( item ) ).dump();

    for( FOOTPRINT* fp : board->Footprints() )
    {
        if( utf8( fp->GetReference() ) == aKiidOrRef )
            return footprintJson( *board, *fp ).dump();
    }

    return "null";
}


std::string SHAREDCOPPER::FootprintLibId( int aBoard, const std::string& aKiid )
{
    BOARD*      board = GetBoard( aBoard );
    BOARD_ITEM* item = board ? board->ResolveItem( KIID( wxString::FromUTF8( aKiid ) ), true ) : nullptr;

    if( !item || item->Type() != PCB_FOOTPRINT_T )
        return "null";

    const LIB_ID& id = static_cast<FOOTPRINT*>( item )->GetFPID();
    return json( { { "lib", utf8( id.GetLibNickname() ) }, { "name", utf8( id.GetLibItemName() ) } } ).dump();
}


std::string SHAREDCOPPER::BoardOutlineFromCourtyards( int aBoard, const std::string& aRequestJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    json                    req = json::parse( aRequestJson, nullptr, false );
    std::vector<FOOTPRINT*> footprints;

    if( req.is_object() && req.contains( "kiids" ) && req["kiids"].is_array() )
    {
        for( const json& kiid : req["kiids"] )
        {
            BOARD_ITEM* item = kiid.is_string()
                                       ? board->ResolveItem( KIID( wxString::FromUTF8( kiid.get<std::string>() ) ), true )
                                       : nullptr;

            if( item && item->Type() == PCB_FOOTPRINT_T )
                footprints.push_back( static_cast<FOOTPRINT*>( item ) );
        }
    }

    if( footprints.empty() )
        return errorJson( "Select a footprint first." ).dump();

    // (a footprint's shapes hold board coordinates, so a copy needs no transform; but a shape also keeps its
    // geometry relative to its footprint, which a save writes: Move() redoes that for the board)
    const int width = board->GetDesignSettings().GetLineThickness( Edge_Cuts );
    int       count = 0;

    json r = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                for( FOOTPRINT* fp : footprints )
                {
                    for( BOARD_ITEM* item : fp->GraphicalItems() )
                    {
                        if( item->Type() != PCB_SHAPE_T || ( item->GetLayer() != F_CrtYd && item->GetLayer() != B_CrtYd ) )
                            continue;

                        PCB_SHAPE* shape = static_cast<PCB_SHAPE*>( item->Duplicate( false ) );
                        shape->SetParent( board );
                        shape->SetParentGroup( nullptr );
                        shape->Move( VECTOR2I( 0, 0 ) );
                        shape->SetLayer( Edge_Cuts );
                        shape->SetStroke( STROKE_PARAMS( width, LINE_STYLE::SOLID ) );
                        shape->SetFilled( false );
                        shape->SetLocked( false );
                        aCommit.Add( shape );
                        count++;
                    }
                }
            },
            _( "Copy Courtyard to Edge.Cuts" ) );

    if( !count )
        return errorJson( footprints.size() == 1 ? "This footprint has no courtyard."
                                                 : "None of the selected footprints have a courtyard." )
                .dump();

    r["count"] = count;
    return r.dump();
}
