/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper GPU canvas (see gpu_canvas.h). The frame logic follows EDA_DRAW_PANEL_GAL::DoRePaint,
 * submitCachedScene and ResizeGal in common/draw_panel_gal.cpp, for the RHI canvas only.
 */

#include "gpu_canvas.h"

#include <gal/gal_modern.h>
#include <gal/graphics_abstraction_layer.h>
#include <view/view.h>

#ifdef __EMSCRIPTEN__
#include <rhi/frame_mailbox.h>
#include <rhi/frame_packet.h>
#include <rhi/render_thread.h>
#include <rhi/rhi_device_proxy.h>
#include <rhi/rhi_surface.h>
#include <rhi/rhi_webgpu_device.h>
#include <rhi/swapchain_controller.h>
#endif

#include <chrono>

using namespace KIGFX;

namespace SHAREDCOPPER
{

namespace
{
using CLOCK = std::chrono::steady_clock;

double msSince( CLOCK::time_point aStart )
{
    return std::chrono::duration<double, std::milli>( CLOCK::now() - aStart ).count();
}
} // namespace


#ifdef __EMSCRIPTEN__

namespace
{
/**
 * The render loop every GPU canvas shares, as GAL_MODERN::AcquireRenderThread() gives desktop canvases
 * one device: inline on this thread, on the WebGPU device the page created. One that lost its device
 * is replaced.
 */
std::shared_ptr<RENDER_THREAD> acquireRenderThread( std::string& aError )
{
    static std::weak_ptr<RENDER_THREAD> s_shared;

    std::shared_ptr<RENDER_THREAD> thread = s_shared.lock();

    if( thread && !thread->IsDeviceLost() )
        return thread;

    if( thread )
        thread->Shutdown();

    thread = std::make_shared<RENDER_THREAD>(
            []()
            {
                return RhiCreateWebGpuDevice();
            } );

    if( !thread->StartInline() )
    {
        aError = "the WebGPU device could not be created or its pipelines failed";
        return nullptr;
    }

    s_shared = thread;
    return thread;
}
} // namespace


struct GPU_CANVAS::IMPL
{
    std::shared_ptr<RENDER_THREAD>        renderThread;
    std::unique_ptr<RHI_DEVICE_PROXY>     proxy;
    std::unique_ptr<GAL_MODERN>           gal;
    std::unique_ptr<FRAME_MAILBOX>        mailbox;
    std::unique_ptr<SWAPCHAIN_CONTROLLER> swapchain;
    RHI_NATIVE_WINDOW_HANDLE              handle;
    GAL_DISPLAY_OPTIONS*                  options = nullptr;
    int                                   width = 0;
    int                                   height = 0;

    /// What the line shader draws (DetermineLinePipelineKind): tracks for boards, wires for schematics
    RHI_LINE_PIPELINE_KIND                lineKind = RHI_LINE_PIPELINE_KIND::PCB_TRACKS;

    // As EDA_DRAW_PANEL_GAL keeps them for the camera fast path and cached frames
    FRAME_DRAW_DESC lastStatic;
    FRAME_DRAW_DESC lastDynamic;
    bool            hasLast = false;
    uint64_t        staticEpoch = 0;
    uint64_t        dynamicEpoch = 0;

    void applyAntialiasing( FRAME_DRAW_DESC& aDesc ) const
    {
        // Fast relies on the shaders' analytic edge coverage, High Quality supersamples the layer FBOs
        aDesc.supersampleFactor = options->antialiasing_mode == GAL_ANTIALIASING_MODE::AA_HIGHQUALITY ? 2u : 1u;
    }

    void submitCachedScene()
    {
        auto packet = std::make_unique<FRAME_PACKET>();

        packet->drawDesc = lastStatic;
        packet->drawDesc.reuseStaticFBO = true;
        gal->PopulateCameraUBOs( packet->drawDesc );
        gal->PopulateCursorUBO( packet->drawDesc );

        packet->staticDrawDesc = lastStatic;
        packet->dynamicDrawDesc = lastDynamic;
        packet->staticChanged = true;
        packet->dynamicChanged = true;
        packet->staticEpoch = staticEpoch;
        packet->dynamicEpoch = dynamicEpoch;
        mailbox->Submit( std::move( packet ) );
    }

