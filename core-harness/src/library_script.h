/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: scripted collaborative edits of a library, for the native and wasm comparison (sym_edit_script.h,
 * fp_edit_script.h). Two clients and the server open one library; after each step every copy, and one opened from the
 * save, must be the same document.
 *
 * Script: {"steps": [{"by": "a" | "b", "do": ..., "ok"?: false (a step that must be refused)}, ...]}. "undo" and "redo"
 * (the client's own last group) are done here, the rest by the kind of library.
 */

#ifndef SHAREDCOPPER_LIBRARY_SCRIPT_H
#define SHAREDCOPPER_LIBRARY_SCRIPT_H

#include <nlohmann/json.hpp>

#include <functional>
#include <string>

namespace SHAREDCOPPER
{
/// A kind of library's document calls (sym_library.h, fp_library.h)
struct LIBRARY_CALLS
{
    int ( *load )( const std::string& );
    std::string ( *error )();
    void ( *free )( int );
    std::string ( *save )( int );
    std::string ( *fingerprints )( int );
    std::string ( *fidelity )( int );
    std::string ( *apply )( int, const std::string&, bool );
    std::string ( *stateOf )( int, const std::string& );
};

/// One step on the client's copy: {"ok", "ops", "error"?}. The last argument is the step's row of the report.
using LIBRARY_STEP = std::function<nlohmann::json( int, const std::string&, const nlohmann::json&, nlohmann::json& )>;

/// {"ok", "fidelity", "steps": [{"by","do","ok","ops": [{"kind","type","props","complete"}],"error"?}], "files": the
/// library at the end}, and what @a aFinish adds from the server's copy.
std::string RunLibraryScript( const LIBRARY_CALLS& aCalls, const std::string& aLibraryJson,
                              const std::string& aScriptJson, const LIBRARY_STEP& aStep,
                              const std::function<void( int, nlohmann::json& )>& aFinish );
} // namespace SHAREDCOPPER

#endif
