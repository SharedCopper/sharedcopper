/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a plugin's commands on a board (plugin_request.h), run by KiCad's API_HANDLER_PCB. It gets the board from
 * a PCB_CONTEXT, as in kicad-cli, and works on a commit that captures ops.
 */

#include "plugin_request.h"

#include "capture.h"
#include "collab.h"
#include "harness.h"
#include "pcb_drc.h"
#include "zones.h"

#include <fstream>
#include <optional>
#include <sstream>

#include <api/api_enums.h>
#include <api/api_handler_pcb.h>
#include <api/board/board_commands.pb.h>
#include <api/common/commands/editor_commands.pb.h>
#include <api/common/commands/project_commands.pb.h>
#include <board.h>
#include <board_commit.h>
#include <downgrade/board_downgrade.h>
#include <footprint.h>
#include <netlist_reader/board_netlist_updater.h>
#include <pcb_painter.h>
#include <pgm_base.h>
#include <project.h>
#include <settings/settings_manager.h>
#include <tool/tool_manager.h>
#include <view/view.h>

using nlohmann::json;
using namespace SHAREDCOPPER;
using namespace kiapi::common;
using namespace kiapi::common::commands;
using namespace kiapi::board::commands;
using kiapi::board::types::BoardLayer;

namespace
{
/// The open board. What would save it, or load another in its place, isn't among a plugin's commands.
class CONTEXT : public PCB_CONTEXT
{
public:
    explicit CONTEXT( int aBoard ) : m_board( aBoard ) {}

    BOARD* GetBoard() const override { return SHAREDCOPPER::GetBoard( m_board ); }

    PROJECT& Prj() const override
    {
        PROJECT* project = GetBoard()->GetProject();
        return project ? *project : Pgm().GetSettingsManager().Prj();
    }

    TOOL_MANAGER* GetToolManager() const override { return SHAREDCOPPER::GetToolManager( m_board ); }
    KIWAY*        GetKiway() const override { return nullptr; }
    bool          CanAcceptApiCommands() const override { return true; }
    wxString      GetCurrentFileName() const override { return GetBoard()->GetFileName(); }

    bool SaveBoard() override { return false; }
    bool SaveBoardAs( const wxString& ) override { return false; }
    bool SavePcbCopy( const wxString&, bool, bool ) override { return false; }
    bool ReadNetlistFromFile( const wxString&, NETLIST&, REPORTER& ) override { return false; }
    bool IsContentModified() const override { return false; }
    void SetContentModified( bool ) override {}
    void OnNetlistChanged( BOARD_NETLIST_UPDATER& ) override {}
    bool RevertToSaved() override { return false; }

    std::unique_ptr<BOARD_NETLIST_UPDATER> MakeNetlistUpdater() override { return nullptr; }

private:
    int m_board;
};


class HANDLER : public API_HANDLER_PCB
{
public:
    explicit HANDLER( int aBoard ) : API_HANDLER_PCB( std::make_shared<CONTEXT>( aBoard ) ) {}

    /// Handle it with @a aCommit in the place of a commit that the client has open: nothing is pushed.
    API_RESULT HandleWith( ApiRequest& aRequest, BOARD_COMMIT& aCommit )
    {
        const std::string client = aRequest.header().client_name();
        m_commits[client] = { KIID(), std::unique_ptr<COMMIT>( &aCommit ) };
        m_activeClients.insert( client );

        // (It is the caller's)
        struct RELEASE
        {
            std::unique_ptr<COMMIT>& commit;
            ~RELEASE() { std::ignore = commit.release(); }
        } release{ m_commits[client].second };

        return Handle( aRequest );
    }

    tl::expected<bool, ApiResponseStatus> Validate( const DocumentSpecifier& aDocument )
    {
        return validateDocumentInternal( aDocument );
    }

    std::set<KICAD_T> Types( const google::protobuf::RepeatedField<int>& aTypes )
    {
        std::set<KICAD_T> types;

        for( KICAD_T type : parseRequestedItemTypes( aTypes ) )
            types.insert( type );

        return types;
    }
};


class BOARD_DOCUMENT : public PLUGIN_DOCUMENT
{
public:
    explicit BOARD_DOCUMENT( int aBoard ) : m_handle( aBoard ), m_board( GetBoard( aBoard ) ), m_handler( aBoard ) {}

