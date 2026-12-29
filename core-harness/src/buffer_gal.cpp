/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper buffer GAL (see buffer_gal.h): CAIRO_GAL's buffer and compositor handling
 * (common/gal/cairo/cairo_gal.cpp) without the wxWindow.
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "buffer_gal.h"

#include <algorithm>
#include <chrono>

using namespace KIGFX;

namespace
{
using CLOCK = std::chrono::steady_clock;

double msSince( CLOCK::time_point aStart )
{
    return std::chrono::duration<double, std::milli>( CLOCK::now() - aStart ).count();
}
} // namespace


namespace SHAREDCOPPER
{

CAIRO_BUFFER_GAL::CAIRO_BUFFER_GAL( GAL_DISPLAY_OPTIONS& aOptions, int aWidth, int aHeight ) :
        CAIRO_GAL_BASE( aOptions )
{
    m_screenSize = VECTOR2I( aWidth, aHeight );
    allocate();
}


CAIRO_BUFFER_GAL::~CAIRO_BUFFER_GAL()
{
    deinitSurface();
    m_compositor.reset();
}


void CAIRO_BUFFER_GAL::BeginDrawing()
{
    initSurface();
    CAIRO_GAL_BASE::BeginDrawing();

    if( !m_validCompositor )
        setCompositor();

    m_compositor->SetMainContext( m_context );
    m_compositor->SetBuffer( m_mainBuffer );
    m_drawing = true;
}


void CAIRO_BUFFER_GAL::EndDrawing()
{
    CAIRO_GAL_BASE::EndDrawing();

    auto start = CLOCK::now();
    m_compositor->DrawBuffer( m_mainBuffer );
    m_compositor->DrawBuffer( m_overlayBuffer );
    cairo_surface_flush( m_surface );
    m_compositeMs = msSince( start );

    start = CLOCK::now();
    toRgba();
    m_convertMs = msSince( start );

    m_drawing = false;
    deinitSurface();
}


void CAIRO_BUFFER_GAL::ResizeScreen( int aWidth, int aHeight )
{
    deinitSurface();
    CAIRO_GAL_BASE::ResizeScreen( aWidth, aHeight );
    allocate();

    if( m_validCompositor )
        m_compositor->Resize( aWidth, aHeight );

    m_validCompositor = false;
}


int CAIRO_BUFFER_GAL::BeginGroup()
{
    initSurface();
    return CAIRO_GAL_BASE::BeginGroup();
}


void CAIRO_BUFFER_GAL::EndGroup()
{
    CAIRO_GAL_BASE::EndGroup();

    // CAIRO_GAL ends its surface here; inside a frame that would end the frame's context
    if( !m_drawing )
        deinitSurface();
}


void CAIRO_BUFFER_GAL::SetTarget( RENDER_TARGET aTarget )
{
    // No compositor yet: groups are being recached outside a frame
    if( !m_validCompositor )
        return;

    if( m_isInitialized )
        storePath();

    switch( aTarget )
    {
    default:
    case TARGET_CACHED:
    case TARGET_NONCACHED: m_compositor->SetBuffer( m_mainBuffer ); break;
    case TARGET_OVERLAY: m_compositor->SetBuffer( m_overlayBuffer ); break;
    case TARGET_TEMP: m_compositor->SetBuffer( m_tempBuffer ); break;
    }

    m_currentTarget = aTarget;
}


void CAIRO_BUFFER_GAL::ClearTarget( RENDER_TARGET aTarget )
{
    unsigned int current = m_compositor->GetBuffer();

    switch( aTarget )
    {
    default:
    case TARGET_CACHED:
    case TARGET_NONCACHED: m_compositor->SetBuffer( m_mainBuffer ); break;
    case TARGET_OVERLAY: m_compositor->SetBuffer( m_overlayBuffer ); break;
    case TARGET_TEMP: m_compositor->SetBuffer( m_tempBuffer ); break;
    }

    m_compositor->ClearBuffer( COLOR4D::BLACK );
    m_compositor->SetBuffer( current );
}


// (CAIRO_GAL's; the Gerber viewer's layers that cancel out, and those that take away what's drawn on them)
void CAIRO_BUFFER_GAL::StartDiffLayer()
{
    SetTarget( TARGET_TEMP );
    ClearTarget( TARGET_TEMP );
}


void CAIRO_BUFFER_GAL::EndDiffLayer()
{
    m_compositor->DrawBuffer( m_tempBuffer, m_mainBuffer, CAIRO_OPERATOR_DIFFERENCE );
}


void CAIRO_BUFFER_GAL::StartNegativesLayer()
{
    SetTarget( TARGET_TEMP );
    ClearTarget( TARGET_TEMP );
}


void CAIRO_BUFFER_GAL::EndNegativesLayer()
{
    m_compositor->DrawBuffer( m_tempBuffer, m_mainBuffer, CAIRO_OPERATOR_OVER );
}


void CAIRO_BUFFER_GAL::SetAntialiasing( GAL_ANTIALIASING_MODE aMode )
{
    m_options.antialiasing_mode = aMode;

    if( m_validCompositor )
        m_compositor->SetAntialiasingMode( aMode );

    m_validCompositor = false;
}


void CAIRO_BUFFER_GAL::allocate()
{
    m_stride = cairo_format_stride_for_width( GAL_FORMAT, m_screenSize.x );
    m_pixels.assign( static_cast<size_t>( m_stride ) * m_screenSize.y, 0 );
    m_rgba.assign( static_cast<size_t>( m_screenSize.x ) * m_screenSize.y * 4, 0 );
}


void CAIRO_BUFFER_GAL::initSurface()
{
    if( m_isInitialized )
        return;

    m_surface = cairo_image_surface_create_for_data( m_pixels.data(), GAL_FORMAT, m_screenSize.x, m_screenSize.y,
                                                     m_stride );
    m_context = cairo_create( m_surface );
    m_currentContext = m_context;
    m_isInitialized = true;
}


void CAIRO_BUFFER_GAL::deinitSurface()
{
    if( !m_isInitialized )
        return;

    cairo_destroy( m_context );
    m_context = nullptr;
    cairo_surface_destroy( m_surface );
    m_surface = nullptr;
    m_isInitialized = false;
}


void CAIRO_BUFFER_GAL::setCompositor()
{
    m_compositor = std::make_unique<CAIRO_COMPOSITOR>( &m_currentContext );
    m_compositor->Resize( m_screenSize.x, m_screenSize.y );
    m_compositor->SetAntialiasingMode( m_options.antialiasing_mode );

    m_mainBuffer = m_compositor->CreateBuffer();
    m_overlayBuffer = m_compositor->CreateBuffer();
    m_tempBuffer = m_compositor->CreateBuffer();
    m_validCompositor = true;
}


/// Cairo ARGB32 is premultiplied, native-endian (B,G,R,A bytes on wasm32 and x86); ImageData wants
/// straight R,G,B,A.
void CAIRO_BUFFER_GAL::toRgba()
{
    const int w = m_screenSize.x;
    const int h = m_screenSize.y;
    uint8_t*  dst = m_rgba.data();

    for( int y = 0; y < h; ++y )
    {
        const uint8_t* src = m_pixels.data() + static_cast<size_t>( y ) * m_stride;

        for( int x = 0; x < w; ++x, src += 4, dst += 4 )
        {
            const uint8_t a = src[3];

            if( a == 255 || a == 0 )
            {
                dst[0] = src[2];
                dst[1] = src[1];
                dst[2] = src[0];
            }
            else
            {
                dst[0] = static_cast<uint8_t>( std::min( 255, src[2] * 255 / a ) );
                dst[1] = static_cast<uint8_t>( std::min( 255, src[1] * 255 / a ) );
                dst[2] = static_cast<uint8_t>( std::min( 255, src[0] * 255 / a ) );
            }

            dst[3] = a;
        }
    }
}

} // namespace SHAREDCOPPER
