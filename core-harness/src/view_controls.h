/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: VIEW_CONTROLS for a view with no window. KiCad's tools read the pointer through the
 * tool manager's view controls (WX_VIEW_CONTROLS in pcbnew); here the web UI reports the pointer
 * (world coordinates) with each call into an interactive tool, and nothing warps or pans.
 */

#ifndef SHAREDCOPPER_VIEW_CONTROLS_H
#define SHAREDCOPPER_VIEW_CONTROLS_H

#include <gal/graphics_abstraction_layer.h>
#include <view/view.h>
#include <view/view_controls.h>

namespace SHAREDCOPPER
{
class WEB_VIEW_CONTROLS : public KIGFX::VIEW_CONTROLS
{
public:
    explicit WEB_VIEW_CONTROLS( KIGFX::VIEW* aView ) :
            VIEW_CONTROLS( aView )
    {
    }

    /// The pointer, in world coordinates (nm), as the UI saw it last.
    void SetMouse( const VECTOR2D& aWorld ) { m_mouse = aWorld; }

    void PinCursorInsideNonAutoscrollArea( bool aWarpMouseCursor ) override {}

    VECTOR2D GetMousePosition( bool aWorldCoordinates = true ) const override
    {
        return aWorldCoordinates ? m_mouse : m_view->ToScreen( m_mouse );
    }

    VECTOR2D GetRawCursorPosition( bool aSnappingEnabled = true ) const override
    {
        return aSnappingEnabled ? m_view->GetGAL()->GetGridPoint( m_mouse ) : m_mouse;
    }

    VECTOR2D GetCursorPosition( bool aEnableSnapping ) const override
    {
        if( m_settings.m_forceCursorPosition )
            return m_settings.m_forcedPosition;

        return GetRawCursorPosition( aEnableSnapping );
    }

    void SetCursorPosition( const VECTOR2D& aPosition, bool aWarpView = true, bool aTriggeredByArrows = false,
                            long aArrowCommand = 0 ) override
    {
        m_mouse = aPosition;
    }

    void SetCrossHairCursorPosition( const VECTOR2D& aPosition, bool aWarpView = true ) override {}

    void WarpMouseCursor( const VECTOR2D& aPosition, bool aWorldCoordinates = false,
                          bool aWarpView = false ) override
    {
        m_mouse = aWorldCoordinates ? aPosition : m_view->ToWorld( aPosition );
    }

    void CenterOnCursor() override {}

private:
    VECTOR2D m_mouse;
};
} // namespace SHAREDCOPPER

#endif
