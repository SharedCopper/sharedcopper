/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper autorouting: what a board's constraints (Board Setup, net classes, custom rules) ask of tracks, vias,
 * and pads, for a router that reads no KiCad rules. KiCad's DRC engine answers for a track or a via of each net, put
 * inside and outside the areas the rules name; nothing here reads a rule's condition for itself, but for which nets
 * and areas it can tell apart.
 */

#ifndef SHAREDCOPPER_AUTOROUTE_CUSTOM_H
#define SHAREDCOPPER_AUTOROUTE_CUSTOM_H

#include "autoroute_design.h"

#include <drc/drc_rule.h>

#include <array>
#include <functional>
#include <map>
#include <memory>
#include <optional>

class PCB_BARCODE;
class PCB_TRACK;
class PCB_VIA;

namespace SHAREDCOPPER
{
/// The custom rules as text, "" without any.
std::string CustomRulesText( const BOARD* aBoard );

/// Why the custom rules cannot be read, naming the rule: @a aText is theirs, @a aLine where KiCad's parser stopped.
std::string CustomRulesError( const std::string& aText, const wxString& aProblem, int aLine );

/// Whether a custom rule gave this (and is checked).
bool IsCustomRule( const DRC_CONSTRAINT& aConstraint );

/// Distances a pad asks for otherwise than its net does (nm).
struct PAD_GAPS
{
    std::optional<int> clearance;
    std::optional<int> tracks; ///< from tracks, where that is not the same
    std::optional<int> holes;  ///< from vias' holes
};

class CUSTOM_LIMITS
{
public:
    /// @a aNote takes each rule that the router does not keep to, or not everywhere, and why.
    CUSTOM_LIMITS( const ROUTER_DESIGN& aDesign, const std::string& aRules,
                   std::function<void( const std::string& )> aNote );
    ~CUSTOM_LIMITS();

    /// {"leastClearance", "edgeClearance", "edges", "holeClearance", "holeToHole", "leastSpokes"?, "leastVia"}
    void AddLimits( nlohmann::json& aOut );

    /// {"gaps", "widths", "noTracks", "noVias"}, and rule areas from rules that allow no tracks or vias in an area
    void AddNetRules( nlohmann::json& aOut );

    /// Notes for the kinds of rules a router has nothing for.
    void NoteNotKept();

    PAD_GAPS PadGaps( const PAD* aPad );

    /// How far copper stays from the hole of @a aPad.
    int HoleClearance( const PAD* aPad );

    /// How far tracks and vias stay from a barcode: KiCad's 1 mm, unless a rule says otherwise.
    std::pair<int, int> BarcodeGaps( const PCB_BARCODE* aBarcode );

    /// How narrow the tracks of @a aNet may get, no less than @a aLeast and the board's minimum: what a custom rule says
    /// for the layer that asks for most.
    int NarrowestWidth( const NETINFO_ITEM* aNet, int aLeast );

    /// The custom rules that are checked.
    size_t RuleCount() const { return m_rules.size(); }

    int EdgeClearance() const { return m_edge; }

    /// How far the tracks of @a aNet stay from the board's edge, if not as far as others.
    std::optional<int> OwnEdgeClearance( const NETINFO_ITEM* aNet ) const;

    /// The most of those, if any net has one.
    std::optional<int> MostOwnEdgeClearance() const;

    int HoleClearance() const { return m_hole; }

private:
    /// Nets that no rule tells apart.
    struct GROUP
    {
        std::vector<NETINFO_ITEM*> nets;
        int                        clearance;
        int                        width;
    };

    /// An area that rules name, and a place in it.
    struct AREA
    {
        const ZONE* zone;
        std::string name;
        VECTOR2I    at;
        double      size;
    };

    void group();
    void findAreas();
    bool has( DRC_CONSTRAINT_T aType ) const;
    bool names( DRC_CONSTRAINT_T aType, const wxString& aWhat ) const;

    PCB_TRACK* track( int aWhich, const NETINFO_ITEM* aNet, const VECTOR2I& aAt, PCB_LAYER_ID aLayer );
    PCB_VIA*   via( int aWhich, const NETINFO_ITEM* aNet, const VECTOR2I& aAt );

    int clearance( const BOARD_ITEM* aA, const BOARD_ITEM* aB, PCB_LAYER_ID aLayer, int aUsual );

    /// Between two tracks, a track and a via, and anything else, of two nets at two places.
    std::array<int, 3> between( const NETINFO_ITEM* aNet, const NETINFO_ITEM* aOther, const VECTOR2I& aAt,
                                const VECTOR2I& aOtherAt, PCB_LAYER_ID aLayer, int aUsual );

    /// Two nets of two groups that are not a pair (their gap is the pair's own).
    std::optional<std::pair<NETINFO_ITEM*, NETINFO_ITEM*>> twoOf( const GROUP& aGroup, const GROUP& aOther ) const;

    nlohmann::json namesOf( const std::vector<size_t>& aGroups ) const;

    void addEdges( nlohmann::json& aOut );
    void addGaps( nlohmann::json& aOut );
    void addWidths( nlohmann::json& aOut );
    void addDisallowed( nlohmann::json& aOut );
    int  forAll( DRC_CONSTRAINT_T aType, int aUsual, const char* aWhat,
                 const std::function<std::vector<DRC_CONSTRAINT>( const NETINFO_ITEM* )>& aAsk );

    const ROUTER_DESIGN&                      m_design;
    std::function<void( const std::string& )> m_note;
    std::vector<std::shared_ptr<DRC_RULE>>    m_rules; ///< those that are checked
    std::vector<GROUP>                        m_groups;
    std::vector<AREA>                         m_areas;
    std::vector<std::unique_ptr<PCB_TRACK>>   m_tracks;
    std::vector<std::unique_ptr<PCB_VIA>>     m_vias;
    VECTOR2I                                  m_outside; ///< in no area
    bool                                      m_padsDiffer = false;
    int                                       m_edge = 0;
    std::map<int, int>                        m_ownEdges; ///< tracks' distance, by net code
    int                                       m_hole = 0;
};
} // namespace SHAREDCOPPER

#endif
