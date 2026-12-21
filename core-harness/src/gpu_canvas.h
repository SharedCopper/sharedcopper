/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper GPU canvas: KiCad's GAL_MODERN drawing on the browser's WebGPU, in the core Worker
 * (placement A of docs/design/webgpu-rhi.md). It plays the part of EDA_DRAW_PANEL_GAL's RHI path
 * (common/draw_panel_gal.cpp: SwitchBackend, DoRePaint, ResizeGal) without the wx window: the
 * render thread runs inline (RENDER_THREAD::StartInline) and each frame ends with one step of its
 * loop, which presents into the OffscreenCanvas the page registered (RhiCreateWebGpuDevice()).
 */

#ifndef SHAREDCOPPER_GPU_CANVAS_H
#define SHAREDCOPPER_GPU_CANVAS_H

#include <gal/color4d.h>
#include <gal/gal_display_options.h>

#include <memory>
#include <string>

namespace KIGFX
{
class GAL;
class GAL_MODERN;
class VIEW;
} // namespace KIGFX

namespace SHAREDCOPPER
{

class GPU_CANVAS
{
public:
    /**
     * @param aCanvasKey the canvas's key in Module.sharedCopperGpu.canvases.
     * @param aSchematic draw for a schematic: the wire line pipeline and outline glyphs, as an eeschema
     *                   frame's canvas (DetermineLinePipelineKind); else a board's tracks and bitmap glyphs.
     * @return nullptr, with the reason in @a aError, when there is no WebGPU device or it cannot draw.
     */
    static std::unique_ptr<GPU_CANVAS> Create( KIGFX::GAL_DISPLAY_OPTIONS& aOptions, int aWidth, int aHeight,
                                               int aCanvasKey, std::string& aError, bool aSchematic = false );

    ~GPU_CANVAS();

    KIGFX::GAL* Gal();

    void Resize( int aWidth, int aHeight );

    /**
     * Draw and present a frame if the view changed (or always, with @a aForce), as DoRePaint does for
     * the RHI canvas: a camera-only change reuses the retained scene.
     *
     * @return true if a frame was submitted.
     */
    bool Render( KIGFX::VIEW& aView, const KIGFX::COLOR4D& aBackground, const KIGFX::COLOR4D& aGrid,
                 const KIGFX::COLOR4D& aCursor, bool aForce );

    /** Draw the GAL's grid and axes behind the view, as KiCad's canvas does (off: the page draws its grid). */
    void SetDrawGrid( bool aOn ) { m_drawGrid = aOn; }

    /** The device was lost: nothing more is drawn and the host should fall back. */
    bool IsLost() const;

    std::string DeviceName() const;

    double UpdateMs() const { return m_updateMs; }
    double DrawMs() const { return m_drawMs; }      ///< view traversal and GAL calls
    double SubmitMs() const { return m_submitMs; }  ///< render loop step: uploads, passes, present
    bool   LastWasCameraOnly() const { return m_cameraOnly; }

private:
    GPU_CANVAS() = default;

    struct IMPL;
    std::unique_ptr<IMPL> m_impl;

    double m_updateMs = 0;
    double m_drawMs = 0;
    double m_submitMs = 0;
    bool   m_cameraOnly = false;
    bool   m_drawGrid = false;
};

} // namespace SHAREDCOPPER

#endif
