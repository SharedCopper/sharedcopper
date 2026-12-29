/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a 3D model's scene as binary glTF (model_glb.h).
 */

#include "model_glb.h"
#include "model_scenes.h"

#include <plugins/3dapi/c3dmodel.h>
#include <plugins/3dapi/ifsg_api.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <unordered_map>
#include <vector>

using json = nlohmann::json;

namespace
{

bool ourTag( const char* aTag, void* )
{
    return aTag && strcmp( aTag, SHAREDCOPPER::MODEL_SCENE_TAG ) == 0;
}


/// A vertex as the file has it: 20 bytes, none of them padding the compiler could leave undefined
struct VERTEX
{
    float   position[3];
    int8_t  normal[4];
    uint8_t color[4];

    bool operator==( const VERTEX& aOther ) const { return memcmp( this, &aOther, sizeof( VERTEX ) ) == 0; }
};

static_assert( sizeof( VERTEX ) == 20 );


struct VERTEX_HASH
{
    size_t operator()( const VERTEX& aVertex ) const
    {
        uint32_t words[5];
        memcpy( words, &aVertex, sizeof( words ) );
        uint64_t h = 1469598103934665603ull;

        for( uint32_t w : words )
            h = ( h ^ w ) * 1099511628211ull;

        return h ^ ( h >> 32 );
    }
};


/// Everything of one material
struct PRIMITIVE
{
    std::vector<VERTEX>                               vertices;
    std::unordered_map<VERTEX, uint32_t, VERTEX_HASH> known;
    std::vector<uint32_t>                             index;
    bool                                              colored = false;
};


/// KiCad's colors are as a screen shows them, glTF's factors are linear light
double linear( double aValue )
{
    double v = std::clamp( aValue, 0.0, 1.0 );
    return v <= 0.04045 ? v / 12.92 : std::pow( ( v + 0.055 ) / 1.055, 2.4 );
}


/// The metals of KiCad's library models, whose files have no word for metal, only a color: its tinned pins and cans,
/// and its gold ones
bool isMetal( const SFVEC3F& aColor )
{
    static const std::array<SFVEC3F, 2> metals = { SFVEC3F( 0.824f, 0.820f, 0.781f ),
                                                   SFVEC3F( 0.859f, 0.738f, 0.496f ) };

    return std::any_of( metals.begin(), metals.end(),
                        [&]( const SFVEC3F& aMetal )
                        {
                            return std::abs( aColor.r - aMetal.r ) < 0.012f && std::abs( aColor.g - aMetal.g ) < 0.012f
                                   && std::abs( aColor.b - aMetal.b ) < 0.012f;
                        } );
}


json materialJson( const SMATERIAL& aMaterial, bool aColored )
{
    const SFVEC3F& c = aMaterial.m_Diffuse;
    const double   alpha = std::clamp( 1.0 - aMaterial.m_Transparency, 0.0, 1.0 );
    const float    specular = std::max( { aMaterial.m_Specular.r, aMaterial.m_Specular.g, aMaterial.m_Specular.b } );
    // VRML's shininess is 0 to 1; a STEP model's is KiCad's loader's constant, a plastic's
    const double   shininess = std::clamp( double( aMaterial.m_Shininess ), 0.0, 1.0 );
    const bool     metal = !aColored && isMetal( c );
    json           out;

    // (a colored vertex has the color, times the material's)
    out["pbrMetallicRoughness"] = {
        { "baseColorFactor", aColored ? json::array( { 1, 1, 1, alpha } )
                                      : json::array( { linear( c.r ), linear( c.g ), linear( c.b ), alpha } ) },
        { "metallicFactor", metal ? 1.0 : 0.0 },
        { "roughnessFactor", metal ? 0.35 : std::clamp( 0.75 - 0.4 * std::max( shininess, double( specular ) ), 0.3, 0.75 ) }
    };

    out["emissiveFactor"] = json::array( { linear( aMaterial.m_Emissive.r ), linear( aMaterial.m_Emissive.g ),
                                           linear( aMaterial.m_Emissive.b ) } );
    // (its loaders don't agree on which way a face winds, and KiCad draws both sides)
    out["doubleSided"] = true;

    if( alpha < 1.0 )
        out["alphaMode"] = "BLEND";

    // (as it is in KiCad: what its raytracer goes by, in a picture made from the page's models)
    auto rgb = []( const SFVEC3F& v ) { return json::array( { v.r, v.g, v.b } ); };
    out["extras"]["kicad"] = { { "ambient", rgb( aMaterial.m_Ambient ) },
                               { "diffuse", rgb( aMaterial.m_Diffuse ) },
                               { "emissive", rgb( aMaterial.m_Emissive ) },
                               { "specular", rgb( aMaterial.m_Specular ) },
                               { "shininess", aMaterial.m_Shininess },
                               { "transparency", aMaterial.m_Transparency } };

    return out;
}


void append( std::string& aOut, const void* aData, size_t aSize )
{
    aOut.append( static_cast<const char*>( aData ), aSize );
}

} // namespace


