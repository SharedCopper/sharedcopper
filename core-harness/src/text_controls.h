/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the controls pcbnew's text dialogs share (text_properties.cpp), for the other dialogs with
 * text controls (dimension_properties.cpp).
 */

#ifndef SHAREDCOPPER_TEXT_CONTROLS_H
#define SHAREDCOPPER_TEXT_CONTROLS_H

#include <gr_text.h>
#include <layer_ids.h>

#include <nlohmann/json_fwd.hpp>

#include <string>

class BOARD;
class EDA_TEXT;

namespace SHAREDCOPPER::TEXT_CONTROLS
{
/// The layers a layer choice lists: the board's, and the item's own if not enabled (ShowNonActivatedLayers())
nlohmann::json LayersFor( BOARD* aBoard, PCB_LAYER_ID aItemLayer );

/// The font choice of @a aText (null: a font that is not found)
nlohmann::json FontControl( const EDA_TEXT& aText );

/// FONT_CHOICE::GetFontSelection() onto @a aText with the controls' "font", "bold" and "italic", if a font is
/// chosen (HaveFontSelection())
void ApplyFont( EDA_TEXT& aText, const nlohmann::json& aControls );

/// A length control @a aKey (nm), or false with "<aLabel>: enter a length."
bool LengthOf( const nlohmann::json& aControls, const char* aKey, int& aOut, std::string& aError, const char* aLabel );

/// The "layer" control: a layer of the board (or @a aCurrent), or false with the error
bool LayerOf( BOARD* aBoard, const nlohmann::json& aControls, PCB_LAYER_ID aCurrent, PCB_LAYER_ID& aOut,
              std::string& aError );

/// "left", "center", "right" (or "" for indeterminate)
const char* HAlignId( GR_TEXT_H_ALIGN_T aAlign );
} // namespace SHAREDCOPPER::TEXT_CONTROLS

#endif
