/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper library tables (plans/library-tables.md): the one place that decides which library a nickname
 * means. A project's own tables (sym-lib-table, fp-lib-table and design-block-lib-table in its folder) and the
 * user's global ones
 * ($SHAREDCOPPER_USER_LIBS/<table>) are KiCad's files, read and written with KiCad's LIBRARY_TABLE, and combined
 * with LIBRARY_MANAGER::listRows()'s precedence: the user's rows in order with the nested tables among them, then
 * the project's, which replace a global row of the same nickname even when they are disabled. Between the two come
 * the tables of the organization the project is in ($SHAREDCOPPER_ORG_LIBS/<table>), which KiCad doesn't have: they
 * replace the user's rows as the project's do, so a nickname means one library to everyone who works there.
 *
 * KiCad's LIBRARY_MANAGER itself serves one active project and one user per process; a page's core holds several
 * projects, and the server's many users' projects. A row's URI is untrusted: whatever it expands to must be in
 * the project's folder, the served official libraries, the organization's folder, or the user's own.
 *
 * Common code only (no pcbnew or eeschema headers): both halves use it.
 */

#ifndef SHAREDCOPPER_LIB_TABLES_H
#define SHAREDCOPPER_LIB_TABLES_H

#include <wx/string.h>

#include <functional>
#include <map>
#include <set>
#include <string>
#include <utility>
#include <vector>

class LIBRARY_TABLE;
class LIBRARY_TABLE_ROW;
class PROJECT;

namespace SHAREDCOPPER
{
enum class LIB_KIND
{
    SYMBOL,
    FOOTPRINT,
    DESIGN_BLOCK ///< (KiCad has no official ones)
};

/// "symbol", "footprint" or "block" (the JSON calls' name for it); false if it is none of them.
bool ParseLibKind( const std::string& aName, LIB_KIND* aKind );

enum class LIB_SCOPE
{
    USER,
    ORG,
    PROJECT
};

/// "user", "org" or "project" (the JSON answers' name for it)
const char* ScopeName( LIB_SCOPE aScope );

/// One row of a table as it applies here.
struct LIBRARY_ENTRY
{
    wxString  nickname;        ///< as a LIB_ID has it (escaped)
    wxString  uri;             ///< as the table writes it
    LIB_SCOPE scope = LIB_SCOPE::USER;
    bool      stock = false;   ///< from KiCad's own table, which the user's nests
    bool      disabled = false;
    bool      hidden = false;

    std::string path;          ///< the library in the core's filesystem; empty if it can't be used
    std::string official;      ///< the served official library it names, if it does
    wxString    error;         ///< why it can't be used, in words for the user
};

/// The libraries a project and a user have, of one kind.
class LIBRARIES
{
public:
    /// @a aProject: nullptr without one, or for the project whose library files are in $SHAREDCOPPER_PROJECT_LIBS.
    /// @a aOfficialRoot holds the official libraries the page fetched
    /// (<root>/<name>.pretty or .kicad_symdir) and KiCad's table of them, if it fetched that.
    LIBRARIES( LIB_KIND aKind, const PROJECT* aProject, const std::string& aOfficialRoot );

    /// The row a nickname means, disabled or not; false if there is none.
    bool Find( const wxString& aNickname, LIBRARY_ENTRY* aEntry ) const;

    /// The library's path, or empty (with @a aError): not in the tables, disabled, refused.
    std::string Path( const wxString& aNickname, wxString* aError = nullptr ) const;

    /// The library can be read now (an official one: once the page fetched it).
    bool Available( const wxString& aNickname ) const;

    /// The enabled libraries that aren't official ones, in the tables' order.
    std::vector<LIBRARY_ENTRY> Own() const;

    /// The nicknames an official library is enabled under: its own name, unless a table hides it, and any
    /// row of another name.
    std::vector<wxString> NicknamesOf( const wxString& aOfficial ) const;

    /// What the page needs to list the official libraries from their index, as JSON: {"stock": KiCad's table is
    /// on and shown, "off": [names that aren't that library here], "hidden": [names not to list], "aliases":
    /// [{"nickname", "official", "hidden"}]}
    std::string OfficialJson() const;

    /// Tables that can't be read, with KiCad's message.
    const std::vector<wxString>& TableErrors() const { return m_errors; }

    /// The pinned libraries' nicknames: those the project's file pins (KiCad's libraries.pinned_*_libs), and the
    /// user's own ($SHAREDCOPPER_USER_LIBS/pinned.json: {"symbol": [nickname], "footprint": [nickname]}).
    const std::vector<wxString>& PinnedByProject() const { return m_pinnedByProject; }
    const std::vector<wxString>& PinnedByUser() const { return m_pinnedByUser; }
    bool                         IsPinned( const wxString& aNickname ) const;

    /// Both as JSON, for the page's lists: {"project": [nickname], "user": [nickname]}
    std::string PinnedJson() const;

