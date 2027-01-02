/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper autorouting, the board side: see autoroute.h.
 */

#include "autoroute.h"
#include "autoroute_rules.h"
#include "autoroute_swap.h"
#include "capture.h"
#include "harness.h"
#include "report_collector.h"

#include <base_units.h>
#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <commit.h>
#include <connectivity/connectivity_data.h>
#include <footprint.h>
#include <ki_exception.h>
#include <locale_io.h>
#include <netclass.h>
#include <netinfo.h>
#include <pad.h>
#include <pcb_marker.h>
#include <pcb_track.h>
#include <project/net_settings.h>
#include <richio.h>
#include <specctra_import_export/specctra.h>

#include <nlohmann/json.hpp>

#include <wx/filename.h>

#include <algorithm>
#include <chrono>
#include <cstdlib>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <tuple>
#include <unordered_map>
#include <vector>

using json = nlohmann::json;

namespace
{

using CLOCK = std::chrono::steady_clock;

/// A track or via the router returned unchanged is the existing one if its ends (or position) and
/// sizes are within this of it (nm). Sessions come back at the design's resolution (0.1 um for
/// KiCad's export), so an untouched item differs from the original by at most that rounding.
constexpr int MATCH_TOLERANCE = 1000;


std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


json errorJson( const std::string& aWhy )
{
    return { { "ok", false }, { "error", aWhy } };
}


double msSince( CLOCK::time_point aStart )
{
    return std::chrono::duration<double, std::milli>( CLOCK::now() - aStart ).count();
}


bool isRoute( const BOARD_ITEM* aItem )
{
    KICAD_T t = aItem->Type();
    return t == PCB_TRACE_T || t == PCB_ARC_T || t == PCB_VIA_T;
}


/// The board's tracks and vias with their lock state, restored when this goes out of scope.
class LOCKS
{
public:
    explicit LOCKS( BOARD* aBoard )
    {
        for( PCB_TRACK* t : aBoard->Tracks() )
            m_saved.emplace_back( t, t->IsLocked() );
    }

    ~LOCKS()
    {
        for( auto& [t, locked] : m_saved )
            t->SetLocked( locked );
    }

private:
    std::vector<std::pair<PCB_TRACK*, bool>> m_saved;
};


/// A net class like @a aFrom, for its sizes and clearance, under a name the router is told to ignore.
std::shared_ptr<NETCLASS> ignoredCopyOf( const NETCLASS* aFrom, const wxString& aName )
{
    auto nc = std::make_shared<NETCLASS>( aName, false );

    if( aFrom )
    {
        nc->SetClearance( aFrom->GetClearanceOpt() );
        nc->SetTrackWidth( aFrom->GetTrackWidthOpt() );
        nc->SetViaDiameter( aFrom->GetViaDiameterOpt() );
        nc->SetViaDrill( aFrom->GetViaDrillOpt() );
        nc->SetuViaDiameter( aFrom->GetuViaDiameterOpt() );
        nc->SetuViaDrill( aFrom->GetuViaDrillOpt() );
    }

    return nc;
}


/// Where a footprint is.
struct PLACE_OF
{
    explicit PLACE_OF( const FOOTPRINT& aFp ) :
            pos( aFp.GetPosition() ), angle( aFp.GetOrientation() ), back( aFp.IsFlipped() )
    {
    }

    void Put( FOOTPRINT& aFp ) const
    {
        aFp.SetPosition( pos );

        if( aFp.IsFlipped() != back )
            aFp.Flip( pos, FLIP_DIRECTION::TOP_BOTTOM );

        aFp.SetOrientation( angle );
    }

    VECTOR2I  pos;
    EDA_ANGLE angle;
    bool      back;
};


/**
 * A commit that only records what KiCad's session import stages (SPECCTRA_DB::FromSESSION): the
 * tracks it removes (still on the board), the tracks and vias it adds (owned here), and where the
 * footprints it moves were (it moves them on the board itself). The caller decides what goes into the real
 * commit.
 */
class SESSION_RECORDER : public COMMIT
{
public:
    /// @param aPlaces: footprint moves are taken as well
    explicit SESSION_RECORDER( bool aPlaces ) : m_places( aPlaces ) {}

    using COMMIT::Stage;

