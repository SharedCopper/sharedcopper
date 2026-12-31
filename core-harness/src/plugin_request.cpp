/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a plugin's commands (plugin_request.h).
 */

#include "plugin_request.h"

#include <algorithm>
#include <functional>
#include <memory>
#include <optional>
#include <type_traits>
#include <utility>

#include <api/api_handler_common.h>
#include <api/api_utils.h>
#include <api/board/board_commands.pb.h>
#include <api/common/commands/base_commands.pb.h>
#include <api/common/commands/editor_commands.pb.h>
#include <api/common/commands/project_commands.pb.h>
#include <ki_exception.h>
#include <kiid.h>
#include <project.h>

using nlohmann::json;
using namespace kiapi::common;
using namespace kiapi::common::commands;
using kiapi::common::types::ItemHeader;
using SHAREDCOPPER::PLUGIN_COMMAND;
using SHAREDCOPPER::PLUGIN_DOCUMENT;
using SHAREDCOPPER::PLUGIN_REPLY;

namespace
{
constexpr size_t KIID_LENGTH = 36;


template <typename T>
std::string nameOf()
{
    return std::string( T().GetTypeName() );
}


API_RESULT refuse( ApiStatusCode aCode, const std::string& aWhy )
{
    ApiResponseStatus e;
    e.set_status( aCode );
    e.set_error_message( aWhy );
    return tl::unexpected( e );
}


API_RESULT answer( const google::protobuf::Message& aMessage )
{
    ApiResponse r;
    r.mutable_status()->set_status( ApiStatusCode::AS_OK );
    r.mutable_message()->PackFrom( aMessage );
    return r;
}


/// The ops of several edits as one group: per item, the first state before and the last one after.
class KEPT_OPS
{
public:
    void Add( const json& aOps )
    {
        for( const json& op : aOps )
            add( op );
    }

    json Ops() const
    {
        json ops = json::array();

        for( const json& op : m_ops )
        {
            if( op.is_object() )
                ops.push_back( op );
        }

        return ops;
    }

    bool Names( const std::string& aKiid ) const { return m_at.contains( aKiid ); }

private:
    void add( const json& aOp )
    {
        const std::string kiid = aOp.value( "kiid", "" );
        const auto [it, first] = m_at.try_emplace( kiid, m_ops.size() );

        if( first )
        {
            m_ops.push_back( aOp );
            return;
        }

        json&             was = m_ops[it->second];
        const std::string from = was.is_object() ? was.value( "kind", "" ) : "";
        const std::string to = aOp.value( "kind", "" );

        if( from.empty() )
        {
            was = aOp;
        }
        else if( to == "remove" )
        {
            // (What it added is as if it had never been)
            const json before = was.contains( "before" ) ? was["before"] : json();
            was = from == "add" ? json() : aOp;

            if( was.is_object() )
                was["before"] = before;
        }
        else if( from == "remove" )
        {
            const json before = was.contains( "before" ) ? was["before"] : json();
            was = aOp;
            was["kind"] = "modify";
            was["before"] = before;
            was.erase( "props" );
            was.erase( "complete" );
        }
        else
        {
            was["after"] = aOp["after"];

            if( from != "modify" )
                return;

            // The properties of both, as long as they say all that changed
            if( was.value( "complete", false ) && aOp.value( "complete", false ) && was.contains( "props" )
                && aOp.contains( "props" ) )
            {
                for( const json& prop : aOp["props"] )
                {
                    if( std::ranges::find( was["props"], prop ) == was["props"].end() )
                        was["props"].push_back( prop );
                }
            }
            else
            {
                was.erase( "props" );
                was.erase( "complete" );
            }
        }
    }

    std::vector<json>             m_ops;   ///< (null: undone since)
    std::map<std::string, size_t> m_at;
};


/// A plugin's commit that is open: what it changes, for later.
struct OPEN_COMMIT
{
    KIID                  id;
    KEPT_OPS              kept;
    std::set<std::string> touched;   ///< the items that it made, changed, or deleted, and those in them
    int                   gone = 0;  ///< the changes that no longer apply, because somebody deleted the item