    const std::map<std::string, PLUGIN_COMMAND>& Commands() const override
    {
        static const std::map<std::string, PLUGIN_COMMAND> s_all = []
        {
            std::map<std::string, PLUGIN_COMMAND> all;

            AddPluginCommands<GetOpenDocuments, GetItems, GetTitleBlockInfo, GetPageSettings, ExpandTextVariables,
                              SaveDocumentToString, GetBoardBoundingBox, GetBoardStackup, GetBoardEnabledLayers,
                              GetGraphicsDefaults, GetBoardDesignRules, GetCustomDesignRules, GetBoardOrigin,
                              GetBoardLayerName, GetBoardLayerByName, GetNets, GetConnectedItems, GetItemsByNet,
                              GetItemsByNetClass, GetNetClassForNets, GetVariants, GetCurrentVariant>(
                    all, PLUGIN_COMMAND::READ );
            AddPluginCommands<GetItemsById, HitTest, GetBoundingBox, GetPadShapeAsPolygon,
                              CheckPadstackPresenceOnLayers>( all, PLUGIN_COMMAND::READ_ITEMS );
            AddPluginCommands<CreateItems, UpdateItems, DeleteItems, FlipItems, RefillZones>( all, PLUGIN_COMMAND::WRITE );
            AddPluginCommands<InjectDrcError>( all, PLUGIN_COMMAND::FINDING );
            AddPluginCommands<GetSelection, ClearSelection, AddToSelection, RemoveFromSelection>(
                    all, PLUGIN_COMMAND::SELECTION );
            AddPluginCommands<InteractiveMoveItems>( all, PLUGIN_COMMAND::MOVE );
            AddPluginCommands<GetVisibleLayers, SetVisibleLayers, GetActiveLayer, SetActiveLayer>(
                    all, PLUGIN_COMMAND::LAYERS );
            return all;
        }();

        return s_all;
    }

    tl::expected<bool, ApiResponseStatus> Validate( const DocumentSpecifier& aDocument ) override
    {
        return m_handler.Validate( aDocument );
    }

    const PROJECT& Project() const override
    {
        const PROJECT* project = m_board->GetProject();
        return project ? *project : Pgm().GetSettingsManager().Prj();
    }

    bool IsDefault() const override { return true; }

    API_RESULT Read( ApiRequest& aRequest ) override
    {
        API_RESULT            result = m_handler.Handle( aRequest );
        SavedDocumentResponse saved;

        if( !result || !result->message().UnpackTo( &saved ) )
            return result;

        const DOWNGRADE_TARGET* target = FindDowngradeTarget( wxString::FromUTF8( TEXT_FORMAT ) );
        COMPATIBILITY_REPORT    report = ClassifyBoardForDowngrade( m_board, *target );
        const std::string       cannot = "this board uses what " + std::string( target->m_name.utf8_str() ) + "'s format can't hold";

        if( report.IsBlocked() )
            return Text( std::move( *result ), tl::unexpected( cannot ) );

        const wxString dir = wxFileName::GetTempDir() + wxS( "/sharedcopper-plugin-text" );
        const wxString from = dir + wxS( "/from.kicad_pcb" ), to = dir + wxS( "/to.kicad_pcb" );
        wxFileName::Mkdir( dir, wxS_DIR_DEFAULT, wxPATH_MKDIR_FULL );
        std::ofstream( from.utf8_string(), std::ios::binary ) << saved.contents();

        tl::expected<std::string, std::string> text = tl::unexpected( cannot );
        wxString                               bad;

        try
        {
            if( ExportBoardToOlderVersion( from, to, *target, report, &bad ) )
            {
                std::ostringstream all;
                all << std::ifstream( to.utf8_string(), std::ios::binary ).rdbuf();
                text = all.str();
            }
        }
        catch( const IO_ERROR& e )
        {
            text = tl::unexpected( std::string( e.What().utf8_str() ) );
        }

        wxFileName::Rmdir( dir, wxPATH_RMDIR_RECURSIVE );
        return Text( std::move( *result ), text );
    }