    COMMIT& Stage( EDA_ITEM* aItem, CHANGE_TYPE aChangeType, BASE_SCREEN* aScreen = nullptr,
                   RECURSE_MODE aRecurse = RECURSE_MODE::NO_RECURSE ) override
    {
        switch( aChangeType & CHT_TYPE )
        {
        case CHT_ADD:
            m_added.emplace_back( static_cast<BOARD_ITEM*>( aItem ) );
            break;

        case CHT_REMOVE:
            m_removed.push_back( static_cast<BOARD_ITEM*>( aItem ) );
            break;

        default:
            // Footprint moves, if they are taken (SetImportPlacement()). Anything else means a KiCad change this
            // code does not know about
            if( m_places && aItem->Type() == PCB_FOOTPRINT_T )
                m_moved.try_emplace( static_cast<FOOTPRINT*>( aItem ), PLACE_OF( *static_cast<FOOTPRINT*>( aItem ) ) );
            else
                ++m_unexpected;

            break;
        }

        return *this;
    }

    void Push( const wxString&, int ) override {}
    void Revert() override {}
    void RevertToCheckpoint( int ) override {}
    EDA_ITEM* ResolveItem( KIID& ) override { return nullptr; }

    std::vector<std::unique_ptr<BOARD_ITEM>> m_added;
    std::vector<BOARD_ITEM*>                 m_removed;
    std::map<FOOTPRINT*, PLACE_OF>           m_moved; ///< where they were
    int                                      m_unexpected = 0;

protected:
    EDA_ITEM* undoLevelItem( EDA_ITEM* aItem ) const override { return aItem; }
    EDA_ITEM* makeImage( EDA_ITEM* ) const override { return nullptr; }

private:
    bool m_places;
};


bool near( const VECTOR2I& a, const VECTOR2I& b )
{
    return std::abs( a.x - b.x ) <= MATCH_TOLERANCE && std::abs( a.y - b.y ) <= MATCH_TOLERANCE;
}


bool nearSize( int a, int b )
{
    return std::abs( a - b ) <= MATCH_TOLERANCE;
}


/// Whether @a aNew (from the session) is @a aOld (on the board) for every purpose of the route.
bool sameRoute( const PCB_TRACK* aNew, const PCB_TRACK* aOld )
{
    if( aNew->Type() != aOld->Type() || aNew->GetNetCode() != aOld->GetNetCode() )
        return false;

    if( aNew->Type() == PCB_VIA_T )
    {
        auto*        a = static_cast<const PCB_VIA*>( aNew );
        auto*        b = static_cast<const PCB_VIA*>( aOld );
        PCB_LAYER_ID aTop, aBot, bTop, bBot;
        a->LayerPair( &aTop, &aBot );
        b->LayerPair( &bTop, &bBot );

        return a->GetViaType() == b->GetViaType() && aTop == bTop && aBot == bBot
               && near( a->GetPosition(), b->GetPosition() ) && nearSize( a->GetWidth(), b->GetWidth() )
               && nearSize( a->GetDrillValue(), b->GetDrillValue() );
    }

    if( aNew->GetLayer() != aOld->GetLayer() || !nearSize( aNew->GetWidth(), aOld->GetWidth() ) )
        return false;

    bool ends = ( near( aNew->GetStart(), aOld->GetStart() ) && near( aNew->GetEnd(), aOld->GetEnd() ) )
                || ( near( aNew->GetStart(), aOld->GetEnd() ) && near( aNew->GetEnd(), aOld->GetStart() ) );

    if( ends && aNew->Type() == PCB_ARC_T )
        ends = near( static_cast<const PCB_ARC*>( aNew )->GetMid(), static_cast<const PCB_ARC*>( aOld )->GetMid() );

    return ends;
}

} // namespace