    /// Where a row's library is, whatever table it is in.
    void Resolve( const LIBRARY_TABLE_ROW& aRow, LIB_SCOPE aScope, LIBRARY_ENTRY* aEntry ) const;

private:
    void     addTable( const LIBRARY_TABLE& aTable, LIB_SCOPE aScope, bool aStock, bool aHidden,
                       std::vector<std::string>& aSeen );
    wxString expand( const wxString& aUri, const wxString& aBase ) const;
    void     readPinned();

    LIB_KIND                          m_kind;
    const PROJECT*                    m_project;
    std::string                       m_officialRoot;
    std::string                       m_projectDir;
    std::string                       m_userDir;
    std::string                       m_orgDir;
    bool                              m_stock = false;       ///< a table nests KiCad's own
    bool                              m_stockRead = false;   ///< and its file is here, so its rows are known
    bool                              m_stockHidden = false;
    std::vector<wxString>             m_order;
    std::map<wxString, LIBRARY_ENTRY> m_rows;
    std::vector<wxString>             m_errors;
    std::vector<wxString>             m_pinnedByProject;
    std::vector<wxString>             m_pinnedByUser;

    /// The user's switches for single libraries of KiCad's own table (KICAD_SETTINGS::m_LibOverrides):
    /// nickname -> disabled, hidden
    std::map<wxString, std::pair<bool, bool>> m_overrides;
};

/// A message about a library with its URI as the table writes it, not the path it has in this core.
std::string LibMessage( const LIBRARY_ENTRY& aEntry, std::string aMessage );

/// Why a library's content can't be read (KiCad's message), or empty. Each kind's reader sets its own (footprints:
/// fp_catalog.cpp; symbols: sch_symbols.cpp; design blocks: design_blocks.cpp), so this file needs none of them.
using LIBRARY_CHECK = std::string ( * )( const std::string& aPath );
bool SetLibraryCheck( LIB_KIND aKind, LIBRARY_CHECK aCheck );

/// What a command needs from the page for a library it names, as JSON: {"nickname", "available": bool,
/// "official"? (the served library it is), "error"? (why there is none)}
std::string LibNeed( const LIBRARIES& aLibs, const wxString& aNickname );

/// The libraries of one kind that a design names, for CHECK_LIBRARIES.
struct NAMED_LIBRARIES
{
    LIB_KIND    kind;
    std::string officialRoot; ///< as LIBRARIES takes it

    /// By nickname (as a LIB_ID has it): the items a check looks up in it. Of an official library only those are
    /// read, for some are large; none named: all of it.
    std::map<wxString, std::set<wxString>> items;
};

/// The libraries that DRC and ERC compare a design with: while this exists, they are the project tables of KiCad's
/// LIBRARY_MANAGER (which serves one project and one user), each nickname with the row it means here. The caller
/// has the manager's adapters load them.
class CHECK_LIBRARIES
{
public:
    /// @a aProject: whose tables count (nullptr: none).
    CHECK_LIBRARIES( const PROJECT* aProject, const std::vector<NAMED_LIBRARIES>& aNamed );
    ~CHECK_LIBRARIES();

    CHECK_LIBRARIES( const CHECK_LIBRARIES& ) = delete;
    CHECK_LIBRARIES& operator=( const CHECK_LIBRARIES& ) = delete;

private:
    std::string           m_dir; ///< the tables' folder
    std::vector<LIB_KIND> m_kinds;
};

/// The project of a schematic open in this core, or nullptr.
PROJECT* LibProject( int aSch );

/// A table file's rows, for the dialogs: {"ok", "error"?, "rows": [{"nickname" (as shown), "uri", "type",
/// "options", "descr", "enabled", "visible"}]}. An empty text is an empty table.
std::string LibTableRead( const std::string& aKind, const std::string& aText );

/// The rows as KiCad writes the table: {"ok", "text"}, or what the dialogs refuse: {"ok": false, "row",
/// "error"}.
std::string LibTableWrite( const std::string& aKind, const std::string& aRowsJson );

/// What each row (saved or not) names: {"ok", "rows": [{"error"?, "official"?, "nested"?}]}. @a aSch: 0 without
/// a project.
std::string LibTableStatus( const std::string& aKind, int aSch, const std::string& aOfficialRoot,
                            const std::string& aRowsJson );

/// Whether an uploaded library at @a aPath (the page's copy in this core, before it is anybody's) can be read: {"ok"}
/// or {"ok": false, "error"}.
std::string LibCheck( const std::string& aKind, const std::string& aPath );

/// The row the dialogs add for a library file or folder at @a aUri: {"ok", "row"}.
std::string LibTableRowFor( const std::string& aKind, const std::string& aUri );

/// What a nickname means now: {"ok", "path", "uri" (as its row has it), "official"?, "scope": "project" | "org" |
/// "user" | "official"} or {"ok": false, "error"}.
std::string LibFind( const std::string& aKind, int aSch, const std::string& aOfficialRoot,
                     const std::string& aNickname );
} // namespace SHAREDCOPPER

#endif
