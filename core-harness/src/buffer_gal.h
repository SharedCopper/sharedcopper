/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper buffer GAL: KiCad's CAIRO_GAL_BASE with the buffer handling of CAIRO_GAL
 * (common/gal/cairo/cairo_gal.cpp) minus the wxWindow. It renders into a cairo image surface it
 * owns and converts each composited frame to straight RGBA for a browser canvas. Shared by the board
 * viewer (viewer.h) and the schematic viewer (sch_viewer.h).
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#ifndef SHAREDCOPPER_BUFFER_GAL_H
#define SHAREDCOPPER_BUFFER_GAL_H

#include <gal/cairo/cairo_compositor.h>
#include <gal/cairo/cairo_gal.h>

#include <cstdint>
#include <memory>
#include <vector>

namespace SHAREDCOPPER
{

class CAIRO_BUFFER_GAL : public KIGFX::CAIRO_GAL_BASE
{
public:
    CAIRO_BUFFER_GAL( KIGFX::GAL_DISPLAY_OPTIONS& aOptions, int aWidth, int aHeight );
    ~CAIRO_BUFFER_GAL() override;

    void BeginDrawing() override;
    void EndDrawing() override;
    void ResizeScreen( int aWidth, int aHeight ) override;
    int  BeginGroup() override;
    void EndGroup() override;
    void SetTarget( KIGFX::RENDER_TARGET aTarget ) override;
    KIGFX::RENDER_TARGET GetTarget() const override { return m_currentTarget; }
    void ClearTarget( KIGFX::RENDER_TARGET aTarget ) override;
    void StartDiffLayer() override;
    void EndDiffLayer() override;
    void StartNegativesLayer() override;
    void EndNegativesLayer() override;

    void SetAntialiasing( KIGFX::GAL_ANTIALIASING_MODE aMode );

    /// The last frame: RGBA8, straight alpha, width*height*4 bytes, rows top to bottom.
    const uint8_t* Rgba() const { return m_rgba.data(); }
    double         CompositeMs() const { return m_compositeMs; }
    double         ConvertMs() const { return m_convertMs; }

private:
    void allocate();
    void initSurface();
    void deinitSurface();
    void setCompositor();
    void toRgba();

    std::vector<uint8_t>                     m_pixels;
    std::vector<uint8_t>                     m_rgba;
    int                                      m_stride = 0;
    bool                                     m_isInitialized = false;
    bool                                     m_drawing = false;
    bool                                     m_validCompositor = false;
    std::unique_ptr<KIGFX::CAIRO_COMPOSITOR> m_compositor;
    unsigned int                             m_mainBuffer = 0;
    unsigned int                             m_overlayBuffer = 0;
    unsigned int                             m_tempBuffer = 0;
    KIGFX::RENDER_TARGET                     m_currentTarget = KIGFX::TARGET_NONCACHED;
    double                                   m_compositeMs = 0;
    double                                   m_convertMs = 0;
};

} // namespace SHAREDCOPPER

#endif
