/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper placement links (plans/decoupling-links.md, plans/b10-placement-links.md): what the board's links (decoupling.h) and the
 * schematic's (sch_decoupling.h) share. Common headers only: it is built with the schematic's harness
 * (eeschema's include path) and used by the board's (pcbnew's).
 */

#ifndef SHAREDCOPPER_DECOUPLING_COMMON_H
#define SHAREDCOPPER_DECOUPLING_COMMON_H

#include <gal/color4d.h>
#include <layer_ids.h>
#include <math/box2.h>
#include <math/vector2d.h>
#include <wx/string.h>

#include <functional>
#include <map>
#include <optional>
#include <string>
#include <vector>

namespace KIGFX
{
class GAL;
}

namespace SHAREDCOPPER
{
/// The footprint (and symbol) field that names the part a capacitor decouples.
inline constexpr const char* DECOUPLES_FIELD = "Decouples";

/// The field that names the part any other part goes next to: a crystal at its oscillator's pins, a
/// termination resistor at the driver (plans/b10-placement-links.md).
inline constexpr const char* NEAR_FIELD = "Near";

/// Below this a capacitor sits next to one pin (100 nF and such); at or above it is bulk.
inline constexpr double SMALL_CAP_FARADS = 1e-6;

/// The view layer the links draw on: a UI layer, which every canvas keeps on its overlay
/// (RATSNEST_VIEW_ITEM::LOCAL_LAYER is LAYER_UI_START + 2). The schematic's viewer uses it too.
inline constexpr int DECOUPLING_LAYER = static_cast<int>( LAYER_UI_START ) + 3;

/// The links' colour (no theme has one): amber, apart from the ratsnest's grey and the copper colours.
inline const KIGFX::COLOR4D DECOUPLING_COLOR( 1.0, 0.62, 0.10, 0.85 );

/// The "Near" links' colour.
inline const KIGFX::COLOR4D NEAR_COLOR( 0.35, 0.72, 1.0, 0.85 );

/// A link that is not what its claim asked (no such part, pin or shared supply net).
inline const KIGFX::COLOR4D DECOUPLING_PROBLEM_COLOR( 0.95, 0.25, 0.25, 0.9 );

/// What a source says about one part: the part it decouples or goes next to, by reference, and a pin
/// (pad) number (empty: any of the part's supply pins, or of its pins on a net both share).
struct DECOUPLING_CLAIM
{
    wxString part;
    wxString pad;
    bool     near = false;    ///< the "Near" field's (else "Decouples")

    /// "U1" or "U1:7".
    wxString Text() const { return pad.IsEmpty() ? part : part + wxS( ":" ) + pad; }

    /// Its kind as the JSON names it.
    const char* Kind() const { return near ? "near" : "decouples"; }
};

/// "U1", "U1:7", " U1 : 7 " -> claim; "" -> none (the "Decouples" field's text, or @a aNear the "Near" field's).
std::optional<DECOUPLING_CLAIM> ParseDecouplingClaim( const wxString& aText, bool aNear = false );

/// The claim of a part with these fields ("" where it has none): what it decouples, else what it goes next to.
std::optional<DECOUPLING_CLAIM> ClaimOfFields( const wxString& aDecouples, const wxString& aNear );

/// Whether a net is a ground by its name (GND, AGND, GNDA, PGND, VSS, 0V, ...).
bool IsGroundNetName( const wxString& aNetName );

/// The capacitance a value field states ("100n", "0.1uF", "4u7", "10µF 25V"), in farads.
std::optional<double> ParseCapacitance( const wxString& aValue );

/// One link's dashed line from @a aFrom to @a aTo in the GAL's current stroke colour and width,
/// dashes only along the part in @a aViewport (a long line zoomed far in would have millions), fixed
/// to the line as the view pans. @a aPx is world units per pixel.
void DrawDecouplingDashes( KIGFX::GAL* aGal, const BOX2D& aViewport, const VECTOR2D& aFrom, const VECTOR2D& aTo,
                           double aPx );

/// One link as the board resolves it for the schematic (decoupling.h DecouplingLinks), by
/// reference and pin number: what passes between the board's harness and the schematic's.
struct SCH_DECOUPLING_BOARD_LINK
{
    wxString         capRef;
    DECOUPLING_CLAIM claim;
    wxString    partRef;
    wxString    pin;            ///< the pad the link ends at ("" when none)
    std::string how;            ///< "field" | "matched" | "nearest" | "part"
    std::string problem;
    bool        fromSymbol = false;    ///< the claim is the symbol's (else the footprint's)
    bool        partOnBoard = false;
};

/// The board's links for the schematic's claims (by reference: what the symbols' fields say);
/// nullopt when the board is gone.
using SCH_DECOUPLING_BOARD =
        std::function<std::optional<std::vector<SCH_DECOUPLING_BOARD_LINK>>( const std::map<wxString, DECOUPLING_CLAIM>& )>;

/// The project's board for a schematic's links (sch_decoupling.h; @a aBoard 0 or an empty function:
/// none).
void SchDecouplingSetBoard( int aSch, int aBoard, SCH_DECOUPLING_BOARD aResolve );

/// The board changed (a commit): the schematics it serves draw their links again.
void SchDecouplingBoardChanged( int aBoard );

/// The schematic's links (sch_decoupling.h SchDecouplingLinks) as a JSON array: {"capRef", "cap"
/// (KIID), "capSheet" (path), "kind": "decouples" | "near", "claim", "source": "symbol" | "footprint", "partRef", "part" (the unit's
/// KIID or null), "partSheet" (path or null), "pin" (number or null), "net", "how": "field" | "matched"
/// | "nearest" | "part", "from": [x, y], "to": [x, y] (nm), "problem"?}, by capacitor reference.
std::string SchListDecouplingLinks( int aSch );
} // namespace SHAREDCOPPER

#endif
