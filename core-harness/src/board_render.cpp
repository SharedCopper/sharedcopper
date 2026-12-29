/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a picture of a board, traced by KiCad's raytracer (board_render.h).
 */

#include "board_render.h"
#include "board_scene.h"
#include "harness.h"

#include <3d_canvas/board_adapter.h>
#include <3d_rendering/raytracing/render_3d_raytrace_ram.h>
#include <3d_rendering/track_ball.h>
#include <3d_viewer/eda_3d_viewer_settings.h>
#include <board.h>
#include <footprint.h>
#include <plugins/3dapi/c3dmodel.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <map>
#include <memory>

using json = nlohmann::json;

namespace
{

/// A model the page gave
struct MODEL
{
    S3DMODEL                               model{};
    std::vector<SMATERIAL>                 materials;
    std::vector<SMESH>                     meshes;
    std::vector<std::vector<SFVEC3F>>      vectors;
    std::vector<std::vector<unsigned int>> indices;
};


SFVEC3F vector3( const json& aValue )
{
    return SFVEC3F( aValue.at( 0 ).get<float>(), aValue.at( 1 ).get<float>(), aValue.at( 2 ).get<float>() );
}


/// The page's camera: any opening angle, where CAMERA has one of 45 degrees, and set at once
class VIEW_CAMERA : public TRACK_BALL
{
public:
    VIEW_CAMERA() : TRACK_BALL( 2 * RANGE_SCALE_3D ) {}

    void Look( const glm::mat4& aRotation, const SFVEC3F& aTarget, float aDistance, float aTangent )
    {
        const bool  ortho = m_projectionType == PROJECTION_TYPE::ORTHO;
        const float ratio = float( m_windowSize.x ) / float( m_windowSize.y );

        m_zoom = m_zoom_t0 = m_zoom_t1 = 1.0f;
        m_camera_pos = m_camera_pos_init = m_camera_pos_t0 = m_camera_pos_t1 = SFVEC3F( 0.0f, 0.0f, -aDistance );
        m_lookat_pos = m_lookat_pos_t0 = m_lookat_pos_t1 = aTarget;
        m_rotationMatrix = aRotation;
        m_rotationMatrixAux = glm::mat4( 1.0f );
        m_rotate_aux = m_rotate_aux_t0 = m_rotate_aux_t1 = SFVEC3F( 0.0f );
        updateViewMatrix();

        CAMERA_FRUSTUM& f = m_frustum;
        f.ratio = ratio;
        f.tang = aTangent;
        f.angle = glm::degrees( 2.0f * std::atan( aTangent ) );
        f.farD = aDistance + 8 * RANGE_SCALE_3D;
        // (parallel rays start well before the board)
        f.nearD = ortho ? -f.farD : std::min( 0.1f, aDistance * 0.05f );

        const float halfNear = aTangent * ( ortho ? aDistance : f.nearD );
        const float halfFar = aTangent * ( ortho ? aDistance : f.farD );
        f.nh = 2 * halfNear;
        f.nw = f.nh * ratio;
        f.fh = 2 * halfFar;
        f.fw = f.fh * ratio;

        m_projectionMatrix =
                ortho ? glm::ortho( -halfNear * ratio, halfNear * ratio, -halfNear, halfNear, f.nearD, f.farD )
                      : glm::perspective( 2.0f * std::atan( aTangent ), ratio, f.nearD, f.farD );
        m_projectionMatrixInv = glm::inverse( m_projectionMatrix );
        m_focalLen = SFVEC2F( 1.0f / ( ratio * aTangent ), 1.0f / aTangent );
        updateFrustum();
        m_parametersChanged = true;
    }
};


class TRACER : public RENDER_3D_RAYTRACE_RAM
{
public:
    using RENDER_3D_RAYTRACE_RAM::RENDER_3D_RAYTRACE_RAM;

