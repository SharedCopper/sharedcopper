/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper decoupling links (plans/decoupling-links.md): which part, and which of its pins, each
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
 *
 * Parts that aren't bypass capacitors say what they go next to in a field of their own, "Near", written
 * the same way (plans/b10-placement-links.md). Such a link ends at the pad it names, else at the nearest
 * pad on a net both parts share, else at the part: only a part or a pad that isn't there is a problem.
 */

#ifndef SHAREDCOPPER_DECOUPLING_H
#define SHAREDCOPPER_DECOUPLING_H

#include "decoupling_common.h"

#include <eda_item.h>

#include <map>
#include <optional>
#include <string>
#include <vector>

class BOARD;
class FOOTPRINT;
class PAD;

namespace SHAREDCOPPER
{
/// The seam: which part does a capacitor, or any other part, belong to?
class DECOUPLING_SOURCE
{
public:
    virtual ~DECOUPLING_SOURCE() = default;

    /// The claim @a aFootprint carries, if any.
    virtual std::optional<DECOUPLING_CLAIM> ClaimOf( const FOOTPRINT& aFootprint ) const = 0;

    /// Its name in the request API ("field").
    virtual std::string Name() const = 0;
};

/// The "Decouples" and "Near" footprint fields: "U1" or "U1:7".
class FIELD_DECOUPLING_SOURCE : public DECOUPLING_SOURCE
{
public:
    std::optional<DECOUPLING_CLAIM> ClaimOf( const FOOTPRINT& aFootprint ) const override;
    std::string                     Name() const override { return "field"; }
};

/// The schematic's backend: the symbols' own fields, by reference (what the
/// schematic's overlay shows, sch_decoupling.h). A part whose symbol says nothing falls back to
/// @a aFallback (the footprint's field), so a footprint-only claim still counts.
class REFERENCE_DECOUPLING_SOURCE : public DECOUPLING_SOURCE
{
public:
    REFERENCE_DECOUPLING_SOURCE( std::map<wxString, DECOUPLING_CLAIM> aClaims, const DECOUPLING_SOURCE* aFallback ) :
            m_claims( std::move( aClaims ) ),
            m_fallback( aFallback )
    {
    }

    std::optional<DECOUPLING_CLAIM> ClaimOf( const FOOTPRINT& aFootprint ) const override;
    std::string                     Name() const override { return "symbol"; }

    /// Whether the part with this reference has a claim of its own here (not the fallback's).
    bool Claims( const wxString& aReference ) const;

private:
    std::map<wxString, DECOUPLING_CLAIM> m_claims;
    const DECOUPLING_SOURCE*             m_fallback;
};

/// How a link's end was chosen.
enum class DECOUPLING_PIN
{
    FIELD,      ///< the pad the field names
    MATCHED,    ///< a small capacitor's own pin, from the one-to-one matching
    NEAREST,    ///< the nearest supply pad (bulk capacitors, or more small ones than pads); "Near": the nearest on a
                ///< net both share
    PART        ///< no pad to end at (no shared net, or no such pad): the part's centre
};

struct DECOUPLING_LINK
{
    const FOOTPRINT* cap = nullptr;     ///< the capacitor, or the part that goes next to the other
    const FOOTPRINT* part = nullptr;    ///< null: the field names no part on the board
    const PAD*       pad = nullptr;     ///< null with DECOUPLING_PIN::PART
    DECOUPLING_PIN   pin = DECOUPLING_PIN::PART;
    VECTOR2I         from;              ///< its centre (its pads')
    VECTOR2I         to;                ///< the pad, or the part's centre
    DECOUPLING_CLAIM claim;
    std::string      problem;           ///< why the link is not what the claim asked, or ""
};

/// Every link on the board, from @a aSource.
std::vector<DECOUPLING_LINK> DecouplingLinks( const BOARD& aBoard, const DECOUPLING_SOURCE& aSource );

/// The board's links on the canvas: a dashed line from each capacitor or part to its pad (a small ring
/// there), "Near" links in a colour of their own, brighter when either end is selected; a link that is not what its claim asked (no such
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

/// JSON array of the board's links: {"cap", "capRef", "kind": "decouples" | "near", "claim", "part", "partRef", "pad", "net",
/// "pin": "field" | "matched" | "nearest" | "part", "from": [x, y], "to": [x, y], "problem"?}.
std::string ListDecouplingLinks( int aBoard );

/// What the schematic suggester needs (app/src/collab/decoupling.ts): every capacitor (reference C…,
/// two pads) with one pad on a ground net and the other on a net that parts with three or more pads
/// share, and those parts. JSON {"caps": [{"kiid", "ref", "value", "small", "supplyNet", "supplyPad",
/// "groundPad", "claim", "candidates": [{"ref", "kiid", "pads": [pad numbers on the supply net]}]}]}.
std::string DecouplingCandidates( int aBoard );

/// What the "Near" suggester needs (app/src/collab/near.ts): every part with its pads that are on a net.
/// JSON {"parts": [{"kiid", "ref", "value", "decouples", "near" (the fields' text or null), "pads": [{"number", "net",
/// "ground", "function", "type"}]}]}: function and type are the symbol pin's name and electrical type, as Update PCB
/// from Schematic put them on the pad ("" without).
std::string PlacementParts( int aBoard );

/// Set or clear footprint fields in one commit (one op group, one undo step), adding a missing field
/// as BOARD_NETLIST_UPDATER does (hidden, on the footprint side's Fab layer). @a aChangesJson:
/// [{"kiid", "fields": {name: text | null (remove)}}]. Mandatory fields (Reference, Value, ...) are
/// refused. {"ok", "error"?, "ops"}.
std::string EditSetFields( int aBoard, const std::string& aChangesJson );

/// The schematic's overlay (sch_decoupling.h) on a project's board too: the board resolves the
/// schematic's claims (REFERENCE_DECOUPLING_SOURCE over the footprint field) as it resolves its own,
/// so a claim without a pin ends at the pin the board's link ends at. @a aBoard 0 detaches.
void ProjectDecouplingAttach( int aSch, int aBoard );

/// How a link's pin was chosen, as the JSON names it: field, matched, nearest or part.
const char* DecouplingPinName( DECOUPLING_PIN aPin );
} // namespace SHAREDCOPPER

#endif