    void submitCameraOnly()
    {
        if( gal->SyncScene() )
        {
            FRAME_DRAW_DESC patched = gal->GetStaticDrawDesc();
            patched.linePipelineKind = lastStatic.linePipelineKind;
            patched.supersampleFactor = lastStatic.supersampleFactor;
            lastStatic = patched;
            staticEpoch++;
        }

        auto packet = std::make_unique<FRAME_PACKET>();
        packet->drawDesc = lastStatic;
        packet->drawDesc.reuseStaticFBO = false;
        packet->drawDesc.linePipelineKind = lineKind;
        applyAntialiasing( packet->drawDesc );

        gal->PopulateCameraUBOs( packet->drawDesc );
        gal->PopulateCursorUBO( packet->drawDesc );

        packet->staticDrawDesc = lastStatic;
        packet->dynamicDrawDesc = lastDynamic;
        packet->staticDrawDesc.reuseStaticFBO = false;
        packet->dynamicDrawDesc.reuseDynamicFBO = false;
        gal->PopulateCameraUBOs( packet->staticDrawDesc );
        gal->PopulateCameraUBOs( packet->dynamicDrawDesc );

        packet->staticChanged = true;
        packet->dynamicChanged = true;
        packet->staticEpoch = staticEpoch;
        packet->dynamicEpoch = dynamicEpoch;

        // A following cached frame reuses these, which must not keep the old view
        lastStatic.frameUBO = packet->staticDrawDesc.frameUBO;
        lastStatic.gridUBO = packet->staticDrawDesc.gridUBO;
        lastStatic.cursorUBO = packet->staticDrawDesc.cursorUBO;
        lastDynamic.frameUBO = packet->dynamicDrawDesc.frameUBO;
        lastDynamic.gridUBO = packet->dynamicDrawDesc.gridUBO;
        lastDynamic.cursorUBO = packet->dynamicDrawDesc.cursorUBO;

        mailbox->Submit( std::move( packet ) );
    }