    /// For a plugin whose edits wait for review: everything it writes is kept, until PluginTake(). What it calls a commit
    /// is a part of that, which it can still drop.
    struct HELD
    {
        bool                     begun = false;
        KEPT_OPS                 before;       ///< what was kept when the plugin's own commit began
        int                      goneBefore = 0;
        std::vector<std::string> messages;     ///< what the plugin said about its commits
    };

    std::optional<HELD> held;
};


/// The clients that have put a violation into a rules checker's list: by client and document
std::set<std::pair<std::string, std::string>> g_found;


/// By client and document
std::map<std::pair<std::string, std::string>, std::unique_ptr<OPEN_COMMIT>> g_commits;


/// Does the message name one of these? (A KIID is text in every message, whatever the field.)
bool names( const std::string& aMessage, const std::set<std::string>& aKiids )
{
    if( aKiids.empty() || aMessage.size() < KIID_LENGTH )
        return false;

    for( size_t dash = aMessage.find( '-', 8 ); dash != std::string::npos; dash = aMessage.find( '-', dash + 1 ) )
    {
        const size_t at = dash - 8;

        if( at + KIID_LENGTH > aMessage.size() )
            return false;

        if( aMessage[at + 13] == '-' && aMessage[at + 18] == '-' && aMessage[at + 23] == '-'
            && aKiids.contains( aMessage.substr( at, KIID_LENGTH ) ) )
        {
            return true;
        }
    }

    return false;
}


void copyParent( const json& aFrom, json& aTo )
{
    for( const char* key : { "parent", "files" } )
    {
        if( aFrom.contains( key ) )
            aTo[key] = aFrom[key];
    }
}


/// Is what the op names there? (Not an item: a project's settings, which always are)
bool isThere( PLUGIN_DOCUMENT& aDocument, const std::string& aKiid )
{
    return !KIID::SniffTest( wxString::FromUTF8( aKiid ) ) || aDocument.Has( aKiid );
}


/// @a aOps once more on the document as it is now, as the page's madeAgain() (app/src/collab/session.ts).
json again( PLUGIN_DOCUMENT& aDocument, const json& aOps, int& aGone )
{
    json plan = json::array();

    for( const json& op : aOps )
    {
        const std::string kind = op.value( "kind", "" );
        const std::string kiid = op.value( "kiid", "" );
        const bool        there = isThere( aDocument, kiid );
        json              one{ { "kiid", kiid } };

        if( kind == "remove" )
        {
            if( !there )
                continue;

            one["kind"] = "remove";
        }
        else if( kind == "add" )
        {
            one["kind"] = there ? "modify" : "add";
            one["state"] = op["after"];
            copyParent( op, one );
        }
        else if( !there )
        {
            aGone++;
            continue;
        }
        else
        {
            const bool props = op.value( "complete", false ) && op.contains( "props" ) && !op["props"].empty();
            one["kind"] = props ? "props" : "modify";
            one["state"] = op["after"];

            if( props )
                one["props"] = op["props"];
        }

        plan.push_back( std::move( one ) );
    }

    return plan;
}


/// What takes @a aOps back, which nobody else has seen.
json inverse( PLUGIN_DOCUMENT& aDocument, const json& aOps )
{
    json back = json::array();

    for( size_t i = aOps.size(); i-- > 0; )
    {
        const json&       op = aOps[i];
        const std::string kind = op.value( "kind", "" );
        const std::string kiid = op.value( "kiid", "" );
        const bool        there = isThere( aDocument, kiid );
        json              one{ { "kiid", kiid } };

        if( kind == "add" )
        {
            if( !there )
                continue;

            one["kind"] = "remove";
        }
        else
        {
            if( there == ( kind == "remove" ) || !op.contains( "before" ) )
                continue;

            one["kind"] = kind == "remove" ? "add" : "modify";
            one["state"] = op["before"];
            copyParent( op, one );
        }

        back.push_back( std::move( one ) );
    }

    return back;
}


API_RESULT failed( const std::string& aWhat, const json& aResult )
{
    return refuse( ApiStatusCode::AS_INTERNAL_ERROR, aWhat + ": " + aResult.value( "error", "it failed" ) );
}


API_RESULT run( PLUGIN_DOCUMENT& aDocument, PLUGIN_COMMAND aCommand, ApiRequest& aRequest, json& aOps )
{
    return aCommand == PLUGIN_COMMAND::WRITE ? aDocument.Write( aRequest, aOps ) : aDocument.Read( aRequest );
}


/// Run it within the open commit: on the document with what the commit holds, if it could tell the difference. Then the
/// document is as it was before.
API_RESULT runWithin( PLUGIN_DOCUMENT& aDocument, OPEN_COMMIT& aCommit, PLUGIN_COMMAND aCommand, ApiRequest& aRequest )
{
    bool whole = aCommand == PLUGIN_COMMAND::READ || names( aRequest.message().value(), aCommit.touched );

    for( ;; )
    {
        json made = json::array();
        int  gone = 0;

        if( whole )
        {
            if( const json plan = again( aDocument, aCommit.kept.Ops(), gone ); !plan.empty() )
            {
                json r = aDocument.Apply( plan );

                if( !r.value( "ok", false ) )
                    return failed( "what the commit holds could not be made", r );

                made = std::move( r["ops"] );
            }
        }

        json       ops = json::array();
        API_RESULT result = run( aDocument, aCommand, aRequest, ops );
        KEPT_OPS   all;
        all.Add( made );
        all.Add( ops );

        std::set<std::string> inside;

        const auto findInside = [&]()
        {
            for( const json& op : ops )
            {
                const std::string kiid = op.value( "kiid", "" );
                inside.insert( kiid );
                aDocument.Inside( kiid, inside );
            }
        };

        findInside();

        if( const json changed = all.Ops(); !changed.empty() )
        {
            if( const json r = aDocument.Apply( inverse( aDocument, changed ) ); !r.value( "ok", false ) )
                return failed( "a change that waits for the end of the commit could not be taken back", r );
        }

        // (Now what is in the items that it deleted, too)
        findInside();

        const bool met = !whole && std::ranges::any_of( ops,
                                           [&]( const json& aOp )
                                           {
                                               return aCommit.kept.Names( aOp.value( "kiid", "" ) );
                                           } );

        // It changed something that the commit has changed before: once more, with that
        if( met )
        {
            whole = true;
            continue;
        }

        if( aCommand == PLUGIN_COMMAND::WRITE )
        {
            if( whole )
            {
                aCommit.kept = std::move( all );
                aCommit.gone += gone;
            }
            else
            {
                aCommit.kept.Add( ops );
            }

            aCommit.touched.merge( inside );
        }

        return result;
    }
}


/// The plugin's own commit, within what is held for review, is over.
void endHeld( OPEN_COMMIT& aCommit, bool aKeep )
{
    if( !aKeep )
    {
        aCommit.kept = std::move( aCommit.held->before );
        aCommit.gone = aCommit.held->goneBefore;
    }

    aCommit.held->before = KEPT_OPS();
    aCommit.held->begun = false;
}


/// BeginCommit and EndCommit, as API_HANDLER_EDITOR answers them.
API_RESULT beginOrEnd( PLUGIN_DOCUMENT& aDocument, const std::pair<std::string, std::string>& aKey, bool aBegin,
                       const ApiRequest& aRequest, json& aResult )
{
    BeginCommit begin;
    EndCommit   end;

    if( !( aBegin ? aRequest.message().UnpackTo( &begin ) : aRequest.message().UnpackTo( &end ) ) )
        return refuse( ApiStatusCode::AS_BAD_REQUEST, "could not unpack the message" );

    if( aBegin ? begin.has_header() : end.has_header() )
    {
        if( auto valid = aDocument.Validate( ( aBegin ? begin.header() : end.header() ).document() ); !valid )
            return tl::unexpected( valid.error() );
    }
    else if( !aDocument.IsDefault() )
    {
        return refuse( ApiStatusCode::AS_UNHANDLED, "" );
    }

    auto       it = g_commits.find( aKey );
    const bool open = it != g_commits.end() && ( !it->second->held || it->second->held->begun );

    if( aBegin )
    {
        if( open )
            return refuse( ApiStatusCode::AS_BAD_REQUEST, "a commit is already in progress" );

        if( it == g_commits.end() )
            it = g_commits.emplace( aKey, std::make_unique<OPEN_COMMIT>() ).first;

        OPEN_COMMIT& commit = *it->second;

        if( commit.held )
        {
            commit.id = KIID();
            commit.held->begun = true;
            commit.held->before = commit.kept;
            commit.held->goneBefore = commit.gone;
        }

        BeginCommitResponse response;
        response.mutable_id()->set_value( commit.id.AsStdString() );
        return answer( response );
    }

    if( !open )
        return refuse( ApiStatusCode::AS_BAD_REQUEST, "there is no commit in progress" );

    OPEN_COMMIT& commit = *it->second;

    if( end.id().value() != commit.id.AsStdString() )
    {
        return refuse( ApiStatusCode::AS_BAD_REQUEST,
                       "the id " + end.id().value() + " does not match the commit in progress" );
    }

    if( end.action() != CommitAction::CMA_COMMIT && end.action() != CommitAction::CMA_DROP )
        return refuse( ApiStatusCode::AS_BAD_REQUEST, "a commit ends with CMA_COMMIT or CMA_DROP" );

    if( commit.held )
    {
        endHeld( commit, end.action() == CommitAction::CMA_COMMIT );

        if( end.action() == CommitAction::CMA_COMMIT && !end.message().empty() )
            commit.held->messages.push_back( end.message() );

        return answer( EndCommitResponse() );
    }

    if( end.action() == CommitAction::CMA_COMMIT )
    {
        if( const json ops = commit.kept.Ops(); !ops.empty() )
        {
            json r = aDocument.Redo( ops );

            // (It stays open: the plugin can drop it, or try again)
            if( !r.value( "ok", false ) )
                return failed( "the commit could not be made", r );

            aResult["ops"] = std::move( r["ops"] );
            aResult["filled"] = r.value( "filled", false );
            commit.gone += r.value( "gone", 0 );
        }

        aResult["gone"] = commit.gone;
    }

    g_commits.erase( it );
    return answer( EndCommitResponse() );
}


/// The items of a selection, as GetItemsById has them.
API_RESULT selected( PLUGIN_DOCUMENT& aDocument, const ItemHeader& aHeader, const std::vector<std::string>& aKiids )
{
    SelectionResponse response;

    if( !aKiids.empty() )
    {
        GetItemsById ask;
        *ask.mutable_header() = aHeader;

        for( const std::string& kiid : aKiids )
            ask.add_items()->set_value( kiid );

        ApiRequest request;
        request.mutable_message()->PackFrom( ask );

        API_RESULT       r = aDocument.Read( request );
        GetItemsResponse items;

        if( !r )
            return r;

        if( !r->message().UnpackTo( &items ) )
            return refuse( ApiStatusCode::AS_INTERNAL_ERROR, "the selected items could not be read" );

        response.mutable_items()->Swap( items.mutable_items() );
    }

    return answer( response );
}


using KIIDS = std::vector<std::string>;

template <typename T>
API_RESULT changeSelection( PLUGIN_DOCUMENT& aDocument, const ApiRequest& aRequest, KIIDS aNow, json& aResult,
                            const std::function<void( const T&, KIIDS& )>& aChange )
{
    T ask;

    if( !aRequest.message().UnpackTo( &ask ) )
        return refuse( ApiStatusCode::AS_BAD_REQUEST, "could not unpack the message" );

    if( auto valid = aDocument.Validate( ask.header().document() ); !valid )
        return tl::unexpected( valid.error() );

    const KIIDS before = aNow;
    aChange( ask, aNow );

    if constexpr( !std::is_same_v<T, GetSelection> )
    {
        if( aNow != before )
            aResult["select"] = aNow;
    }

    if constexpr( std::is_same_v<T, ClearSelection> )
        return answer( google::protobuf::Empty() );
    else
        return selected( aDocument, ask.header(), aNow );
}


/// The selection is the page's: @a aAsk has it, and the result says what to select instead.
API_RESULT selection( PLUGIN_DOCUMENT& aDocument, const std::string& aType, const ApiRequest& aRequest, const json& aAsk,
                      json& aResult )
{
    KIIDS now;

    for( const json& kiid : aAsk.value( "selection", json::array() ) )
    {
        if( kiid.is_string() && aDocument.Has( kiid ) )
            now.push_back( kiid );
    }

    if( aType == nameOf<GetSelection>() )
    {
        return changeSelection<GetSelection>( aDocument, aRequest, now, aResult,
                [&]( const GetSelection& aGet, KIIDS& aNow )
                {
                    if( const std::set<KICAD_T> types = aDocument.Types( aGet.types() ); !types.empty() )
                    {
                        std::erase_if( aNow, [&]( const std::string& aKiid )
                                             {
                                                 return !types.contains( aDocument.TypeOf( aKiid ) );
                                             } );
                    }
                } );
    }

    if( aType == nameOf<ClearSelection>() )
    {
        return changeSelection<ClearSelection>( aDocument, aRequest, now, aResult,
                []( const ClearSelection&, KIIDS& aNow )
                {
                    aNow.clear();
                } );
    }

    if( aType == nameOf<AddToSelection>() )
    {
        return changeSelection<AddToSelection>( aDocument, aRequest, now, aResult,
                [&]( const AddToSelection& aAdd, KIIDS& aNow )
                {
                    std::set<std::string> have( aNow.begin(), aNow.end() );

                    for( const auto& id : aAdd.items() )
                    {
                        if( aDocument.Has( id.value() ) && have.insert( id.value() ).second )
                            aNow.push_back( id.value() );
                    }
                } );
    }

    return changeSelection<RemoveFromSelection>( aDocument, aRequest, now, aResult,
            []( const RemoveFromSelection& aRemove, KIIDS& aNow )
            {
                std::set<std::string> go;

                for( const auto& id : aRemove.items() )
                    go.insert( id.value() );

                std::erase_if( aNow, [&]( const std::string& aKiid )
                                     {
                                         return go.contains( aKiid );
                                     } );
            } );
}


/// Its items follow the person's pointer until they put them down, once the command is answered, as in KiCad.
API_RESULT moveWithPointer( PLUGIN_DOCUMENT& aDocument, const ApiRequest& aRequest, json& aResult )
{
    kiapi::board::commands::InteractiveMoveItems ask;

    if( !aRequest.message().UnpackTo( &ask ) )
        return refuse( ApiStatusCode::AS_BAD_REQUEST, "could not unpack the message" );

    if( auto valid = aDocument.Validate( ask.board() ); !valid )
        return tl::unexpected( valid.error() );

    KIIDS items;

    for( const auto& id : ask.items() )
    {
        if( aDocument.Has( id.value() ) )
            items.push_back( id.value() );
    }

    if( items.empty() )
        return refuse( ApiStatusCode::AS_BAD_REQUEST, "none of these items are on the board" );

    aResult["select"] = items;
    aResult["move"] = true;
    return answer( google::protobuf::Empty() );
}


/// Those that name no document, or only the project
bool isCommon( const std::string& aType )
{
    static const std::set<std::string> s_all = { nameOf<GetVersion>(),     nameOf<Ping>(),
                                                 nameOf<GetNetClasses>(),  nameOf<GetNetClassAssignments>(),
                                                 nameOf<GetTextExtents>(), nameOf<GetTextAsShapes>() };
    return s_all.contains( aType );
}


API_RESULT textVariables( const PROJECT& aProject, const ApiRequest& aRequest )
{
    GetTextVariables ask;

    if( !aRequest.message().UnpackTo( &ask ) )
        return refuse( ApiStatusCode::AS_BAD_REQUEST, "could not unpack the message" );

    types::ProjectSpecifier own;
    PackProject( own, aProject );

    if( const types::ProjectSpecifier& named = ask.document().project();
        named.name() != own.name() || ( !named.path().empty() && named.path() != own.path() ) )
    {
        // (It may be that of the other document)
        return refuse( ApiStatusCode::AS_UNHANDLED, "the project " + named.name() + " isn't open" );
    }

    project::TextVariables response;

    for( const auto& [name, value] : aProject.GetTextVars() )
        ( *response.mutable_variables() )[name.utf8_string()] = value.utf8_string();

    return answer( response );
}


API_RESULT handle( PLUGIN_DOCUMENT& aDocument, const std::string& aKey, const std::string& aRequest, const json& aAsk,
                   json& aResult )
{
    ApiRequest  request;
    std::string type;

    if( !request.ParseFromString( aRequest ) || !request.has_message()
        || !google::protobuf::Any::ParseAnyTypeUrl( request.message().type_url(), &type ) )
    {
        return refuse( ApiStatusCode::AS_BAD_REQUEST, "this is not a request" );
    }

    const std::pair<std::string, std::string> key( aAsk.value( "client", "" ), aKey );
    const bool                                write = aAsk.value( "write", false );
    const std::string                         mayNot = aAsk.value( "why", "this plugin may not change the design" );
    request.mutable_header()->set_client_name( key.first );

    if( isCommon( type ) )
    {
        API_HANDLER_COMMON common;
        return common.Handle( request );
    }

    if( type == nameOf<GetTextVariables>() )
        return textVariables( aDocument.Project(), request );

    // (All that was done is saved already: a plugin that saves at its end, as many do, is told so)
    if( type == nameOf<SaveDocument>() )
    {
        SaveDocument ask;

        if( !request.message().UnpackTo( &ask ) )
            return refuse( ApiStatusCode::AS_BAD_REQUEST, "could not unpack the message" );

        if( auto valid = aDocument.Validate( ask.document() ); !valid )
            return tl::unexpected( valid.error() );

        return answer( google::protobuf::Empty() );
    }

    const auto hold = [&]()
    {
        if( !aAsk.value( "hold", false ) || g_commits.contains( key ) )
            return;

        g_commits[key] = std::make_unique<OPEN_COMMIT>();
        g_commits[key]->held.emplace();
    };

    // What the person moves isn't to change under them, not even for a moment
    const auto busy = [&]() -> bool
    {
        aResult["moving"] = aAsk.value( "moving", false );
        return aResult["moving"];
    };
    const std::string isBusy = "the person who runs this plugin is moving something";

    if( const bool begin = type == nameOf<BeginCommit>(); begin || type == nameOf<EndCommit>() )
    {
        if( !write )
            return refuse( ApiStatusCode::AS_BAD_REQUEST, mayNot );

        if( begin )
            hold();
        else if( busy() )
            return refuse( ApiStatusCode::AS_BUSY, isBusy );

        return beginOrEnd( aDocument, key, begin, request, aResult );
    }

    const auto command = aDocument.Commands().find( type );

    if( command == aDocument.Commands().end() )
        return refuse( ApiStatusCode::AS_UNHANDLED, "" );

    if( command->second == PLUGIN_COMMAND::SELECTION )
        return selection( aDocument, type, request, aAsk, aResult );

    if( command->second == PLUGIN_COMMAND::MOVE )
    {
        if( !write )
            return refuse( ApiStatusCode::AS_BAD_REQUEST, mayNot );

        if( busy() )
            return refuse( ApiStatusCode::AS_BUSY, isBusy );

        // (In KiCad the move ends the plugin's commit; here it's an edit of the person's own)
        if( g_commits.contains( key ) )
            return refuse( ApiStatusCode::AS_BAD_REQUEST, "end the commit before you move its items interactively" );

        return moveWithPointer( aDocument, request, aResult );
    }

    if( command->second == PLUGIN_COMMAND::LAYERS )
    {
        json       layers = json::object();
        API_RESULT result = aDocument.Layers( request, aAsk.value( "visible", std::vector<int>() ), layers );

        if( result && !layers.empty() )
        {
            // (Another layer while a track is routed would place a via)
            if( busy() )
                return refuse( ApiStatusCode::AS_BUSY, isBusy );

            aResult["layers"] = std::move( layers );
        }

        return result;
    }

    if( command->second == PLUGIN_COMMAND::FINDING )
    {
        // (What it found the last time it ran goes when it finds something now)
        const API_RESULT result = aDocument.Finding( request, { { "plugin", aAsk.value( "plugin", "" ) },
                                                                { "name", aAsk.value( "name", "" ) },
                                                                { "add", g_found.contains( key ) } } );
        aResult["findings"] = result.has_value();

        if( result )
            g_found.insert( key );

        return result;
    }

    if( command->second == PLUGIN_COMMAND::WRITE && !write )
        return refuse( ApiStatusCode::AS_BAD_REQUEST, mayNot );

    if( ( command->second == PLUGIN_COMMAND::WRITE || g_commits.contains( key ) ) && busy() )
        return refuse( ApiStatusCode::AS_BUSY, isBusy );

    if( command->second == PLUGIN_COMMAND::WRITE )
        hold();

    if( const auto commit = g_commits.find( key ); commit != g_commits.end() )
        return runWithin( aDocument, *commit->second, command->second, request );

    return run( aDocument, command->second, request, aResult["ops"] );
}
} // namespace


