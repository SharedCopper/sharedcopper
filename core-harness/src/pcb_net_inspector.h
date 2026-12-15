/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's net inspector (PCB_NET_INSPECTOR_PANEL) without a frame (M11 f2).
 *
 * The figures are the panel's calculateNets(): the board's connectivity items (tracks, arcs, vias, pads) by
 * net, LENGTH_DELAY_CALCULATION::CalculateLengthDetails() on each net with the panel's path optimisations,
 * and the ratsnest's airline length as the unrouted length. calculateNets() is a private member of the wx
 * panel, so its sequence is copied here. Every net a board item uses is listed (the board file keeps no
 * other); the page applies the panel's filters (nets with no pads, unconnected-(...) nets, the filter text).
 *
 * Rename and Delete are the panel's onRenameSelectedNet() and onDeleteSelectedNet() through a capturing
 * commit: nets are carried by name in each item's state, so each is one op group changing every item on the
 * net, and undo restores them (KiCad's panel changes the board without a commit).
 */

#ifndef SHAREDCOPPER_PCB_NET_INSPECTOR_H
#define SHAREDCOPPER_PCB_NET_INSPECTOR_H

#include <string>

namespace SHAREDCOPPER
{
/// {"ok", "copperLayers", "nets": [{"name", "code" (this copy's net code, for its highlight), "netclass", "pads", "vias", "viaLength", "trackLength" (on the
/// board's copper, "Routed Length"), "dieLength", "totalLength", "unrouted", "layers": {layer name: length}}]}
/// (lengths in nm), sorted by name.
std::string PcbNetInspector( int aBoard );

/// Rename Net: {"net" (its full name), "name" (the new short name, unescaped, as the dialog takes it; the
/// net's hierarchical path is kept)} -> {"ok", "ops", "name" (the new full name)}; {"ok": false, "error"}
/// for an empty name, CR or LF, or a name in use, with KiCad's messages.
std::string PcbNetRename( int aBoard, const std::string& aJson );

/// Delete Net: {"net"} -> {"ok", "ops", "items" (how many items now have no net)}.
std::string PcbNetDelete( int aBoard, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
