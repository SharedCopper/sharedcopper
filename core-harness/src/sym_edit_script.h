/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: scripted collaborative edits of a symbol library, for the native and wasm comparison
 * (core-harness `lib edit`). Two clients and the server open one library (sym_library.h); after each step every
 * copy, and one opened from the save, must be the same document.
 *
 * Script: {"steps": [{"by": "a" | "b", "do": ..., "ok"?: false (a step that must be refused)}, ...]}, symbols by
 * their names:
 *   "new" {"name", "reference"?, "parent"?}, "duplicate" {"symbol"}, "rename" {"symbol", "name"},
 *   "delete" {"symbol"}: SymLibEdit()'s
 *   "replace" {"symbol", "class", "ref"?, "from", "to"}: a text in an item's state, sent as an edit of the item
 *   "undo", "redo": the client's own last group
 */

#ifndef SHAREDCOPPER_SYM_EDIT_SCRIPT_H
#define SHAREDCOPPER_SYM_EDIT_SCRIPT_H

#include <string>

namespace SHAREDCOPPER
{
/// {"ok", "fidelity", "steps": [{"by","do","ok","ops": [{"kind","type","props","complete"}],"error"?}], "symbols",
/// "files": the library at the end}. @a aLibraryJson as SymLibLoad()'s.
std::string RunSymEditScript( const std::string& aLibraryJson, const std::string& aScriptJson );
} // namespace SHAREDCOPPER

#endif