std::string SHAREDCOPPER::SceneGlb( const std::string& aScenePath, std::string* aError )
{
    auto fail =
            [&]( const char* aWhy )
            {
                if( aError )
                    *aError = aWhy;

                return std::string();
            };

    SGNODE* scene = S3D::ReadCache( aScenePath.c_str(), nullptr, ourTag );

    if( !scene )
        return fail( "not a scene of this build" );

    // A scene file's root is a SCENEGRAPH; SGNODE is its opaque handle here (3d_cache.cpp casts the same way)
    S3DMODEL* model = S3D::GetModel( reinterpret_cast<SCENEGRAPH*>( scene ) );
    S3D::DestroyNode( scene );

    if( !model )
        return fail( "no shapes" );

    std::vector<PRIMITIVE> primitives( model->m_MaterialsSize );

    for( unsigned m = 0; m < model->m_MeshesSize; ++m )
    {
        const SMESH& mesh = model->m_Meshes[m];

        if( !mesh.m_Positions || !mesh.m_Normals || !mesh.m_FaceIdx || mesh.m_MaterialIdx >= primitives.size() )
            continue;

        PRIMITIVE& p = primitives[mesh.m_MaterialIdx];
        p.colored = p.colored || mesh.m_Color;

        auto vertex =
                [&]( unsigned aIndex )
                {
                    const SFVEC3F& at = mesh.m_Positions[aIndex];
                    const SFVEC3F& normal = mesh.m_Normals[aIndex];
                    SFVEC3F        color = mesh.m_Color ? mesh.m_Color[aIndex]
                                                        : model->m_Materials[mesh.m_MaterialIdx].m_Diffuse;
                    VERTEX         v{};

                    for( int i = 0; i < 3; ++i )
                    {
                        // (+ 0: no negative zeros, which are other bytes)
                        v.position[i] = std::round( at[i] * 1e5f ) / 1e5f + 0.0f;
                        v.normal[i] = std::lround( std::clamp( normal[i], -1.0f, 1.0f ) * 127 );
                        v.color[i] = std::lround( linear( color[i] ) * 255 );
                    }

                    v.color[3] = 255;
                    auto [it, isNew] = p.known.try_emplace( v, p.vertices.size() );

                    if( isNew )
                        p.vertices.push_back( v );

                    return it->second;
                };

        for( unsigned i = 0; i + 2 < mesh.m_FaceIdxSize; i += 3 )
        {
            if( !IsTriangleInRange( mesh.m_FaceIdx, i, mesh.m_VertexSize ) )
                continue;

            uint32_t a = vertex( mesh.m_FaceIdx[i] );
            uint32_t b = vertex( mesh.m_FaceIdx[i + 1] );
            uint32_t c = vertex( mesh.m_FaceIdx[i + 2] );

            if( a != b && b != c && a != c )
                p.index.insert( p.index.end(), { a, b, c } );
        }
    }

    json        accessors = json::array(), views = json::array(), materials = json::array(), list = json::array();
    std::string numbers;

    for( unsigned m = 0; m < primitives.size(); ++m )
    {
        PRIMITIVE& p = primitives[m];

        if( p.index.empty() )
            continue;

        std::array<float, 3> low = { INFINITY, INFINITY, INFINITY }, high = { -INFINITY, -INFINITY, -INFINITY };

        for( const VERTEX& v : p.vertices )
        {
            for( int i = 0; i < 3; ++i )
            {
                low[i] = std::min( low[i], v.position[i] );
                high[i] = std::max( high[i], v.position[i] );
            }
        }

        // The vertices, their members side by side
        const size_t stride = p.colored ? sizeof( VERTEX ) : offsetof( VERTEX, color );
        const int    vertexView = views.size();
        views.push_back( { { "buffer", 0 }, { "byteOffset", numbers.size() }, { "byteLength", p.vertices.size() * stride },
                           { "byteStride", stride }, { "target", 34962 } } );

        for( const VERTEX& v : p.vertices )
            append( numbers, &v, stride );

        const int  first = accessors.size();
        const bool wide = p.vertices.size() > 65535;
        json       attributes = { { "POSITION", first }, { "NORMAL", first + 1 } };
        accessors.push_back( { { "bufferView", vertexView }, { "componentType", 5126 }, { "count", p.vertices.size() },
                               { "type", "VEC3" }, { "min", low }, { "max", high } } );
        accessors.push_back( { { "bufferView", vertexView }, { "byteOffset", offsetof( VERTEX, normal ) },
                               { "componentType", 5120 }, { "normalized", true }, { "count", p.vertices.size() },
                               { "type", "VEC3" } } );

        if( p.colored )
        {
            attributes["COLOR_0"] = accessors.size();
            accessors.push_back( { { "bufferView", vertexView }, { "byteOffset", offsetof( VERTEX, color ) },
                                   { "componentType", 5121 }, { "normalized", true }, { "count", p.vertices.size() },
                                   { "type", "VEC4" } } );
        }

        views.push_back( { { "buffer", 0 }, { "byteOffset", numbers.size() },
                           { "byteLength", p.index.size() * ( wide ? 4 : 2 ) }, { "target", 34963 } } );
        const int indices = accessors.size();
        accessors.push_back( { { "bufferView", views.size() - 1 }, { "componentType", wide ? 5125 : 5123 },
                               { "count", p.index.size() }, { "type", "SCALAR" } } );

        for( uint32_t i : p.index )
        {
            uint16_t narrow = i;
            append( numbers, wide ? static_cast<const void*>( &i ) : &narrow, wide ? 4 : 2 );
        }

        numbers.resize( ( numbers.size() + 3 ) / 4 * 4 );
        list.push_back( { { "attributes", attributes }, { "indices", indices }, { "material", materials.size() } } );
        materials.push_back( materialJson( model->m_Materials[m], p.colored ) );
    }

    S3D::Destroy3DModel( &model );

    if( list.empty() )
        return fail( "no shapes" );

    std::string head = json{ { "asset", { { "version", "2.0" }, { "generator", "SharedCopper" } } },
                             { "extensionsUsed", { "KHR_mesh_quantization" } },
                             { "extensionsRequired", { "KHR_mesh_quantization" } },
                             { "scene", 0 },
                             { "scenes", json::array( { json{ { "nodes", { 0 } } } } ) },
                             { "nodes", json::array( { json{ { "mesh", 0 } } } ) },
                             { "meshes", json::array( { json{ { "primitives", list } } } ) },
                             { "materials", materials },
                             { "accessors", accessors },
                             { "bufferViews", views },
                             { "buffers", json::array( { json{ { "byteLength", numbers.size() } } } ) } }
                               .dump();
    head.resize( ( head.size() + 3 ) / 4 * 4, ' ' );

    std::string out;
    uint32_t    words[5] = { 0x46546C67 /* glTF */, 2, uint32_t( 12 + 8 + head.size() + 8 + numbers.size() ),
                          uint32_t( head.size() ), 0x4E4F534A /* JSON */ };
    append( out, words, sizeof( words ) );
    out += head;
    uint32_t chunk[2] = { uint32_t( numbers.size() ), 0x004E4942 /* BIN */ };
    append( out, chunk, sizeof( chunk ) );
    out += numbers;
    return out;
}
