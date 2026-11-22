/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb footprints from libraries (see footprints.h). Placement follows pcbnew's
 * BOARD_EDITOR_CONTROL::PlaceFootprint, updates DIALOG_EXCHANGE_FOOTPRINTS in update mode
 * (BOARD::ExchangeFootprint with the dialog's defaults). Derived from KiCad sources (Copyright The
 * KiCad Developers, GPL-3.0-or-later).
 */

#include "footprints.h"
#include "capture.h"
#include "harness.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <footprint.h>
#include <lib_id.h>
#include <pad.h>
#include <pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.h>
#include <pcbnew_settings.h>
#include <geometry/shape_poly_set.h>
#include <tool/tool_manager.h>

#include <wx/filename.h>

#include <nlohmann/json.hpp>

#include <memory>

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


json polysJson( const SHAPE_POLY_SET& aPolys )
{
    json out = json::array();

    for( int o = 0; o < aPolys.OutlineCount(); o++ )
    {
        const SHAPE_LINE_CHAIN& chain = aPolys.COutline( o );
        json                    pts = json::array();

        for( int i = 0; i < chain.PointCount(); i++ )
        {
            pts.push_back( chain.CPoint( i ).x );
            pts.push_back( chain.CPoint( i ).y );
        }

        out.push_back( pts );
    }

    return out;
}


json pushEdit( int aBoard, const std::function<void( BOARD_COMMIT& )>& aEdit, const wxString& aMessage )
{
    std::vector<json>        groups;
    std::vector<BOARD_ITEM*> orphans;

    {
        std::unique_ptr<BOARD_COMMIT> commit =
                KICADWEB::MakeCaptureCommit( KICADWEB::GetToolManager( aBoard ), &groups, &orphans );
        aEdit( *commit );
        commit->Push( aMessage );
    }

    json ops = KICADWEB::MergeOpGroups( aBoard, groups );

    for( BOARD_ITEM* item : orphans )
        delete item;

    KICADWEB::ViewerAfterCommit( aBoard );
    return { { "ok", true }, { "ops", ops } };
}

} // namespace


std::string KICADWEB::FootprintPreview( const std::string& aLibDir, const std::string& aName )
{
    std::string                err;
    std::unique_ptr<FOOTPRINT> fp = loadFootprint( aLibDir, aName, &err );

    if( !fp )
        return errorJson( err ).dump();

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
            for( PAD* pad : fp->Pads() )
            {
                if( pad->IsOnLayer( layer ) )
                    pad->TransformShapeToPolygon( polys, layer, 0, maxError, ERROR_INSIDE );
            }

            for( BOARD_ITEM* item : fp->GraphicalItems() )
            {
                if( item->IsOnLayer( layer ) )
                    item->TransformShapeToPolygon( polys, layer, 0, maxError, ERROR_INSIDE );
            }
        }

        polys.Simplify();
        layers[lc.name] = polysJson( polys );
    }

    BOX2I bb = fp->GetBoundingBox( false );
    json  j;
    j["ok"] = true;
    j["lib"] = nicknameOf( aLibDir );
    j["name"] = aName;
    j["descr"] = utf8( fp->GetLibDescription() );
    j["tags"] = utf8( fp->GetKeywords() );
    j["pads"] = fp->GetPadCount();
    j["bbox"] = { bb.GetX(), bb.GetY(), bb.GetWidth(), bb.GetHeight() };
    j["layers"] = layers;
    return j.dump();
}


std::string KICADWEB::EditAddFootprint( int aBoard, const std::string& aLibDir, const std::string& aName, double aX,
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
    fp->SetParent( board );

    for( PAD* pad : fp->Pads() )
        pad->SetNetCode( 0 ); // library pads carry orphaned nets

    VECTOR2I pos( KiROUND( aX ), KiROUND( aY ) );

    if( fp->IsFlipped() )
        fp->Flip( fp->GetPosition(), FLIP_DIRECTION::LEFT_RIGHT );

    fp->SetOrientation( ANGLE_0 );
    fp->SetPosition( pos );

    if( opts.is_object() && opts.contains( "rotation" ) && opts["rotation"].is_number() )
        fp->SetOrientationDegrees( opts["rotation"].get<double>() );

    if( opts.is_object() && opts.value( "side", "front" ) == "back" )
    {
        FLIP_DIRECTION dir = FLIP_DIRECTION::LEFT_RIGHT;

        if( PCBNEW_SETTINGS* cfg = dynamic_cast<PCBNEW_SETTINGS*>( GetToolManager( aBoard )->GetSettings() ) )
            dir = cfg->m_FlipDirection;

        fp->Flip( pos, dir );
    }

    FOOTPRINT* added = fp.get();
    json       r = pushEdit( aBoard, [&]( BOARD_COMMIT& c ) { c.Add( fp.release() ); }, wxS( "Place Footprint" ) );
    r["kiid"] = utf8( added->m_Uuid.AsString() );
    return r.dump();
}


std::string KICADWEB::EditUpdateFootprint( int aBoard, const std::string& aKiid, const std::string& aLibDir )
{
    BOARD*      board = GetBoard( aBoard );
    BOARD_ITEM* item = board ? board->ResolveItem( KIID( wxString::FromUTF8( aKiid ) ), true ) : nullptr;

    if( !item || item->Type() != PCB_FOOTPRINT_T )
        return errorJson( "no footprint " + aKiid ).dump();

    FOOTPRINT*  existing = static_cast<FOOTPRINT*>( item );
    std::string err;

    std::unique_ptr<FOOTPRINT> fresh =
            loadFootprint( aLibDir, utf8( existing->GetFPID().GetLibItemName() ), &err );

    if( !fresh )
        return errorJson( err ).dump();

    fresh->SetFPID( existing->GetFPID() );
    fresh->SetParent( board );

    FLIP_DIRECTION dir = FLIP_DIRECTION::LEFT_RIGHT;

    if( PCBNEW_SETTINGS* cfg = dynamic_cast<PCBNEW_SETTINGS*>( GetToolManager( aBoard )->GetSettings() ) )
        dir = cfg->m_FlipDirection;

    bool updated = false, shifted = false;
    json r = pushEdit(
            aBoard,
            [&]( BOARD_COMMIT& c )
            {
                // DIALOG_EXCHANGE_FOOTPRINTS's defaults in update mode
                board->ExchangeFootprint( existing, fresh.release(), c, dir,
                                          true,  // match pad positions
                                          false, // delete extra texts
                                          false, // reset text layers
                                          false, // reset text effects
                                          false, // reset text positions
                                          false, // reset text content
                                          false, // reset fabrication attributes
                                          true,  // reset clearance overrides
                                          true,  // reset 3D models
                                          false, // reset transform
                                          &updated, &shifted );
            },
            wxS( "Update Footprint" ) );

    r["updated"] = updated;
    r["shifted"] = shifted;
    return r.dump();
}


std::string KICADWEB::FootprintLibId( int aBoard, const std::string& aKiid )
{
    BOARD*      board = GetBoard( aBoard );
    BOARD_ITEM* item = board ? board->ResolveItem( KIID( wxString::FromUTF8( aKiid ) ), true ) : nullptr;

    if( !item || item->Type() != PCB_FOOTPRINT_T )
        return "null";

    const LIB_ID& id = static_cast<FOOTPRINT*>( item )->GetFPID();
    return json( { { "lib", utf8( id.GetLibNickname() ) }, { "name", utf8( id.GetLibItemName() ) } } ).dump();
}