std::string SHAREDCOPPER::AutorouteExportDsn( int aBoard, const std::string& aOptionsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    json opts = json::parse( aOptionsJson.empty() ? "{}" : aOptionsJson, nullptr, false );

    if( !opts.is_object() )
        return errorJson( "options are not a JSON object" ).dump();

    auto           start = CLOCK::now();
    const bool     keepExisting = opts.value( "keepExisting", false );
    const bool     boardMinimums = opts.value( "boardMinimums", false );
    const bool     someNets = opts.contains( "nets" ) && opts["nets"].is_array();
    std::set<wxString> selected;

    if( someNets )
    {
        for( const json& n : opts["nets"] )
        {
            if( !n.is_string() )
                return errorJson( "nets: expected net names" ).dump();

            selected.insert( wxString::FromUTF8( n.get<std::string>() ) );
        }
    }

    wxString name = opts.contains( "name" ) && opts["name"].is_string()
                            ? wxString::FromUTF8( opts["name"].get<std::string>() )
                            : wxFileName( board->GetFileName() ).GetName() + wxS( ".dsn" );

    SHAREDCOPPER::REPORT_COLLECTOR report;
    DSN::SPECCTRA_DB           db;
    json                       ignoreClasses = json::array();
    json                       routable = json::array();
    int                        netsToRoute = 0;
    std::string                dsn;
    std::set<int>              leftOut;

    db.SetPCB( DSN::SPECCTRA_DB::MakePCB() );
    db.SetReporter( &report );

    /// Free pads of chips whose pins are planned, without a net until the design is written
    struct FREED
    {
        std::vector<std::pair<PAD*, NETINFO_ITEM*>> pads;

        void PutBack()
        {
            for( auto& [pad, net] : pads )
                pad->SetNet( net );

            pads.clear();
        }

        ~FREED() { PutBack(); }
    } freed;

    // As DSN::ExportBoardToSpecctraFile() (kicad-cli pcb export specctra), with the options applied
    // between the net class sync and the conversion
    LOCALE_IO toggle;

    if( !db.BuiltBoardOutlines( board ) )
        DSN::ReportWarning( &report, _( "Board outline is malformed. Run DRC for a full analysis." ) );

    db.FlipFOOTPRINTs( board );

    try
    {
        LOCKS locks( board );

        board->SynchronizeNetsAndNetClasses( false );

        // The board's minimum clearance and track width as floors of every class the design names:
        // set on the classes themselves (the default class's values are read from the settings) and
        // put back after the conversion
        std::vector<std::tuple<NETCLASS*, std::optional<int>, std::optional<int>>> floored;

        if( boardMinimums )
        {
            const BOARD_DESIGN_SETTINGS& bds = board->GetDesignSettings();
            std::set<NETCLASS*>          classes;

            if( bds.m_NetSettings )
                classes.insert( bds.m_NetSettings->GetDefaultNetclass().get() );

            for( NETINFO_ITEM* net : board->GetNetInfo() )
            {
                if( net->GetNetClass() )
                    classes.insert( net->GetNetClass() );
            }

            for( NETCLASS* nc : classes )
            {
                bool low = !nc->HasClearance() || nc->GetClearance() < bds.m_MinClearance
                           || !nc->HasTrackWidth() || nc->GetTrackWidth() < bds.m_TrackMinWidth;

                if( !low )
                    continue;

                floored.emplace_back( nc, nc->GetClearanceOpt(), nc->GetTrackWidthOpt() );
                nc->SetClearance( std::max( nc->GetClearanceOpt().value_or( 0 ), bds.m_MinClearance ) );
                nc->SetTrackWidth( std::max( nc->GetTrackWidthOpt().value_or( 0 ), bds.m_TrackMinWidth ) );
            }
        }

        // Before the classes are synchronized again (which may replace the objects)
        auto unfloor = [&]()
        {
            for( auto& [nc, clearance, width] : floored )
            {
                nc->SetClearance( clearance );
                nc->SetTrackWidth( width );
            }

            floored.clear();
        };

        // Nets left out: each original class gets an ignored copy (same sizes and clearance, so the
        // router keeps its distance from them as before), their tracks stay where they are
        std::map<wxString, std::shared_ptr<NETCLASS>> ignored;

        for( NETINFO_ITEM* net : board->GetNetInfo() )
        {
            if( net->GetNetCode() <= 0 )
                continue;

            if( !someNets || selected.count( net->GetNetname() ) )
            {
                ++netsToRoute;
                continue;
            }

            const NETCLASS* nc = net->GetNetClass();
            wxString        key = nc ? nc->GetName() : wxString( NETCLASS::Default );
            auto            it = ignored.find( key );

            if( it == ignored.end() )
            {
                wxString ignoredName = wxString::Format( wxS( "SharedCopper_ignore_%d" ), (int) ignored.size() + 1 );
                it = ignored.emplace( key, ignoredCopyOf( nc, ignoredName ) ).first;
                ignoreClasses.push_back( utf8( ignoredName ) );
            }

            net->SetNetClass( it->second );
            leftOut.insert( net->GetNetCode() );
        }

        for( PCB_TRACK* t : board->Tracks() )
        {
            if( keepExisting || leftOut.count( t->GetNetCode() ) )
                t->SetLocked( true );

            if( !t->IsLocked() )
                routable.push_back( utf8( t->m_Uuid.AsString() ) );
        }

        if( opts.contains( "swaps" ) )
        {
            for( PAD* pad : SHAREDCOPPER::FreePads( board, opts["swaps"] ) )
            {
                freed.pads.emplace_back( pad, pad->GetNet() );
                pad->SetNetCode( NETINFO_LIST::UNCONNECTED );
            }
        }

        try
        {
            db.FromBOARD( board );
            dsn = db.FormatPCB( name );
            freed.PutBack();
        }
        catch( ... )
        {
            freed.PutBack();
            unfloor();
            board->SynchronizeNetsAndNetClasses( false );
            throw;
        }

        // The board's own net classes back (locks: ~LOCKS)
        unfloor();
        board->SynchronizeNetsAndNetClasses( false );
        db.RevertFOOTPRINTs( board );
    }
    catch( const IO_ERROR& ioe )
    {
        db.RevertFOOTPRINTs( board );
        return errorJson( utf8( ioe.What() ) ).dump();
    }
    catch( const std::exception& e )
    {
        db.RevertFOOTPRINTs( board );
        return errorJson( e.what() ).dump();
    }

    json r = { { "ok", true },
               { "dsn", dsn },
               { "ignoreClasses", ignoreClasses },
               { "routable", routable },
               { "nets", netsToRoute },
               { "minTrackWidth", pcbIUScale.IUTomm( board->GetDesignSettings().m_TrackMinWidth ) },
               { "report", report.Json() },
               { "ms", msSince( start ) } };

    if( opts.value( "rules", false ) )
        r["rules"] = SHAREDCOPPER::AutorouteRules( board, dsn, leftOut, opts.value( "skipBrokenRules", false ) );

    if( opts.contains( "swaps" ) )
    {
        try
        {
            r["swaps"] = SHAREDCOPPER::AutorouteSwaps( board, opts["swaps"], leftOut );
        }
        catch( const std::exception& e )
        {
            return errorJson( std::string( "pin swaps: " ) + e.what() ).dump();
        }
    }

    return r.dump();
}


