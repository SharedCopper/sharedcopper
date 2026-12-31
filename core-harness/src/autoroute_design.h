/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper autorouting: the design a router gets (a Specctra DSN), as the rules beside it need to know it, and
 * helpers they share (autoroute_rules.cpp, autoroute_custom.cpp, autoroute_shapes.cpp).
 */

#ifndef SHAREDCOPPER_AUTOROUTE_DESIGN_H
#define SHAREDCOPPER_AUTOROUTE_DESIGN_H

#include <board.h>
#include <geometry/shape_line_chain.h>
#include <geometry/shape_poly_set.h>
#include <layer_ids.h>
#include <lset.h>
#include <netinfo.h>
#include <pad.h>

#include <nlohmann/json.hpp>

#include <map>
#include <set>
#include <string>
#include <vector>

class DRC_ENGINE;

namespace SHAREDCOPPER
{
/// How far copper stays from what it may not touch and that asks for no distance (nm).
constexpr int APART = 1000;

std::string DsnUtf8( const wxString& aStr );

/// Internal units as mm.
double DsnMm( double aIu );

/// A net's name as the Specctra export writes it (sanitizeForDSNString()).
std::string DsnName( const NETINFO_ITEM* aNet );

/// [[x, y], ...] in mm, the board's axes (y down).
nlohmann::json DsnPoints( const std::vector<VECTOR2I>& aPoints );

/// The rule areas of the board, those in footprints too.
std::vector<const ZONE*> RuleAreas( const BOARD* aBoard );

/// What a DSN design has of its board.
struct ROUTER_DESIGN
{
    ROUTER_DESIGN( BOARD* aBoard, DRC_ENGINE* aEngine, const std::string& aDsn, const std::set<int>& aLeftOut );

    /// The net, if it is one of the design's (those with pins), else null.
    const NETINFO_ITEM* Net( int aNetCode ) const;

    /// A net of the design that is to be routed.
    bool IsRouted( const NETINFO_ITEM* aNet ) const;

    /// The clearance of the net's class, no less than the board's (a net that is not one: the default class's).
    int Clearance( const NETINFO_ITEM* aNet ) const;

    /// The track width of the net's class, no less than the board's.
    int Width( const NETINFO_ITEM* aNet ) const;

    /// The names of the copper layers in @a aLayers, front to back.
    nlohmann::json LayerNames( const LSET& aLayers ) const;

    /// Whether @a aPoint is on the edge the design has (its outline: cutouts are not).
    bool OnBoundary( const VECTOR2I& aPoint ) const;

    BOARD*                        board;
    DRC_ENGINE*                   engine;
    std::vector<PCB_LAYER_ID>     layers; ///< its copper layers, front to back
    LSET                          copper;
    std::set<std::string>         parts; ///< the references of its parts
    std::vector<SHAPE_LINE_CHAIN> boundary;
    BOX2I                         box; ///< around the boundary

private:
    std::map<int, const NETINFO_ITEM*> m_nets;
    const std::set<int>&               m_leftOut;
};
} // namespace SHAREDCOPPER

#endif