API_RESULT SHAREDCOPPER::PLUGIN_DOCUMENT::Text( ApiResponse aResponse, const tl::expected<std::string, std::string>& aText )
{
    if( !aText )
        return refuse( ApiStatusCode::AS_BAD_REQUEST, aText.error() );

    kiapi::common::commands::SavedDocumentResponse saved;
    aResponse.message().UnpackTo( &saved );
    saved.set_contents( *aText );
    aResponse.mutable_message()->PackFrom( saved );
    return aResponse;
}


API_RESULT SHAREDCOPPER::PLUGIN_DOCUMENT::Finding( ApiRequest&, json )
{
    return refuse( ApiStatusCode::AS_UNHANDLED, "" );
}


API_RESULT SHAREDCOPPER::PLUGIN_DOCUMENT::Layers( const ApiRequest&, const std::vector<int>&, json& )
{
    return refuse( ApiStatusCode::AS_UNHANDLED, "" );
}


json SHAREDCOPPER::PLUGIN_DOCUMENT::Redo( const json& aOps )
{
    int        gone = 0;
    const json plan = again( *this, aOps, gone );
    json       r = plan.empty() ? json{ { "ok", true }, { "ops", json::array() } } : Apply( plan );
    r["gone"] = gone;
    return r;
}


PLUGIN_REPLY SHAREDCOPPER::PluginRequest( PLUGIN_DOCUMENT& aDocument, const std::string& aKey, const std::string& aRequest,
                                          const json& aAsk )
{
    PLUGIN_REPLY reply;
    reply.result = { { "ops", json::array() } };

    API_RESULT result = [&]() -> API_RESULT
    {
        try
        {
            return handle( aDocument, aKey, aRequest, aAsk, reply.result );
        }
        catch( const IO_ERROR& e )
        {
            return refuse( ApiStatusCode::AS_INTERNAL_ERROR, std::string( e.What().ToUTF8() ) );
        }
        catch( const std::exception& e )
        {
            return refuse( ApiStatusCode::AS_INTERNAL_ERROR, e.what() );
        }
    }();

    ApiResponse response;

    if( result )
        response = std::move( *result );
    else
        *response.mutable_status() = result.error();

    // (The page then asks the project's other document)
    const bool unhandled = response.status().status() == ApiStatusCode::AS_UNHANDLED;

    if( const auto it = g_commits.find( { aAsk.value( "client", "" ), aKey } ); it != g_commits.end() )
    {
        reply.result["open"] = !it->second->held || it->second->held->begun;

        if( it->second->held )
            reply.result["held"] = it->second->kept.Ops().size();
    }

    reply.result["unhandled"] = unhandled;

    if( unhandled && response.status().error_message().empty() )
        response.mutable_status()->set_error_message( "plugins can't use this command, or not with this document" );

    response.SerializeToString( &reply.response );
    return reply;
}


json SHAREDCOPPER::PluginTake( PLUGIN_DOCUMENT& aDocument, const std::string& aKey, const std::string& aClient )
{
    json       taken{ { "ops", json::array() }, { "gone", 0 }, { "messages", json::array() } };
    const auto it = g_commits.find( { aClient, aKey } );

    if( it == g_commits.end() || !it->second->held )
        return taken;

    OPEN_COMMIT& commit = *it->second;

    if( commit.held->begun )
        endHeld( commit, false );

    taken["ops"] = again( aDocument, commit.kept.Ops(), commit.gone );
    taken["gone"] = commit.gone;
    taken["messages"] = commit.held->messages;
    g_commits.erase( it );
    return taken;
}


void SHAREDCOPPER::PluginForget( const std::string& aClient )
{
    std::erase_if( g_found, [&]( const auto& aKey )
                            {
                                return aKey.first == aClient;
                            } );
    std::erase_if( g_commits, [&]( const auto& aEntry )
                              {
                                  return aEntry.first.first == aClient;
                              } );
}