std::string SHAREDCOPPER::AutorouteImportSes( int aBoard, const std::string& aSes, const std::string& aOptionsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    json opts = json::parse( aOptionsJson.empty() ? "{}" : aOptionsJson, nullptr, false );

    if( !opts.is_object() )
        return errorJson( "options are not a JSON object" ).dump();

    auto                       start = CLOCK::now();
    bool                       limited = opts.contains( "routable" ) && opts["routable"].is_array();
    std::set<KIID>             routable;
    SHAREDCOPPER::REPORT_COLLECTOR report;
    const bool                 places = opts.value( "placement", false );
    SESSION_RECORDER           rec( places );
    int                        skipped = 0;

    if( limited )
    {
        for( const json& k : opts["routable"] )
        {
            if( k.is_string() )
                routable.insert( KIID( wxString::FromUTF8( k.get<std::string>() ) ) );
        }
    }

    {
        // The import deletes the board's markers itself (outside the commit): keep them out of
        // its reach and put them back after
        std::vector<PCB_MARKER*> markers( board->Markers().begin(), board->Markers().end() );

        for( PCB_MARKER* m : markers )
            board->Remove( m );

        try
        {
            DSN::SPECCTRA_DB   db;
            LOCALE_IO          toggle;
            STRING_LINE_READER reader( SHAREDCOPPER::SessionWithoutSwaps( aSes ), wxS( "session" ) );

            db.SetReporter( &report );
            db.SetImportPlacement( places );
            db.LoadSESSION( reader );
            db.FromSESSION( board, rec );
            skipped = db.GetSkippedCount();

            // The import leaves a drill out where it is the Default class's. Without one, a via has that of its own
            // net's class, which can be another
            const int usual = board->GetDesignSettings().m_NetSettings->GetDefaultNetclass()->GetViaDrill();

            for( const std::unique_ptr<BOARD_ITEM>& item : rec.m_added )
            {
                if( item->Type() != PCB_VIA_T )
                    continue;

                if( auto* via = static_cast<PCB_VIA*>( item.get() ); via->GetDrill() == UNDEFINED_DRILL_DIAMETER )
                    via->SetDrill( usual );
            }
        }
        catch( const IO_ERROR& ioe )
        {
            for( PCB_MARKER* m : markers )
                board->Add( m, ADD_MODE::APPEND );

            for( const auto& [fp, was] : rec.m_moved )
                was.Put( *fp );

            return errorJson( utf8( ioe.What() ) ).dump();
        }

        for( PCB_MARKER* m : markers )
            board->Add( m, ADD_MODE::APPEND );
    }

    // The footprints go back until the commit. (One that is where it was but for the session's rounding stays)
    std::vector<std::pair<FOOTPRINT*, PLACE_OF>> moves;

    for( const auto& [fp, was] : rec.m_moved )
    {
        const PLACE_OF now( *fp );
        was.Put( *fp );

        if( now.back != was.back || !near( now.pos, was.pos )
            || std::abs( ( now.angle - was.angle ).Normalize180().AsDegrees() ) > 0.01 )
        {
            moves.emplace_back( fp, now );
        }
    }

    std::sort( moves.begin(), moves.end(),
               []( const auto& a, const auto& b ) { return a.first->m_Uuid < b.first->m_Uuid; } );

    if( rec.m_unexpected )
        return errorJson( "the session import staged changes other than tracks and vias" ).dump();

    // The nets it moved between pads
    std::vector<std::pair<PAD*, int>> padNets;
    json                              swapped;

    try
    {
        swapped = SHAREDCOPPER::AutorouteSwapped( board, aSes, opts.value( "swaps", json::array() ), padNets );
    }
    catch( const std::exception& e )
    {
        return errorJson( e.what() ).dump();
    }

    // Match what came back against what is there, per net
    std::unordered_map<int, std::vector<PCB_TRACK*>> existing;
    std::set<BOARD_ITEM*>                            matched;

    for( PCB_TRACK* t : board->Tracks() )
        existing[t->GetNetCode()].push_back( t );

    std::vector<std::unique_ptr<BOARD_ITEM>> toAdd;
    int                                      kept = 0;

    for( std::unique_ptr<BOARD_ITEM>& item : rec.m_added )
    {
        if( !isRoute( item.get() ) )
            return errorJson( "the session import added something other than tracks and vias" ).dump();

        auto* t = static_cast<PCB_TRACK*>( item.get() );
        bool  same = false;

        for( PCB_TRACK* old : existing[t->GetNetCode()] )
        {
            if( !matched.count( old ) && sameRoute( t, old ) )
            {
                matched.insert( old );
                same = true;
                break;
            }
        }

        if( same )
            ++kept;
        else
            toAdd.push_back( std::move( item ) );
    }

    std::vector<BOARD_ITEM*> toRemove;

    for( BOARD_ITEM* old : rec.m_removed )
    {
        if( !isRoute( old ) )
            return errorJson( "the session import removed something other than tracks and vias" ).dump();

        if( matched.count( old ) || ( limited && !routable.count( old->m_Uuid ) ) )
            continue;

        toRemove.push_back( old );
    }

    int  added = (int) toAdd.size();
    int  removed = (int) toRemove.size();
    json r = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                for( BOARD_ITEM* old : toRemove )
                    aCommit.Remove( old );

                for( std::unique_ptr<BOARD_ITEM>& item : toAdd )
                    aCommit.Add( item.release() );

                std::set<BOARD_ITEM*> staged;

                for( const auto& [fp, place] : moves )
                {
                    if( staged.insert( fp ).second )
                        aCommit.Modify( fp );

                    place.Put( *fp );
                }

                for( const auto& [pad, net] : padNets )
                {
                    if( BOARD_ITEM* edited = EditedItem( pad ); staged.insert( edited ).second )
                        aCommit.Modify( edited );
                }

                for( const auto& [pad, net] : padNets )
                    pad->SetNetCode( net );
            },
            places ? _( "Import Specctra Session" ) : _( "Autoroute" ) );

    board->BuildConnectivity();

    r["added"] = added;
    r["removed"] = removed;
    r["kept"] = kept;
    r["moved"] = (int) moves.size();
    r["skipped"] = skipped;
    r["swapped"] = swapped;
    r["unconnected"] = board->GetConnectivity()->GetUnconnectedCount( false );
    r["report"] = report.Json();
    r["ms"] = msSince( start );
    return r.dump();
}