    /// The tracing itself, without what follows it
    double Traced() const
    {
        if( m_renderState != RT_RENDER_STATE_TRACING )
            return m_renderState == RT_RENDER_STATE_MAX ? 0.0 : 1.0;

        return m_blockPositions.empty() ? 0.0 : double( m_blockRenderProgressCount ) / m_blockPositions.size();
    }

    bool Finished() const { return m_renderState == RT_RENDER_STATE_FINISH; }

    /// Where the buffer is in the window
    int OffsetX() const { return int( m_xoffset ); }
    int OffsetY() const { return int( m_yoffset ); }
};


/// What the raytracer may leave out at each edge of its window, in pixels
constexpr int BORDER = 32;


class RENDER
{
public:
    RENDER( int aHandle, BOARD* aBoard, const json& aOpts );

    void Step();
    bool Done() const { return m_Loaded && m_tracer.Finished(); }

    /// (shading goes on for a while after the last ray)
    double Progress() const { return Done() ? 1.0 : m_Loaded ? 0.03 + 0.92 * m_tracer.Traced() : 0.0; }

    std::vector<uint8_t> Image( int aEvery, int* aWidth, int* aHeight );

    const int                                     m_Board;
    std::map<std::string, std::unique_ptr<MODEL>> m_Models;
    bool                                          m_Loaded = false;

private:
    bool flag( const char* aName, bool aDefault ) const { return m_opts.value( aName, aDefault ); }
    bool shown( const char* aName ) const { return m_opts.at( "shown" ).at( aName ).get<bool>(); }
    void look();

