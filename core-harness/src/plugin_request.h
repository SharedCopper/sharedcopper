/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a plugin's commands (plans/m18-plugins.md, "The design API"). A plugin sends what a KiCad plugin sends,
 * an ApiRequest, and KiCad's own handlers (API_HANDLER_PCB, API_HANDLER_SCH) run it on the open document. What it changes
 * comes back as ops, like any edit's.
 *
 * Which commands there are, and which of them write, is said here (PLUGIN_DOCUMENT::Commands()) and checked on the
 * command that is about to run. The rest are answered as KiCad answers what it doesn't know.
 *
 * Between BeginCommit and EndCommit the document stays as it is for everybody else: what the plugin writes meanwhile is
 * made on the document, answered, and taken back, all within one call, and kept as ops. EndCommit makes them again on the
 * document as it is then, as one edit.
 */

#ifndef SHAREDCOPPER_PLUGIN_REQUEST_H
#define SHAREDCOPPER_PLUGIN_REQUEST_H

#include <map>
#include <set>
#include <string>
#include <utility>

#include <nlohmann/json.hpp>

#include <api/api_handler.h>
#include <api/common/types/base_types.pb.h>
#include <core/typeinfo.h>

class PROJECT;

namespace SHAREDCOPPER
{
enum class PLUGIN_COMMAND
{
    READ,         ///< of the document as a whole
    READ_ITEMS,   ///< of the items it names only
    WRITE,
    FINDING,      ///< a violation for the rules checker's list, which changes nothing of the document
    SELECTION,    ///< what is selected, which the page knows (PluginRequest() answers these)
    MOVE,         ///< by the person, with the pointer, which is the page's
    LAYERS        ///< the layer that is worked on, and those shown, which the page changes as well
};

/// A document that a plugin's commands run on.
class PLUGIN_DOCUMENT
{
public:
    virtual ~PLUGIN_DOCUMENT() = default;

    /// The commands of this kind of document, by message type ("kiapi.board.commands.GetNets").
    virtual const std::map<std::string, PLUGIN_COMMAND>& Commands() const = 0;

    /// Is this the document that is meant? (KiCad's check; AS_UNHANDLED: another kind of document is)
    virtual tl::expected<bool, ApiResponseStatus> Validate( const kiapi::common::types::DocumentSpecifier& aDocument ) = 0;
    /// The one that it's in. (KiCad's handler for what is asked of a project has the last one that was opened)
    virtual const PROJECT& Project() const = 0;
    /// The one that a commit without a header is for (KiCad: the board)
    virtual bool IsDefault() const = 0;

    virtual API_RESULT Read( ApiRequest& aRequest ) = 0;
    /// What it changed is in @a aOps (one op group); nothing is, when it fails.
    virtual API_RESULT Write( ApiRequest& aRequest, nlohmann::json& aOps ) = 0;

protected:
    /// The answer to SaveDocumentToString in the format of the KiCad that plugins are written for: they read it by
    /// themselves, and the format of the version in development changes. @a aText: it, or what is wrong.
    static API_RESULT Text( ApiResponse aResponse, const tl::expected<std::string, std::string>& aText );
    static constexpr const char* TEXT_FORMAT = "10.0";

public:
    /// Put a FINDING beside those of @a aFindings ({"plugin", "name", "add"}: as PcbDrcFindings(), without its list).
    virtual API_RESULT Finding( ApiRequest& aRequest, nlohmann::json aFindings );

    /// Answer a LAYERS. @a aVisible: the board's own that are shown. @a aWants: what the page is to change, {"active"?: the
    /// layer to work on, "visible"?: [those to show]}.
    virtual API_RESULT Layers( const ApiRequest& aRequest, const std::vector<int>& aVisible, nlohmann::json& aWants );

    /// As CollabApply() with its ops, and CollabRedo().
    virtual nlohmann::json Apply( const nlohmann::json& aOps ) = 0;
    virtual nlohmann::json Redo( const nlohmann::json& aOps );

    virtual bool Has( const std::string& aKiid ) = 0;
    /// The item and what is in it (a footprint's pads)
    virtual void Inside( const std::string& aKiid, std::set<std::string>& aKiids ) = 0;
    virtual KICAD_T TypeOf( const std::string& aKiid ) = 0;
    /// The types that a request names (none: all)
    virtual std::set<KICAD_T> Types( const google::protobuf::RepeatedField<int>& aTypes ) = 0;
};

template <typename... T>
void AddPluginCommands( std::map<std::string, PLUGIN_COMMAND>& aAll, PLUGIN_COMMAND aKind )
{
    ( aAll.emplace( std::string( T().GetTypeName() ), aKind ), ... );
}

struct PLUGIN_REPLY
{
    std::string response;   ///< KiCad's ApiResponse, serialized
    /// {"ops": what changed for good, "gone"?: how many items a commit changed that are gone, "filled"?: it filled zones,
    /// "select"?: [KIIDs] to select now, "layers"?: as Layers(), "unhandled": it may be for the project's other document,
    /// "open"?: is a commit of the plugin's open, "held"?: how many changes are held for review,
    /// "moving"?: it was refused for that, "findings": it put something into the rules checker's list}
    nlohmann::json result;
};

/// Run @a aRequest (an ApiRequest, serialized) on @a aDocument. @a aAsk: {"write": may it change the document?,
/// "client": a name for the plugin that runs, "selection": [KIIDs], "visible"?: a board's layers that are shown, "why"?: what to say to a plugin that may not write,
/// "hold"?: its edits wait for review, so all that it writes is kept until PluginTake(), "moving"?: something follows the
/// person's pointer, so nothing may be written now (AS_BUSY), "plugin"?, "name"?: its identifier and its name}. Its open commit is kept here, for that client and
/// @a aKey (the document).
PLUGIN_REPLY PluginRequest( PLUGIN_DOCUMENT& aDocument, const std::string& aKey, const std::string& aRequest,
                            const nlohmann::json& aAsk );

/// What the plugin @a aClient wrote that is held for review, and no longer is: {"ops": for CollabApply(), "gone": how many
/// changes don't apply any more, "messages": [what the plugin said about them]}. A commit that it has open is left out.
nlohmann::json PluginTake( PLUGIN_DOCUMENT& aDocument, const std::string& aKey, const std::string& aClient );

/// The plugin @a aClient is gone: so is what it had open.
void PluginForget( const std::string& aClient );

/// Of a board and a schematic. @a aAskJson: as above, and a schematic's "sheet" (the KIID path of the one on screen).
PLUGIN_REPLY BoardPluginRequest( int aBoard, const std::string& aRequest, const std::string& aAskJson );
std::string  BoardPluginTake( int aBoard, const std::string& aClient );
PLUGIN_REPLY SchPluginRequest( int aSch, const std::string& aRequest, const std::string& aAskJson );
} // namespace SHAREDCOPPER

#endif