    void submitFull()
    {
        auto packet = std::make_unique<FRAME_PACKET>();

        packet->drawDesc = gal->GetDrawDesc();
        packet->drawDesc.linePipelineKind = lineKind;
        applyAntialiasing( packet->drawDesc );
        gal->PopulateCursorUBO( packet->drawDesc );

        packet->staticDrawDesc = gal->GetStaticDrawDesc();
        packet->dynamicDrawDesc = gal->GetDynamicDrawDesc();
        packet->staticDrawDesc.linePipelineKind = lineKind;
        packet->dynamicDrawDesc.linePipelineKind = lineKind;
        packet->staticDrawDesc.supersampleFactor = packet->drawDesc.supersampleFactor;
        packet->dynamicDrawDesc.supersampleFactor = packet->drawDesc.supersampleFactor;

        packet->staticChanged = gal->TakeStaticChanged();
        packet->dynamicChanged = true;

        if( packet->staticChanged )
            staticEpoch++;

        dynamicEpoch++;
        packet->staticEpoch = staticEpoch;
        packet->dynamicEpoch = dynamicEpoch;

        lastStatic = packet->staticDrawDesc;
        lastDynamic = packet->dynamicDrawDesc;
        hasLast = true;

        mailbox->Submit( std::move( packet ) );
    }
};


std::unique_ptr<GPU_CANVAS> GPU_CANVAS::Create( GAL_DISPLAY_OPTIONS& aOptions, int aWidth, int aHeight,
                                                int aCanvasKey, std::string& aError, bool aSchematic )
{
    if( aWidth <= 0 || aHeight <= 0 || aCanvasKey <= 0 )
    {
        aError = "bad canvas size or key";
        return nullptr;
    }

    std::unique_ptr<GPU_CANVAS> canvas( new GPU_CANVAS() );
    canvas->m_impl = std::make_unique<IMPL>();
    IMPL& impl = *canvas->m_impl;

    impl.renderThread = acquireRenderThread( aError );

    if( !impl.renderThread )
        return nullptr;

    impl.options = &aOptions;
    impl.lineKind = aSchematic ? RHI_LINE_PIPELINE_KIND::SCH_WIRES : RHI_LINE_PIPELINE_KIND::PCB_TRACKS;
    impl.width = aWidth;
    impl.height = aHeight;

    // The render thread owns the device, so the GAL reaches it only through the proxy
    impl.proxy = std::make_unique<RHI_DEVICE_PROXY>( *impl.renderThread );
    impl.gal = std::make_unique<GAL_MODERN>( aOptions, *impl.proxy );
    impl.gal->SetRenderThread( impl.renderThread.get() );
    impl.gal->SetPersistentTargets( true );

    // Only the track shader draws the glyphs of the font atlas
    impl.gal->SetBitmapGlyphs( impl.lineKind == RHI_LINE_PIPELINE_KIND::PCB_TRACKS );
    impl.gal->SetDpiScale( 1.0f );
    impl.gal->ResizeScreen( aWidth, aHeight );

    const RHI_WINDOW_ID windowId = GAL_MODERN::AllocateWindowId();
    impl.mailbox = std::make_unique<FRAME_MAILBOX>();
    impl.swapchain = std::make_unique<SWAPCHAIN_CONTROLLER>( *impl.renderThread, windowId );
    impl.swapchain->SetFrameMailbox( impl.mailbox.get() );

    impl.handle.nativeHandle = reinterpret_cast<void*>( static_cast<uintptr_t>( aCanvasKey ) );
    impl.handle.displayType = RHI_DISPLAY_TYPE::WEB;

    if( !impl.gal->IsInitialized() )
    {
        aError = "the GPU canvas did not initialise";
        return nullptr;
    }

    return canvas;
}


GPU_CANVAS::~GPU_CANVAS()
{
    if( !m_impl )
        return;

    // As EDA_DRAW_PANEL_GAL::teardownModernRenderInfra: the GAL's buffers go through the proxy, so
    // the GAL goes first, then the window, then the proxy
    if( m_impl->gal )
        m_impl->gal->DestroyBuffers();

    m_impl->gal.reset();

    if( m_impl->swapchain )
        m_impl->swapchain->OnCloseSync();

    m_impl->swapchain.reset();
    m_impl->proxy.reset();

    if( m_impl->renderThread )
        m_impl->renderThread->WaitForFence();

    m_impl->mailbox.reset();
}


GAL* GPU_CANVAS::Gal()
{
    return m_impl->gal.get();
}


void GPU_CANVAS::Resize( int aWidth, int aHeight )
{
    m_impl->width = aWidth;
    m_impl->height = aHeight;
    m_impl->gal->ResizeScreen( aWidth, aHeight );
    m_impl->gal->SetDpiScale( 1.0f );
    m_impl->swapchain->OnResize( static_cast<uint32_t>( aWidth ), static_cast<uint32_t>( aHeight ), 1.0f );
}


bool GPU_CANVAS::IsLost() const
{
    return !m_impl->renderThread || m_impl->renderThread->IsDeviceLost() || !m_impl->renderThread->IsRunning();
}


std::string GPU_CANVAS::DeviceName() const
{
    return "WebGPU";
}


bool GPU_CANVAS::Render( VIEW& aView, const COLOR4D& aBackground, const COLOR4D& aGrid, const COLOR4D& aCursor,
                         bool aForce )
{
    IMPL& impl = *m_impl;

    if( IsLost() )
        return false;

    auto start = CLOCK::now();

    // Retired buffers can go once the render loop has drawn a frame built after them
    impl.gal->ReleaseRetiredBuffers( impl.mailbox->ConsumedBufferGeneration() );

    if( aView.HasPendingItemUpdates() )
        aView.UpdateItems();

    m_updateMs = msSince( start );

    const bool viewDirty = aView.IsDirty();

    if( !aForce && !viewDirty )
        return false;

    auto drawStart = CLOCK::now();

    // A zoom can carry groups across their level of detail
    aView.SyncRetainedScene();

    // Grid items are thinned and sized for the zoom they were made at, so they need a full redraw
    m_cameraOnly = impl.hasLast && viewDirty && aView.IsCameraDirtyOnly() && !impl.gal->HasStaticRebuildPending()
                   && impl.gal->GetGridSources().empty() && !m_drawGrid;

    impl.gal->SetClearColor( aBackground );
    impl.gal->SetGridColor( aGrid );
    impl.gal->SetCursorColor( aCursor );

    if( m_cameraOnly )
    {
        impl.submitCameraOnly();
        aView.MarkClean();
    }
    else
    {
        bool drew = false;

        {
            GAL_DRAWING_CONTEXT ctx( impl.gal.get() );

            if( aView.IsTargetDirty( TARGET_OVERLAY ) && !impl.gal->HasTarget( TARGET_OVERLAY ) )
                aView.MarkDirty();

            if( aForce && !aView.IsDirty() && !impl.hasLast )
                aView.MarkDirty();

            if( aView.IsDirty() )
            {
                // A rebuild the backend asked for itself also redraws the whole non-cached target
                if( impl.gal->HasStaticRebuildPending() )
                {
                    aView.MarkTargetDirty( TARGET_NONCACHED );
                    aView.MarkTargetDirty( TARGET_OVERLAY );
                }

                // The grid is part of the non-cached target
                if( m_drawGrid )
                    aView.MarkTargetDirty( TARGET_NONCACHED );

                aView.ClearTargets();

                if( m_drawGrid )
                    impl.gal->DrawGrid();

                aView.Redraw();
                drew = true;
            }
        }

        if( drew )
            impl.submitFull();
        else if( impl.hasLast )
            impl.submitCachedScene();
    }

    m_drawMs = msSince( drawStart );

    auto submitStart = CLOCK::now();
    impl.swapchain->OnPaint( impl.handle, static_cast<uint32_t>( impl.width ), static_cast<uint32_t>( impl.height ),
                             1.0f );

    // One step of the render loop draws the packet and presents it; the canvas shows it when this
    // task returns to the event loop
    impl.renderThread->RunOnce( true );
    m_submitMs = msSince( submitStart );
    return true;
}

#else // !__EMSCRIPTEN__

struct GPU_CANVAS::IMPL
{
};


std::unique_ptr<GPU_CANVAS> GPU_CANVAS::Create( GAL_DISPLAY_OPTIONS&, int, int, int, std::string& aError, bool )
{
    aError = "the GPU canvas needs WebGPU, which only the WebAssembly build has";
    return nullptr;
}


GPU_CANVAS::~GPU_CANVAS() = default;
GAL* GPU_CANVAS::Gal() { return nullptr; }
void GPU_CANVAS::Resize( int, int ) {}
bool GPU_CANVAS::IsLost() const { return true; }
std::string GPU_CANVAS::DeviceName() const { return {}; }
bool GPU_CANVAS::Render( VIEW&, const COLOR4D&, const COLOR4D&, const COLOR4D&, bool ) { return false; }

#endif

} // namespace SHAREDCOPPER