    API_RESULT Write( ApiRequest& aRequest, json& aOps ) override
    {
        if( RefillZones refill; aRequest.message().UnpackTo( &refill ) )
            return fill( refill, aOps );

        std::optional<API_RESULT> result;

        json r = PushEdit( m_handle,
                           [&]( BOARD_COMMIT& aCommit )
                           {
                               result = m_handler.HandleWith( aRequest, aCommit );

                               if( !*result && !aCommit.Empty() )
                                   aCommit.Revert();
                           },
                           wxS( "Plugin" ) );
        aOps = std::move( r["ops"] );
        return std::move( *result );
    }

    /// KiCad's handler adds the marker as an edit; here it goes where the page's own plugins put what they find
    API_RESULT Finding( ApiRequest& aRequest, json aFindings ) override
    {
        InjectDrcError    ask;
        ApiResponseStatus e;
        e.set_status( ApiStatusCode::AS_BAD_REQUEST );

        if( !aRequest.message().UnpackTo( &ask ) )
        {
            e.set_error_message( "could not unpack the message" );
            return tl::unexpected( e );
        }

        if( auto valid = Validate( ask.board() ); !valid )
            return tl::unexpected( valid.error() );

        json items = json::array();

        for( const auto& id : ask.items() )
            items.push_back( id.value() );

        aFindings["findings"] = { { { "severity", ask.severity() == DRS_WARNING ? "warning" : "error" },
                                    { "title", ask.message() },
                                    { "x", ask.position().x_nm() },
                                    { "y", ask.position().y_nm() },
                                    { "items", items } } };
        const json r = json::parse( PcbDrcFindings( m_handle, aFindings.dump() ) );

        if( !r.contains( "added" ) || r["added"].empty() )
        {
            e.set_error_message( r.value( "error", "the violation could not be added" ) );
            return tl::unexpected( e );
        }

        InjectDrcErrorResponse response;
        response.mutable_marker()->set_value( r["added"][0].get<std::string>() );

        return done( response );
    }

    /// KiCad's handlers have them from its window
    API_RESULT Layers( const ApiRequest& aRequest, const std::vector<int>& aVisible, json& aWants ) override
    {
        const LSET enabled = m_board->GetEnabledLayers();

        if( GetVisibleLayers ask; aRequest.message().UnpackTo( &ask ) )
        {
            if( auto valid = Validate( ask.board() ); !valid )
                return tl::unexpected( valid.error() );

            BoardLayers response;

            for( int layer : aVisible )
            {
                if( enabled.Contains( ToLAYER_ID( layer ) ) )
                    response.add_layers( ToProtoEnum<PCB_LAYER_ID, BoardLayer>( ToLAYER_ID( layer ) ) );
            }

            return done( response );
        }

        if( GetActiveLayer ask; aRequest.message().UnpackTo( &ask ) )
        {
            if( auto valid = Validate( ask.board() ); !valid )
                return tl::unexpected( valid.error() );

            const KIGFX::VIEW* view = GetToolManager( m_handle )->GetView();
            BoardLayerResponse response;
            response.set_layer( ToProtoEnum<PCB_LAYER_ID, BoardLayer>(
                    view ? view->GetPainter()->GetSettings()->GetActiveLayer() : F_Cu ) );
            return done( response );
        }

        if( SetVisibleLayers ask; aRequest.message().UnpackTo( &ask ) )
        {
            if( auto valid = Validate( ask.board() ); !valid )
                return tl::unexpected( valid.error() );

            aWants["visible"] = json::array();

            for( int one : ask.layers() )
            {
                if( const PCB_LAYER_ID layer = layerOf( one ); enabled.Contains( layer ) )
                    aWants["visible"].push_back( (int) layer );
            }

            return done( google::protobuf::Empty() );
        }

        SetActiveLayer ask;
        aRequest.message().UnpackTo( &ask );

        if( auto valid = Validate( ask.board() ); !valid )
            return tl::unexpected( valid.error() );

        const PCB_LAYER_ID layer = layerOf( ask.layer() );

        if( !enabled.Contains( layer ) )
        {
            ApiResponseStatus e;
            e.set_status( ApiStatusCode::AS_BAD_REQUEST );
            e.set_error_message( "the board has no such layer" );
            return tl::unexpected( e );
        }

        aWants["active"] = (int) layer;
        return done( google::protobuf::Empty() );
    }

