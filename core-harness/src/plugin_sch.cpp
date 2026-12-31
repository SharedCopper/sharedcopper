/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a plugin's commands on a schematic (plugin_request.h), run by KiCad's API_HANDLER_SCH; plugin_board.cpp's
 * counterpart.
 */

#include "plugin_request.h"

#include "sch_collab.h"
#include "sch_netlist.h"
#include "schematic.h"

#include <algorithm>
#include <optional>

#include <api/api_handler_sch.h>
#include <api/api_utils.h>
#include <api/common/commands/editor_commands.pb.h>
#include <api/common/commands/project_commands.pb.h>
#include <api/schematic/schematic_commands.pb.h>
#include <project.h>
#include <sch_commit.h>
#include <sch_item.h>
#include <sch_screen.h>
#include <../eeschema/schematic.h>

using nlohmann::json;
using namespace SHAREDCOPPER;
using namespace kiapi::common;
using namespace kiapi::common::commands;
using namespace kiapi::schematic::commands;

namespace
{
/// The open schematic, on the sheet that is on screen. What would save it, or load another in its place, isn't among a
/// plugin's commands.
class CONTEXT : public SCH_CONTEXT
{
public:
    CONTEXT( int aSch, const std::string& aSheet ) : m_sch( aSch )
    {
        if( !aSheet.empty() )
            m_sheet = GetSchematic()->Hierarchy().GetSheetPathByKIIDPath( KIID_PATH( wxString::FromUTF8( aSheet ) ) );
    }

    SCHEMATIC*    GetSchematic() const override { return SHAREDCOPPER::GetSchematic( m_sch ); }
    PROJECT&      Prj() const override { return *SchProject( m_sch ); }
    TOOL_MANAGER* GetToolManager() const override { return SchToolManager( m_sch ); }
    KIWAY*        GetKiway() const override { return nullptr; }
    wxString      GetCurrentFileName() const override { return GetSchematic()->GetFileName(); }
    bool          CanAcceptApiCommands() const override { return true; }

    std::optional<SCH_SHEET_PATH> GetCurrentSheet() const override { return m_sheet; }

    bool SaveSchematic() override { return false; }
    bool SaveSchematicAs( const wxString& ) override { return false; }
    bool SaveSchematicCopy( const wxString&, bool ) override { return false; }
    bool RevertToSaved() override { return false; }

private:
    int                           m_sch;
    std::optional<SCH_SHEET_PATH> m_sheet;
};


class HANDLER : public API_HANDLER_SCH
{
public:
    explicit HANDLER( std::shared_ptr<SCH_CONTEXT> aContext ) : API_HANDLER_SCH( std::move( aContext ) ) {}

    /// Handle it with @a aCommit in the place of a commit that the client has open: nothing is pushed.
    API_RESULT HandleWith( ApiRequest& aRequest, SCH_COMMIT& aCommit )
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


class SCH_DOCUMENT : public PLUGIN_DOCUMENT
{
public:
    SCH_DOCUMENT( int aSch, const std::string& aSheet ) :
            m_handle( aSch ),
            m_sch( GetSchematic( aSch ) ),
            m_context( std::make_shared<CONTEXT>( aSch, aSheet ) ),
            m_handler( m_context )
    {
    }

    const std::map<std::string, PLUGIN_COMMAND>& Commands() const override
    {
        static const std::map<std::string, PLUGIN_COMMAND> s_all = []
        {
            std::map<std::string, PLUGIN_COMMAND> all;

            AddPluginCommands<GetOpenDocuments, GetItems, GetTitleBlockInfo, GetPageSettings, ExpandTextVariables,
                              SaveDocumentToString, GetSchematicHierarchy, GetSchematicNetlist, GetVariants,
                              GetCurrentVariant>( all, PLUGIN_COMMAND::READ );
            AddPluginCommands<GetItemsById>( all, PLUGIN_COMMAND::READ_ITEMS );
            AddPluginCommands<CreateItems, UpdateItems, DeleteItems>( all, PLUGIN_COMMAND::WRITE );
            AddPluginCommands<GetSelection, ClearSelection, AddToSelection, RemoveFromSelection>(
                    all, PLUGIN_COMMAND::SELECTION );
            return all;
        }();

        return s_all;
    }

    tl::expected<bool, ApiResponseStatus> Validate( const DocumentSpecifier& aDocument ) override
    {
        return m_handler.Validate( aDocument );
    }

    const PROJECT& Project() const override { return m_sch->Project(); }