    json                   m_opts;
    bool                   m_flat = false;     ///< one color is behind everything
    std::array<int, 3>     m_backdrop{};       ///< that color
    wxSize                 m_size;      ///< the picture's
    wxSize                 m_window;    ///< the raytracer's
    EDA_3D_VIEWER_SETTINGS m_cfg;
    BOARD_ADAPTER          m_adapter;
    VIEW_CAMERA            m_camera;
    TRACER                 m_tracer;
};


RENDER::RENDER( int aHandle, BOARD* aBoard, const json& aOpts ) :
        m_Board( aHandle ),
        m_opts( aOpts ),
        m_size( aOpts.at( "width" ).get<int>(), aOpts.at( "height" ).get<int>() ),
        m_window( m_size.x + 2 * BORDER, m_size.y + 2 * BORDER ),
        m_tracer( m_adapter, m_camera )
{
    m_cfg.ResetToDefaults();

    EDA_3D_VIEWER_SETTINGS::RENDER_SETTINGS& render = m_cfg.m_Render;
    render.engine = RENDER_ENGINE::RAYTRACING;
    render.material_mode = MATERIAL_MODE::NORMAL;
    render.board_layer_thickness_scale = 1.0f;
    render.differentiate_plated_copper = true;
    render.use_board_editor_copper_colors = false;
    render.show_off_board_silk = false;
    render.show_zones = true;
    render.show_fp_references = true;
    render.show_fp_values = true;
    render.show_fp_text = true;
    render.show_missing_models = false;
    render.subtract_mask_from_silk = flag( "clipSilk", false );
    render.raytrace_anti_aliasing = flag( "antialias", true );
    render.raytrace_refractions = true;
    render.raytrace_shadows = flag( "shadows", true );
    render.raytrace_post_processing = flag( "shadows", true );
    render.raytrace_reflections = flag( "reflections", true );
    render.raytrace_procedural_textures = flag( "textures", true );
    render.raytrace_backfloor = flag( "floor", false );
    m_cfg.m_UseStackupColors = true;
    m_cfg.m_CurrentPreset = wxEmptyString;

    m_adapter.SetBoard( aBoard );
    m_adapter.m_IsBoardView = false;
    m_adapter.m_Cfg = &m_cfg;

    std::bitset<LAYER_3D_END> visible;

    for( int layer : { LAYER_3D_COPPER_TOP, LAYER_3D_COPPER_BOTTOM, LAYER_3D_PLATED_BARRELS } )
        visible.set( layer );

    for( int layer : { LAYER_FP_REFERENCES, LAYER_FP_VALUES, LAYER_FP_TEXT } )
        visible.set( layer );

    visible.set( LAYER_3D_BOARD, shown( "board" ) );
    visible.set( LAYER_3D_SOLDERMASK_TOP, shown( "mask" ) );
    visible.set( LAYER_3D_SOLDERMASK_BOTTOM, shown( "mask" ) );
    visible.set( LAYER_3D_SILKSCREEN_TOP, shown( "silk" ) );
    visible.set( LAYER_3D_SILKSCREEN_BOTTOM, shown( "silk" ) );
    visible.set( LAYER_3D_SOLDERPASTE, shown( "paste" ) );
    visible.set( LAYER_3D_TH_MODELS, shown( "tht" ) );
    visible.set( LAYER_3D_SMD_MODELS, shown( "smd" ) );
    visible.set( LAYER_3D_VIRTUAL_MODELS, shown( "other" ) );
    visible.set( LAYER_3D_MODELS_MARKED_DNP, shown( "dnp" ) );
    visible.set( LAYER_3D_MODELS_NOT_IN_POS, shown( "notInPos" ) );
    m_adapter.SetVisibleLayers( visible );

    const json& background = m_opts.at( "background" );

    if( background != "gradient" )
    {
        KIGFX::COLOR4D color( 0, 0, 0, 0 );

        if( background.is_array() )
        {
            for( int c = 0; c < 3; ++c )
                m_backdrop[c] = int( std::lround( std::clamp( background.at( c ).get<double>(), 0.0, 1.0 ) * 255 ) );

            // (the floor has the background's color; without one, Image() puts the picture on it, as KiCad's own
            // conversions leave white a little gray)
            m_flat = !flag( "floor", false );

            if( !m_flat )
                color = KIGFX::COLOR4D( m_backdrop[0] / 255.0, m_backdrop[1] / 255.0, m_backdrop[2] / 255.0, 1.0 );
        }

        m_adapter.m_ColorOverrides[LAYER_3D_BACKGROUND_TOP] = color;
        m_adapter.m_ColorOverrides[LAYER_3D_BACKGROUND_BOTTOM] = color;
    }

    m_adapter.m_ModelSource = [this]( const FOOTPRINT& aFootprint, const FP_3DMODEL& aModel ) -> const S3DMODEL*
    {
        auto it = m_Models.find( SHAREDCOPPER::BoardModelKey( *m_adapter.GetBoard(), aFootprint, aModel ) );
        return it == m_Models.end() ? nullptr : &it->second->model;
    };

    m_camera.SetProjection( m_opts.at( "camera" ).at( "projection" ) == "orthographic"
                                    ? PROJECTION_TYPE::ORTHO
                                    : PROJECTION_TYPE::PERSPECTIVE );
    m_camera.SetCurWindowSize( m_window );
    m_tracer.SetCurWindowSize( m_window );
}


void RENDER::look()
{
    const json&  camera = m_opts.at( "camera" );
    const double mmTo3D = m_adapter.BiuTo3dUnits() * pcbIUScale.IU_PER_MM;
    const float  azimuth = camera.at( "direction" ).at( "azimuth" ).get<float>();
    const float  polar = camera.at( "direction" ).at( "polar" ).get<float>();

    glm::mat4 rotation = glm::rotate( glm::mat4( 1.0f ), -polar, SFVEC3F( 1.0f, 0.0f, 0.0f ) );
    rotation = glm::rotate( rotation, -azimuth, SFVEC3F( 0.0f, 0.0f, 1.0f ) );

    // The picture is the middle of the window
    const float tangent = std::tan( m_opts.at( "halfAngle" ).get<float>() ) * m_window.y / m_size.y;

    m_camera.Look( rotation, m_adapter.GetBoardCenter() + vector3( camera.at( "target" ) ) * float( mmTo3D ),
                   float( camera.at( "distance" ).get<double>() * mmTo3D ), tangent );
}


void RENDER::Step()
{
    if( Done() )
        return;

    m_tracer.Redraw( false );

    if( !m_Loaded )
    {
        // (the first one loads the board, and has the camera look at its middle)
        m_Loaded = true;
        look();
        m_tracer.Redraw( false ); // a coarse picture at once
    }
}


std::vector<uint8_t> RENDER::Image( int aEvery, int* aWidth, int* aHeight )
{
    const uint8_t* from = m_Loaded ? m_tracer.GetBuffer() : nullptr;

    if( !from || aEvery < 1 )
        return {};

    const wxSize real = m_tracer.GetRealBufferSize();
    *aWidth = ( m_size.x + aEvery - 1 ) / aEvery;
    *aHeight = ( m_size.y + aEvery - 1 ) / aEvery;
    std::vector<uint8_t> out( size_t( *aWidth ) * *aHeight * 4 );
    uint8_t*             to = out.data();

    for( int y = 0; y < m_size.y; y += aEvery )
    {
        // (its rows go up)
        const int row = BORDER + m_size.y - 1 - y - m_tracer.OffsetY();

        for( int x = 0; x < m_size.x; x += aEvery, to += 4 )
        {
            if( m_flat )
            {
                std::copy( m_backdrop.begin(), m_backdrop.end(), to );
                to[3] = 255;
            }

            const int column = BORDER + x - m_tracer.OffsetX();

            if( row < 0 || row >= real.y || column < 0 || column >= real.x )
                continue;

            const uint8_t* p = from + ( size_t( row ) * real.x + column ) * 4;
            const int      alpha = p[3];

            if( m_flat )
            {
                for( int c = 0; c < 3; ++c )
                    to[c] = std::min( 255, p[c] + ( m_backdrop[c] * ( 255 - alpha ) + 127 ) / 255 );

                continue;
            }

            for( int c = 0; c < 3; ++c )
                to[c] = alpha ? std::min( 255, ( p[c] * 255 + alpha / 2 ) / alpha ) : 0;

            to[3] = alpha;
        }
    }

    return out;
}


std::unique_ptr<RENDER> g_render;


std::string reply( const std::string& aError )
{
    return aError.empty() ? json{ { "ok", true } }.dump() : json{ { "ok", false }, { "error", aError } }.dump();
}


/// @throws std::exception when it isn't one
std::unique_ptr<MODEL> readModel( const std::vector<uint8_t>& aModel )
{
    uint32_t length = 0;

    if( aModel.size() < 8 || memcmp( aModel.data(), "SCM1", 4 ) != 0 )
        throw std::runtime_error( "not a model" );

    memcpy( &length, aModel.data() + 4, 4 );

    if( length > aModel.size() - 8 )
        throw std::runtime_error( "not a model" );

    const uint8_t* numbers = aModel.data() + 8 + length;
    const size_t   size = aModel.size() - 8 - length;
    const json     head = json::parse( aModel.data() + 8, aModel.data() + 8 + length );
    auto           model = std::make_unique<MODEL>();

    /// Three of them each: where they are, and how many
    auto triples = [&]( const json& aNumbers ) -> std::pair<const uint8_t*, size_t>
    {
        const size_t at = aNumbers.at( "at" ).get<size_t>();
        const size_t count = aNumbers.at( "count" ).get<size_t>();

        if( count % 3 || at > size || count > ( size - at ) / 4 )
            throw std::runtime_error( "a model's numbers are cut short" );

        return { numbers + at, count / 3 };
    };

    auto vectors = [&]( const json& aNumbers, size_t aCount ) -> SFVEC3F*
    {
        const auto [from, count] = triples( aNumbers );

        if( count != aCount )
            throw std::runtime_error( "a model's numbers don't match" );

        std::vector<SFVEC3F>& to = model->vectors.emplace_back( count );
        memcpy( to.data(), from, count * sizeof( SFVEC3F ) );
        return to.data();
    };

    for( const json& m : head.at( "materials" ) )
    {
        model->materials.push_back( { vector3( m.at( "ambient" ) ), vector3( m.at( "diffuse" ) ),
                                      vector3( m.at( "emissive" ) ), vector3( m.at( "specular" ) ),
                                      m.at( "shininess" ).get<float>(), m.at( "transparency" ).get<float>() } );
    }

    for( const json& m : head.at( "meshes" ) )
    {
        const size_t count = triples( m.at( "positions" ) ).second;
        const auto [faces, triangles] = triples( m.at( "index" ) );

        if( !count || !triangles )
            continue;

        std::vector<unsigned int>& index = model->indices.emplace_back( triangles * 3 );
        memcpy( index.data(), faces, index.size() * 4 );

        SMESH mesh{};
        mesh.m_VertexSize = count;
        mesh.m_Positions = vectors( m.at( "positions" ), count );
        mesh.m_Normals = vectors( m.at( "normals" ), count );
        mesh.m_Color = m.contains( "colors" ) ? vectors( m.at( "colors" ), count ) : nullptr;
        mesh.m_FaceIdxSize = index.size();
        mesh.m_FaceIdx = index.data();
        mesh.m_MaterialIdx = m.at( "material" ).get<unsigned int>();
        model->meshes.push_back( mesh );
    }

    if( model->meshes.empty() || model->materials.empty() )
        throw std::runtime_error( "an empty model" );

    model->model = { unsigned( model->meshes.size() ), model->meshes.data(), unsigned( model->materials.size() ),
                     model->materials.data() };
    return model;
}

} // namespace