    json Apply( const json& aOps ) override { return json::parse( CollabApply( m_handle, aOps.dump(), true ) ); }
    json Redo( const json& aOps ) override { return json::parse( CollabRedo( m_handle, aOps.dump() ) ); }

    bool Has( const std::string& aKiid ) override { return item( aKiid ) != nullptr; }

    void Inside( const std::string& aKiid, std::set<std::string>& aKiids ) override
    {
        if( BOARD_ITEM* top = item( aKiid ) )
        {
            top->RunOnChildren( [&]( BOARD_ITEM* aChild )
                                {
                                    aKiids.insert( aChild->m_Uuid.AsStdString() );
                                },
                                RECURSE_MODE::RECURSE );
        }
    }

    KICAD_T TypeOf( const std::string& aKiid ) override
    {
        const BOARD_ITEM* one = item( aKiid );
        return one ? one->Type() : TYPE_NOT_INIT;
    }

    std::set<KICAD_T> Types( const google::protobuf::RepeatedField<int>& aTypes ) override
    {
        return m_handler.Types( aTypes );
    }

private:
    static API_RESULT done( const google::protobuf::Message& aMessage )
    {
        ApiResponse r;
        r.mutable_status()->set_status( ApiStatusCode::AS_OK );
        r.mutable_message()->PackFrom( aMessage );
        return r;
    }

    static PCB_LAYER_ID layerOf( int aLayer )
    {
        return FromProtoEnum<PCB_LAYER_ID>( static_cast<BoardLayer>( aLayer ) );
    }

    BOARD_ITEM* item( const std::string& aKiid ) const
    {
        return KIID::SniffTest( wxString::FromUTF8( aKiid ) ) ? m_board->ResolveItem( KIID( aKiid ), true ) : nullptr;
    }

    /// The fills that this program makes everywhere, not the tool of KiCad's window
    API_RESULT fill( const RefillZones& aRefill, json& aOps )
    {
        if( auto valid = Validate( aRefill.board() ); !valid )
            return tl::unexpected( valid.error() );

        json zones = json::array();

        for( const auto& id : aRefill.zones() )
            zones.push_back( id.value() );

        json r = json::parse( ZoneFill( m_handle, zones.dump(), false ) );

        if( !r.value( "ok", false ) )
        {
            ApiResponseStatus e;
            e.set_status( ApiStatusCode::AS_BAD_REQUEST );
            e.set_error_message( r.value( "error", "the zones could not be filled" ) );
            return tl::unexpected( e );
        }

        aOps = std::move( r["ops"] );
        ApiResponse done;
        done.mutable_status()->set_status( ApiStatusCode::AS_OK );
        done.mutable_message()->PackFrom( google::protobuf::Empty() );
        return done;
    }

    int     m_handle;
    BOARD*  m_board;
    HANDLER m_handler;
};
} // namespace


PLUGIN_REPLY SHAREDCOPPER::BoardPluginRequest( int aBoard, const std::string& aRequest, const std::string& aAskJson )
{
    if( !GetBoard( aBoard ) || !GetToolManager( aBoard ) )
        return { "", { { "error", "bad board handle" } } };

    BOARD_DOCUMENT document( aBoard );
    return PluginRequest( document, "board " + std::to_string( aBoard ), aRequest, json::parse( aAskJson ) );
}


std::string SHAREDCOPPER::BoardPluginTake( int aBoard, const std::string& aClient )
{
    if( !GetBoard( aBoard ) || !GetToolManager( aBoard ) )
        return R"({"error":"bad board handle"})";

    BOARD_DOCUMENT document( aBoard );
    return PluginTake( document, "board " + std::to_string( aBoard ), aClient ).dump();
}
