/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper decoupling links on the schematic (plans/parity.md M10 h, plans/decoupling-links.md): the
 * board's dashed capacitor -> IC pin links (decoupling.h) drawn on the schematic's canvas too, as an
 * overlay the page toggles (SchViewerConfigure "decoupling").
 *
 * Claims: a symbol's own "Decouples" or "Near" field ("U1" or "U1:7"), else its footprint's on the
 * project's board. The end: the pin the claim names (on the unit of the part that holds it); without
 * one, the pin the board's link ends at (the board matches small capacitors to supply pins one to one,
 * decoupling.h), as a pin number; without a board (or a part the board does not have yet), the part's
 * pin on the capacitor's non-ground net (eeschema's connection graph) nearest the capacitor. A link is
 * drawn when both ends are on the sheet shown; the page lists every link (SchListDecouplingLinks).
 *
 * Built with eeschema's headers only: the board side (pcbnew's) attaches itself through
 * SchDecouplingSetBoard (decoupling.h ProjectDecouplingAttach).
 */

#ifndef SHAREDCOPPER_SCH_DECOUPLING_H
#define SHAREDCOPPER_SCH_DECOUPLING_H

#include "decoupling_common.h"

#include <eda_item.h>
#include <sch_sheet_path.h>

#include <functional>
#include <map>
#include <optional>
#include <string>
#include <vector>

class SCH_PIN;
class SCH_SYMBOL;

namespace SHAREDCOPPER
{
struct SCH_DECOUPLING_LINK
{
    wxString       capRef;
    SCH_SYMBOL*    cap = nullptr;
    SCH_SHEET_PATH capSheet;
    DECOUPLING_CLAIM claim;
    std::string    source;            ///< "symbol" | "footprint"
    wxString       partRef;
    SCH_SYMBOL*    part = nullptr;    ///< the unit holding the pin (else the part's first unit); null: none
    SCH_SHEET_PATH partSheet;
    SCH_PIN*       pin = nullptr;
    wxString       pinNumber;
    wxString       net;               ///< the pin's net (shown text), "" without a pin
    std::string    how = "part";      ///< "field" | "matched" | "nearest" | "part" (as decoupling.h)
    std::string    problem;
    VECTOR2I       from;              ///< the capacitor's body centre (schematic IU)
    VECTOR2I       to;                ///< the pin, or the part's body centre
};

/// Every link on the schematic, sorted by capacitor reference.
std::vector<SCH_DECOUPLING_LINK> SchDecouplingLinks( int aSch );

/// The links on one sheet of the schematic's canvas: a dashed line from the capacitor to the pin (a
/// ring there) when both are on the sheet shown, a ring on the capacitor when its claim names no part;
/// brighter when either end is selected, red when the link is not what the claim asked. The links
/// are worked out again after edits and board changes (Invalidate()), not on every frame.
class SCH_DECOUPLING_VIEW_ITEM : public EDA_ITEM
{
public:
    SCH_DECOUPLING_VIEW_ITEM( int aSch, const SCH_SHEET_PATH* aSheet );

    const BOX2I      ViewBBox() const override;
    void             ViewDraw( int aLayer, KIGFX::VIEW* aView ) const override;
    std::vector<int> ViewGetLayers() const override { return { DECOUPLING_LAYER }; }

    bool     HitTest( const VECTOR2I&, int = 0 ) const override { return false; }
    wxString GetClass() const override { return wxT( "SCH_DECOUPLING_VIEW_ITEM" ); }

    /// Items moved, changed or are about to go: the links are worked out again on the next draw.
    void Invalidate() { m_links.reset(); }

#if defined( DEBUG )
    void Show( int, std::ostream& ) const override {}
#endif

private:
    int                                                     m_sch;
    const SCH_SHEET_PATH*                                   m_sheet;
    mutable std::optional<std::vector<SCH_DECOUPLING_LINK>> m_links;
};
} // namespace SHAREDCOPPER

#endif