    bool IsDefault() const override { return false; }

    API_RESULT Read( ApiRequest& aRequest ) override
    {
        API_RESULT            result = m_handler.Handle( aRequest );
        SavedDocumentResponse saved;

        if( !result || !result->message().UnpackTo( &saved ) )
            return result;

        const json older = json::parse( SchExportOlder( m_handle, TEXT_FORMAT, false, true, "" ) );

        if( !older.value( "ok", false ) )
            return Text( std::move( *result ), tl::unexpected( older.value( "error", "the sheet could not be read" ) ) );

        // The sheet that was asked for, by the end of its file's path
        SCH_SHEET* sheet = m_sch->GetTopLevelSheet( 0 );

        if( saved.document().has_sheet_path() )
        {
            if( auto path = m_sch->Hierarchy().GetSheetPathByKIIDPath( UnpackSheetPath( saved.document().sheet_path() ) ) )
                sheet = path->Last();
        }

        std::string file = std::string( sheet->GetScreen()->GetFileName().utf8_str() );
        std::replace( file.begin(), file.end(), '\\', '/' );
        std::string best;

        for( const auto& [name, _] : older["files"].items() )
        {
            if( ( file == name || file.ends_with( "/" + name ) ) && name.size() > best.size() )
                best = name;
        }

        if( best.empty() )
            return Text( std::move( *result ), tl::unexpected( std::string( "the sheet's file wasn't written" ) ) );

        return Text( std::move( *result ), older["files"][best].get<std::string>() );
    }

    API_RESULT Write( ApiRequest& aRequest, json& aOps ) override
    {
        // Items go to the schematic's current sheet when the request names none
        struct ON_SHEET
        {
            SCHEMATIC*     sch;
            SCH_SHEET_PATH before;
            ~ON_SHEET() { sch->SetCurrentSheet( before ); }
        } onSheet{ m_sch, m_sch->CurrentSheet() };

        if( std::optional<SCH_SHEET_PATH> sheet = m_context->GetCurrentSheet() )
            m_sch->SetCurrentSheet( *sheet );
        else if( !m_sch->CurrentSheet().LastScreen() )
            m_sch->SetCurrentSheet( m_sch->Hierarchy().at( 0 ) );

        std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( m_handle );
        API_RESULT                  result = m_handler.HandleWith( aRequest, *commit );

        if( commit->Empty() )
            return result;

        if( result )
            aOps = SchPushCaptured( m_handle, *commit, wxS( "Plugin" ) );
        else
            commit->Revert();

        return result;
    }

    json Apply( const json& aOps ) override { return json::parse( SchCollabApply( m_handle, aOps.dump(), true ) ); }

    bool Has( const std::string& aKiid ) override { return item( aKiid ) != nullptr; }

    void Inside( const std::string& aKiid, std::set<std::string>& aKiids ) override
    {
        if( SCH_ITEM* top = item( aKiid ) )
        {
            top->RunOnChildren( [&]( SCH_ITEM* aChild )
                                {
                                    aKiids.insert( aChild->m_Uuid.AsStdString() );
                                },
                                RECURSE_MODE::RECURSE );
        }
    }

    KICAD_T TypeOf( const std::string& aKiid ) override
    {
        const SCH_ITEM* one = item( aKiid );
        return one ? one->Type() : TYPE_NOT_INIT;
    }

    std::set<KICAD_T> Types( const google::protobuf::RepeatedField<int>& aTypes ) override
    {
        return m_handler.Types( aTypes );
    }

private:
    SCH_ITEM* item( const std::string& aKiid ) const
    {
        const wxString id = wxString::FromUTF8( aKiid );
        return KIID::SniffTest( id ) ? m_sch->ResolveItem( KIID( id ), nullptr, true ) : nullptr;
    }

    int                      m_handle;
    SCHEMATIC*               m_sch;
    std::shared_ptr<CONTEXT> m_context;
    HANDLER                  m_handler;
};
} // namespace


PLUGIN_REPLY SHAREDCOPPER::SchPluginRequest( int aSch, const std::string& aRequest, const std::string& aAskJson )
{
    if( !GetSchematic( aSch ) || !SchToolManager( aSch ) || !SchProject( aSch ) )
        return { "", { { "error", "bad schematic handle" } } };

    const json   ask = json::parse( aAskJson );
    SCH_DOCUMENT document( aSch, ask.value( "sheet", "" ) );
    return PluginRequest( document, "sch " + std::to_string( aSch ), aRequest, ask );
}
