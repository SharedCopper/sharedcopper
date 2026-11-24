/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb decoupling links (plans/decoupling-links.md): which part, and which of its pins, each
 * bypass capacitor belongs to, drawn on the canvas as its own overlay line (not the ratsnest, which
 * stays KiCad's).
 *
 * Where a link comes from sits behind one seam, DECOUPLING_SOURCE. Its backend is a footprint field,
 * "Decouples" = "U1" or "U1:7" (the part's reference, optionally a pad number). The field round-trips
 * through KiCad: Update PCB from Schematic keeps fields the symbol lacks unless "Remove fields not in
 * symbol" is ticked, and the same field can be set on the symbols in the schematic editor.
 *
 * A link ends at a pad of the part on the capacitor's supply net (a net both share that is not a
 * ground; ground nets are known by name). A pad number in the field picks the pad. Otherwise small
 * capacitors (below SMALL_CAP_FARADS: the ones that go next to individual pins) are matched one to one
 * with the part's supply pads, least total distance first, and other parts point at the nearest
 * supply pad. Positions are the board's as they are now, so links follow parts as they move.
 */

#ifndef KICADWEB_DECOUPLING_H
#define KICADWEB_DECOUPLING_H

#include <eda_item.h>
#include <gal/color4d.h>
#include <layer_ids.h>
#include <math/box2.h>
#include <math/vector2d.h>

#include <optional>
#include <string>
#include <vector>

class BOARD;
class FOOTPRINT;
class PAD;

namespace KICADWEB
{
/// The footprint (and symbol) field that names the part a capacitor decouples.
inline constexpr const char* DECOUPLES_FIELD = "Decouples";

/// Below this a capacitor sits next to one pin (100 nF and such); at or above it is bulk.
inline constexpr double SMALL_CAP_FARADS = 1e-6;

/// The view layer the links draw on: a UI layer, which every canvas keeps on its overlay
/// (RATSNEST_VIEW_ITEM::LOCAL_LAYER is LAYER_UI_START + 2).
inline constexpr int DECOUPLING_LAYER = static_cast<int>( LAYER_UI_START ) + 3;

/// The links' colour (no theme has one): amber, apart from the ratsnest's grey and the copper colours.
inline const KIGFX::COLOR4D DECOUPLING_COLOR( 1.0, 0.62, 0.10, 0.85 );

/// What a source says about one footprint: the part it decouples, by reference, and a pad number
/// (empty: any of the part's supply pads).
struct DECOUPLING_CLAIM
{
    wxString part;
    wxString pad;
};

/// The seam: which part does a capacitor belong to?
class DECOUPLING_SOURCE
{
public:
    virtual ~DECOUPLING_SOURCE() = default;

    /// The claim @a aFootprint carries, if any.
    virtual std::optional<DECOUPLING_CLAIM> ClaimOf( const FOOTPRINT& aFootprint ) const = 0;

    /// Its name in the request API ("field").
    virtual std::string Name() const = 0;
};

/// The "Decouples" footprint field: "U1" or "U1:7".
class FIELD_DECOUPLING_SOURCE : public DECOUPLING_SOURCE
{
public:
    std::optional<DECOUPLING_CLAIM> ClaimOf( const FOOTPRINT& aFootprint ) const override;
    std::string                     Name() const override { return "field"; }

    /// "U1", "U1:7", " U1 : 7 " -> claim; "" -> none.
    static std::optional<DECOUPLING_CLAIM> Parse( const wxString& aText );
};

/// How a link's end was chosen.
enum class DECOUPLING_PIN
{
    FIELD,      ///< the pad the field names
    MATCHED,    ///< a small capacitor's own pin, from the one-to-one matching
    NEAREST,    ///< the nearest supply pad (bulk capacitors, or more small ones than pads)
    PART        ///< no pad to end at (no shared supply net, or no such pad): the part's centre
};

struct DECOUPLING_LINK
{
    const FOOTPRINT* cap = nullptr;
    const FOOTPRINT* part = nullptr;    ///< null: the field names no part on the board
    const PAD*       pad = nullptr;     ///< null with DECOUPLING_PIN::PART
    DECOUPLING_PIN   pin = DECOUPLING_PIN::PART;
    VECTOR2I         from;              ///< the capacitor's centre (its pads')
    VECTOR2I         to;                ///< the pad, or the part's centre
    wxString         claim;             ///< the claim as written
    std::string      problem;           ///< why the link is not what the claim asked, or ""
};

/// Whether a net is a ground by its name (GND, AGND, GNDA, PGND, VSS, 0V, ...).
bool IsGroundNetName( const wxString& aNetName );

/// The capacitance a value field states ("100n", "0.1uF", "4u7", "10µF 25V"), in farads.
std::optional<double> ParseCapacitance( const wxString& aValue );

/// Every link on the board, from @a aSource.
std::vector<DECOUPLING_LINK> DecouplingLinks( const BOARD& aBoard, const DECOUPLING_SOURCE& aSource );

/// The board's links on the canvas: a dashed line from each capacitor to its pad (a small ring
/// there), brighter when either end is selected; a link that is not what its claim asked (no such
/// part, no shared supply net, no such pad) in red. The links are worked out again on every draw (a
/// few microseconds a footprint), so nothing here can outlive the items; the viewer marks the item
/// for update after commits and drag steps.
class DECOUPLING_VIEW_ITEM : public EDA_ITEM
{
public:
    explicit DECOUPLING_VIEW_ITEM( const BOARD* aBoard );

    const BOX2I      ViewBBox() const override;
    void             ViewDraw( int aLayer, KIGFX::VIEW* aView ) const override;
    std::vector<int> ViewGetLayers() const override { return { DECOUPLING_LAYER }; }

    bool     HitTest( const VECTOR2I&, int = 0 ) const override { return false; }
    wxString GetClass() const override { return wxT( "DECOUPLING_VIEW_ITEM" ); }

#if defined( DEBUG )
    void Show( int, std::ostream& ) const override {}
#endif

private:
    const BOARD* m_board;
};

/// JSON array of the board's links: {"cap", "capRef", "claim", "part", "partRef", "pad", "net",
/// "pin": "field" | "matched" | "nearest" | "part", "from": [x, y], "to": [x, y], "problem"?}.
std::string ListDecouplingLinks( int aBoard );

/// What the schematic suggester needs (app/src/collab/decoupling.ts): every capacitor (reference C…,
/// two pads) with one pad on a ground net and the other on a net that parts with three or more pads
/// share, and those parts. JSON {"caps": [{"kiid", "ref", "value", "small", "supplyNet", "supplyPad",
/// "groundPad", "claim", "candidates": [{"ref", "kiid", "pads": [pad numbers on the supply net]}]}]}.
std::string DecouplingCandidates( int aBoard );

/// Set or clear footprint fields in one commit (one op group, one undo step), adding a missing field
/// as BOARD_NETLIST_UPDATER does (hidden, on the footprint side's Fab layer). @a aChangesJson:
/// [{"kiid", "fields": {name: text | null (remove)}}]. Mandatory fields (Reference, Value, ...) are
/// refused. {"ok", "error"?, "ops"}.
std::string EditSetFields( int aBoard, const std::string& aChangesJson );
} // namespace KICADWEB

#endif