std::string SHAREDCOPPER::BoardRenderStart( int aBoard, const std::string& aOptsJson )
{
    g_render.reset();
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return reply( "bad board handle" );

    try
    {
        const json opts = json::parse( aOptsJson );
        const int  width = opts.at( "width" ).get<int>();
        const int  height = opts.at( "height" ).get<int>();

        // (the raytracer's own buffers take a lot for each pixel)
        if( width < 64 || height < 64 || width > 8192 || height > 8192 || int64_t( width ) * height > 24000000 )
            return reply( "An image can be from 64 to 8192 pixels each way, and up to 24 megapixels." );

        g_render = std::make_unique<RENDER>( aBoard, board, opts );
        return reply( "" );
    }
    catch( const std::exception& e )
    {
        g_render.reset();
        return reply( e.what() );
    }
}


std::string SHAREDCOPPER::BoardRenderModel( const std::string& aKey, const std::vector<uint8_t>& aModel )
{
    if( !g_render || g_render->m_Loaded )
        return reply( "no render to give a model to" );

    try
    {
        g_render->m_Models[aKey] = readModel( aModel );
        return reply( "" );
    }
    catch( const std::exception& e )
    {
        return reply( e.what() );
    }
}


std::string SHAREDCOPPER::BoardRenderStep()
{
    if( !g_render )
        return reply( "no render" );

    try
    {
        g_render->Step();
    }
    catch( const std::exception& e )
    {
        g_render.reset();
        return reply( e.what() );
    }

    return json{ { "ok", true }, { "progress", g_render->Progress() }, { "done", g_render->Done() } }.dump();
}


std::vector<uint8_t> SHAREDCOPPER::BoardRenderImage( int aEvery, int* aWidth, int* aHeight )
{
    return g_render ? g_render->Image( aEvery, aWidth, aHeight ) : std::vector<uint8_t>();
}


void SHAREDCOPPER::BoardRenderEnd()
{
    g_render.reset();
}


void SHAREDCOPPER::BoardRenderForget( int aBoard )
{
    if( g_render && g_render->m_Board == aBoard )
        g_render.reset();
}
