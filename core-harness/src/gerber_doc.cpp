/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper Gerber viewer: the open files (see gerber_doc.h). Reading follows GERBVIEW_FRAME's
 * (gerbview/files.cpp, readgerb.cpp, excellon_read_drill_file.cpp, job_file_reader.cpp), and the board layer a file
 * holds DIALOG_MAP_GERBER_LAYERS_TO_PCB's guesses (gerbview/dialogs/dialog_map_gerber_layers_to_pcb.cpp).
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "gerber_doc.h"
#include "color_themes.h"

#include <X2_gerber_attributes.h>
#include <aperture_macro.h>
#include <base_units.h>
#include <convert_basic_shapes_to_polygon.h>
#include <dcode.h>
#include <excellon_defaults.h>
#include <export_to_pcbnew.h>
#include <gerber_draw_item.h>
#include <gerber_file_image.h>
#include <gerber_file_image_list.h>
#include <excellon_image.h>    // (needs gerber_file_image.h before it)
#include <gerber_to_png.h>
#include <layer_ids.h>
#include <lset.h>
#include <settings/color_settings.h>
#include <string_utils.h>
#include <trigo.h>

#include <wx/mstream.h>
#include <wx/zipstrm.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <map>
#include <optional>
#include <set>

using json = nlohmann::json;
using KIGFX::COLOR4D;
using SHAREDCOPPER::OPEN_LAYER;

namespace
{
/// Where the files are kept, a folder per layer
const std::string GERBER_DIR = "/gerber";

std::vector<std::unique_ptr<OPEN_LAYER>> g_layers;   // on top first
SHAREDCOPPER::GERBER_OBSERVER*             g_observer = nullptr;
int                                        g_nextId = 1;
json                                       g_job;          // GerberJobJson()'s, or null


std::string utf8( const wxString& aText )
{
    return aText.ToStdString( wxConvUTF8 );
}


GERBER_FILE_IMAGE_LIST& images()
{
    return GERBER_FILE_IMAGE_LIST::GetImagesList();
}


std::string baseName( const std::string& aPath )
{
    const size_t slash = aPath.find_last_of( "/\\" );
    return slash == std::string::npos ? aPath : aPath.substr( slash + 1 );
}


std::string lower( std::string aText )
{
    std::transform( aText.begin(), aText.end(), aText.begin(),
                    []( unsigned char c )
                    {
                        return static_cast<char>( std::tolower( c ) );
                    } );
    return aText;
}


std::string extension( const std::string& aName )
{
    const std::string name = baseName( aName );
    const size_t      dot = name.find_last_of( '.' );
    return dot == std::string::npos ? std::string() : lower( name.substr( dot + 1 ) );
}


json point( const VECTOR2D& aAt )
{
    return { aAt.x * SHAREDCOPPER::GERBER_NM_PER_IU, aAt.y * SHAREDCOPPER::GERBER_NM_PER_IU };
}


json box( const BOX2I& aBox )
{
    return { aBox.GetX() * SHAREDCOPPER::GERBER_NM_PER_IU, aBox.GetY() * SHAREDCOPPER::GERBER_NM_PER_IU,
             aBox.GetWidth() * SHAREDCOPPER::GERBER_NM_PER_IU, aBox.GetHeight() * SHAREDCOPPER::GERBER_NM_PER_IU };
}


std::string hex( const COLOR4D& aColor )
{
    char text[8];
    std::snprintf( text, sizeof( text ), "#%02x%02x%02x", KiROUND( aColor.r * 255 ), KiROUND( aColor.g * 255 ),
                   KiROUND( aColor.b * 255 ) );
    return text;
}


std::optional<COLOR4D> colorOf( const json& aValue )
{
    unsigned r = 0, g = 0, b = 0;

    if( !aValue.is_string() || std::sscanf( aValue.get<std::string>().c_str(), "#%02x%02x%02x", &r, &g, &b ) != 3 )
        return std::nullopt;

    return COLOR4D( r / 255.0, g / 255.0, b / 255.0, 1.0 );
}


/// "Copper,L1,Top" as its parts
std::vector<std::string> split( const std::string& aText )
{
    std::vector<std::string> parts( 1 );

    for( char c : aText )
    {
        if( c == ',' )
            parts.emplace_back();
        else
            parts.back() += c;
    }

    return parts;
}


/// The board layer that X2's file function names, or UNSELECTED_LAYER
int layerOfFunction( const std::vector<std::string>& aFunction )
{
    auto part = [&]( size_t aIndex )
    {
        return aIndex < aFunction.size() ? lower( aFunction[aIndex] ) : std::string();
    };

    const std::string type = part( 0 );
    const std::string which = part( 1 );
    const bool        bottom = which == "bot";

    if( type == "copper" )
    {
        if( part( 2 ) == "top" )
            return F_Cu;

        if( part( 2 ) == "bot" )
            return B_Cu;

        const int number = which.size() > 1 ? std::atoi( which.c_str() + 1 ) : 0;   // "L2" is the first inside

        return number >= 2 && number <= 31 ? static_cast<int>( In1_Cu ) + 2 * ( number - 2 ) : UNSELECTED_LAYER;
    }

    if( type == "plated" || type == "nonplated" || type == "mixedplating" )
        return UNDEFINED_LAYER;

    if( type == "profile" )
        return Edge_Cuts;

    if( type == "fabricationdrawing" || type == "otherdrawing" )
        return Dwgs_User;

    if( type == "other" && which == "comment" )
        return Cmts_User;

    if( type == "other" && which == "eco1" )
        return Eco1_User;

    if( type == "other" && which == "eco2" )
        return Eco2_User;

    if( which != "top" && !bottom )
        return UNSELECTED_LAYER;

    if( type == "soldermask" )
        return bottom ? B_Mask : F_Mask;

    if( type == "legend" )
        return bottom ? B_SilkS : F_SilkS;

    if( type == "paste" )
        return bottom ? B_Paste : F_Paste;

    if( type == "glue" )
        return bottom ? B_Adhes : F_Adhes;

    if( type == "assemblydrawing" )
        return bottom ? B_Fab : F_Fab;

    return UNSELECTED_LAYER;
}


/// The board layer that a file's name says it holds: KiCad's names, then the extensions of Protel and others
int layerOfName( const std::string& aName )
{
    std::string name = baseName( aName );

    // KiCad's: "<board>-F_Cu.gbr" (or with a dot, or the layer's name alone)
    if( const size_t dot = name.find_last_of( '.' ); dot != std::string::npos )
    {
        std::string stem = name.substr( 0, dot );

        for( const std::string& text : { stem.substr( stem.find_last_of( '-' ) + 1 ), stem } )
        {
            std::string wanted = text;
            std::replace( wanted.begin(), wanted.end(), '_', '.' );
            wanted = lower( wanted );

            static const std::map<std::string, int> others = {
                { "f.adhesive", F_Adhes },   { "b.adhesive", B_Adhes }, { "f.silkscreen", F_SilkS },
                { "b.silkscreen", B_SilkS }, { "f.courtyard", F_CrtYd }, { "b.courtyard", B_CrtYd },
                { "user.drawings", Dwgs_User }, { "user.comments", Cmts_User }, { "user.eco1", Eco1_User },
                { "user.eco2", Eco2_User },
            };

            if( auto it = others.find( wanted ); it != others.end() )
                return it->second;

            for( int layer = 0; layer < PCB_LAYER_ID_COUNT; ++layer )
            {
                if( lower( utf8( LSET::Name( PCB_LAYER_ID( layer ) ) ) ) == wanted )
                    return layer;
            }
        }
    }

    const std::string ext = extension( aName );

    static const std::map<std::string, int> altium = {
        { "gtl", F_Cu },    { "gbl", B_Cu },    { "gtp", F_Paste }, { "gbp", B_Paste },   { "gto", F_SilkS },
        { "gbo", B_SilkS }, { "gts", F_Mask },  { "gbs", B_Mask },  { "gm1", Eco1_User }, { "gm2", Eco2_User },
        { "gko", Edge_Cuts },
    };

    if( auto it = altium.find( ext ); it != altium.end() )
        return it->second;

    // Protel's inner layers, .g1 to .g30 (and .g2l as some write them)
    if( ext.size() >= 2 && ext.size() <= 4 && ext[0] == 'g' && std::isdigit( static_cast<unsigned char>( ext[1] ) ) )
    {
        const int number = std::atoi( ext.c_str() + 1 );

        if( number >= 1 && number <= 30 )
            return static_cast<int>( In1_Cu ) + 2 * ( number - 1 );
    }

    // The other tools' that KiCad sorts by. (.gbr says nothing: every tool's files may have it.)
    if( ext == "gbr" )
        return UNSELECTED_LAYER;

    GERBER_ORDER_ENUM order;
    wxString          matched;
    GERBER_FILE_IMAGE_LIST::GetGerberLayerFromFilename( wxString::FromUTF8( name ), order, matched );

    switch( order )
    {
    case GERBER_ORDER_ENUM::GERBER_BOARD_OUTLINE:      return Edge_Cuts;
    case GERBER_ORDER_ENUM::GERBER_KEEP_OUT:           return Edge_Cuts;
    case GERBER_ORDER_ENUM::GERBER_TOP_PASTE:          return F_Paste;
    case GERBER_ORDER_ENUM::GERBER_TOP_SILK_SCREEN:    return F_SilkS;
    case GERBER_ORDER_ENUM::GERBER_TOP_SOLDER_MASK:    return F_Mask;
    case GERBER_ORDER_ENUM::GERBER_TOP_COPPER:         return F_Cu;
    case GERBER_ORDER_ENUM::GERBER_BOTTOM_COPPER:      return B_Cu;
    case GERBER_ORDER_ENUM::GERBER_BOTTOM_SOLDER_MASK: return B_Mask;
    case GERBER_ORDER_ENUM::GERBER_BOTTOM_SILK_SCREEN: return B_SilkS;
    case GERBER_ORDER_ENUM::GERBER_BOTTOM_PASTE:       return B_Paste;
    default:                                           return UNSELECTED_LAYER;
    }
}


/// Where a layer goes from the top of the board (or the pile of them) to its bottom
int rank( const OPEN_LAYER& aLayer )
{
    if( aLayer.boardLayer == UNDEFINED_LAYER )
        return 0;

    static const std::vector<int> order = {
        Edge_Cuts, Margin,  F_CrtYd, F_Fab,   F_Adhes, F_Paste, F_SilkS,   F_Mask,
        F_Cu,      B_Cu,    B_Mask,  B_SilkS, B_Paste, B_Adhes, B_Fab,     B_CrtYd,
        Dwgs_User, Cmts_User, Eco1_User, Eco2_User,
    };

    if( IsInnerCopperLayer( aLayer.boardLayer ) )
        return 900 + aLayer.boardLayer;   // between F_Cu's 900 and B_Cu's 2000

    for( size_t i = 0; i < order.size(); ++i )
    {
        if( order[i] == aLayer.boardLayer )
            return i <= 8 ? 100 * ( static_cast<int>( i ) + 1 ) : 2000 + 100 * static_cast<int>( i );
    }

    return aLayer.boardLayer == UNSELECTED_LAYER ? 10000 : 5000 + aLayer.boardLayer;
}


/// What a drill file's comments say, which KiCad's reader passes over: X2's file function, returned, and each tool's
/// ("; #@! TA.AperFunction,Plated,PTH,ViaDrill" before "T1C0.300"), put on its aperture.
std::vector<std::string> drillFunction( OPEN_LAYER& aLayer )
{
    std::ifstream            in( aLayer.path, std::ios::binary );
    std::string              line, tool;
    std::vector<std::string> out;

    while( std::getline( in, line ) && line[0] != '%' )
    {
        while( !line.empty() && ( line.back() == '\r' || line.back() == ' ' ) )
            line.pop_back();

        const size_t at = line.find( "#@! " );

        if( line.starts_with( ";" ) && at != std::string::npos )
        {
            const std::string attribute = line.substr( at + 4 );

            if( attribute.starts_with( "TF.FileFunction," ) )
                out = split( attribute.substr( 16 ) );
            else if( attribute.starts_with( "TA.AperFunction," ) )
                tool = attribute.substr( 16 );
            else if( attribute.starts_with( "TD" ) )
                tool.clear();
        }
        else if( line.starts_with( "T" ) && line.find( 'C' ) != std::string::npos && !tool.empty() )
        {
            if( D_CODE* code = aLayer.image->GetDCODE( std::atoi( line.c_str() + 1 ) + FIRST_DCODE ) )
                code->m_AperFunction = wxString::FromUTF8( tool );
        }
    }

    // Others say it in the name
    if( out.empty() && lower( baseName( aLayer.name ) ).find( "npth" ) != std::string::npos )
        out = { "NonPlated" };

    return out;
}


/// What a drill file doesn't say of its numbers, as KiCad's reader takes it: a METRIC or INCH header gives the units
/// and the digits, its ",TZ" or ",LZ" the zeros; numbers with a decimal point need neither digits nor zeros.
std::vector<std::string> drillAssumed( const OPEN_LAYER& aLayer )
{
    std::ifstream in( aLayer.path, std::ios::binary );
    std::string   line;
    bool          units = false, zeros = false, pointless = false;

    while( std::getline( in, line ) )
    {
        if( line.starts_with( "METRIC" ) || line.starts_with( "INCH" ) || line.starts_with( "M71" ) || line.starts_with( "M72" ) )
        {
            units = true;
            zeros = zeros || line.find( ",TZ" ) != std::string::npos || line.find( ",LZ" ) != std::string::npos;
        }
        else if( ( line.starts_with( "X" ) || line.starts_with( "Y" ) ) && line.find( '.' ) == std::string::npos )
        {
            pointless = true;
            break;
        }
    }

    std::vector<std::string> out;

    if( !units )
        out.push_back( "units" );

    if( pointless && !zeros )
        out.push_back( "zeros" );

    if( pointless && !units )
        out.push_back( "digits" );

    return out;
}


void updateFunction( OPEN_LAYER& aLayer )
{
    aLayer.function.clear();

    if( aLayer.excellon )
    {
        aLayer.function = drillFunction( aLayer );
        aLayer.assumed = drillAssumed( aLayer );
    }
    else if( X2_ATTRIBUTE_FILEFUNCTION* function = aLayer.image->m_FileFunction )
    {
        for( int i = 1; i < function->GetPrmCount(); ++i )
            aLayer.function.push_back( utf8( function->GetPrm( i ) ) );

        while( !aLayer.function.empty() && aLayer.function.back().empty() )
            aLayer.function.pop_back();
    }

    // A plain Gerber's, from the job file
    if( aLayer.function.empty() && g_job.is_object() )
    {
        for( const json& file : g_job["files"] )
        {
            if( lower( file["name"].get<std::string>() ) == lower( baseName( aLayer.name ) ) )
                aLayer.function = split( file["function"].get<std::string>() );
        }
    }

    aLayer.boardLayer = layerOfFunction( aLayer.function );

    if( aLayer.boardLayer == UNSELECTED_LAYER && aLayer.excellon )
        aLayer.boardLayer = UNDEFINED_LAYER;

    if( aLayer.boardLayer == UNSELECTED_LAYER )
        aLayer.boardLayer = layerOfName( aLayer.name );
}


/// A color of gerbview's for a layer that has none of its own: one that says nothing, or the second F.Cu
void choosePalette( OPEN_LAYER& aLayer )
{
    std::set<int> taken;
    bool          own = aLayer.boardLayer != UNSELECTED_LAYER;

    for( const auto& other : g_layers )
    {
        if( other.get() == &aLayer )
            continue;

        if( other->palette >= 0 )
            taken.insert( other->palette );
        else if( aLayer.boardLayer != UNDEFINED_LAYER && other->boardLayer == aLayer.boardLayer )
            own = false;
    }

    aLayer.palette = -1;

    for( int i = 0; !own && aLayer.palette < 0; ++i )
    {
        if( !taken.contains( i ) )
            aLayer.palette = i;
    }
}


EXCELLON_DEFAULTS drillDefaults( const std::string& aOptions )
{
    EXCELLON_DEFAULTS defaults;
    const json        options = json::parse( aOptions.empty() ? "{}" : aOptions, nullptr, false );

    if( !options.is_object() || !options.contains( "drill" ) || !options["drill"].is_object() )
        return defaults;

    const json& drill = options["drill"];
    defaults.m_UnitsMM = drill.value( "mm", defaults.m_UnitsMM );
    defaults.m_LeadingZero = drill.value( "leadingZeros", defaults.m_LeadingZero );

    int& integer = defaults.m_UnitsMM ? defaults.m_MmIntegerLen : defaults.m_InchIntegerLen;
    int& mantissa = defaults.m_UnitsMM ? defaults.m_MmMantissaLen : defaults.m_InchMantissaLen;
    integer = std::clamp( drill.value( "integer", integer ), 1, 6 );
    mantissa = std::clamp( drill.value( "mantissa", mantissa ), 1, 6 );
    return defaults;
}


/// What a file holds, as GERBVIEW_FRAME::unarchiveFiles() finds it: what it reads as, and its extension when that
/// doesn't tell. "" for neither.
std::string kindOf( const std::string& aPath, const std::string& aName, bool* aSure )
{
    const wxString    path = wxString::FromUTF8( aPath );
    GERBER_ORDER_ENUM order;
    wxString          matched;
    GERBER_FILE_IMAGE_LIST::GetGerberLayerFromFilename( wxString::FromUTF8( aName ), order, matched );

    *aSure = true;

    if( EXCELLON_IMAGE::TestFileIsExcellon( path ) )
        return "drill";

    if( GERBER_FILE_IMAGE::TestFileIsRS274( path ) )
        return "gerber";

    *aSure = false;

    if( order == GERBER_ORDER_ENUM::GERBER_DRILL )
        return "drill";

    return order == GERBER_ORDER_ENUM::GERBER_LAYER_UNKNOWN ? "" : "gerber";
}


struct READER
{
    json opened = json::array();
    json replaced = json::array();
    json messages = json::array();

    void message( const std::string& aFile, const char* aKind, const std::string& aText = "" )
    {
        json m = { { "file", aFile }, { "kind", aKind } };

        if( !aText.empty() )
            m["text"] = aText;

        messages.push_back( m );
    }
};


/// The image of a file, or nullptr when it can't be read
std::unique_ptr<GERBER_FILE_IMAGE> readImage( const std::string& aPath, int aSlot, bool aDrill,
                                              const std::string& aOptions )
{
    const wxString path = wxString::FromUTF8( aPath );

    if( aDrill )
    {
        auto              image = std::make_unique<EXCELLON_IMAGE>( aSlot );
        EXCELLON_DEFAULTS defaults = drillDefaults( aOptions );

        if( !image->LoadFile( path, &defaults ) )
            return nullptr;

        return image;
    }

    auto image = std::make_unique<GERBER_FILE_IMAGE>( aSlot );

    if( !image->LoadGerberFile( path ) )
        return nullptr;

    return image;
}


void placeImage( OPEN_LAYER& aLayer )
{
    // (The draw transform of KiCad's rotates counterclockwise on the canvas, whose y points down.)
    aLayer.image->SetDrawOffetAndRotation( VECTOR2D( aLayer.offsetX / 1e6, aLayer.offsetY / 1e6 ),
                                           EDA_ANGLE( aLayer.rotation, DEGREES_T ) );
}


void adoptImage( OPEN_LAYER& aLayer, std::unique_ptr<GERBER_FILE_IMAGE> aImage )
{
    aLayer.image = aImage.release();
    images().AddGbrImage( aLayer.image, aLayer.slot );
    aLayer.messages.clear();

    for( const wxString& text : aLayer.image->GetMessages() )
        aLayer.messages.push_back( utf8( text ) );

    updateFunction( aLayer );
    placeImage( aLayer );
}


void writeFile( const std::string& aPath, const uint8_t* aData, size_t aSize )
{
    std::filesystem::create_directories( std::filesystem::path( aPath ).parent_path() );
    std::ofstream( aPath, std::ios::binary ).write( reinterpret_cast<const char*>( aData ), aSize );
}


/// Take a layer's image out of KiCad's list, and its file away
void dropImage( OPEN_LAYER& aLayer )
{
    if( g_observer )
        g_observer->LayerRemoving( aLayer );

    images().DeleteImage( aLayer.slot );
    aLayer.image = nullptr;

    std::error_code ignored;
    std::filesystem::remove( aLayer.path, ignored );
}


void openOne( const std::string& aName, const std::string& aArchive, const uint8_t* aData, size_t aSize,
              const std::string& aOptions, READER& aReader )
{
    OPEN_LAYER* old = nullptr;

    for( const auto& layer : g_layers )
    {
        if( layer->name == aName && layer->archive == aArchive )
            old = layer.get();
    }

    int slot = old ? old->slot : 0;

    while( !old && slot < GERBER_DRAWLAYERS_COUNT && images().GetGbrImage( slot ) )
        ++slot;

    if( slot >= GERBER_DRAWLAYERS_COUNT )
    {
        aReader.message( aName, "no-room" );
        return;
    }

    // (An image keeps the name of the file it was read from)
    static int        serial = 0;
    const std::string path = GERBER_DIR + "/" + std::to_string( ++serial ) + "/" + baseName( aName );
    writeFile( path, aData, aSize );

    auto forget = [&]()
    {
        std::error_code ignored;
        std::filesystem::remove( path, ignored );
    };

    bool              sure = false;
    const std::string kind = kindOf( path, aName, &sure );

    if( kind.empty() )
    {
        forget();
        aReader.message( aName, "unknown" );
        return;
    }

    std::unique_ptr<GERBER_FILE_IMAGE> image;

    try
    {
        image = readImage( path, slot, kind == "drill", aOptions );
    }
    catch( const std::bad_alloc& )
    {
        forget();
        aReader.message( aName, "memory" );
        return;
    }

    if( !image || ( !sure && image->GetItemsCount() == 0 ) )
    {
        forget();
        aReader.message( aName, image ? "unknown" : "unreadable" );
        return;
    }

    OPEN_LAYER* layer = old;

    if( old )
    {
        dropImage( *old );
    }
    else
    {
        g_layers.push_back( std::make_unique<OPEN_LAYER>() );
        layer = g_layers.back().get();
        layer->id = g_nextId++;
        layer->slot = slot;
        layer->name = aName;
        layer->archive = aArchive;
        layer->color = COLOR4D::UNSPECIFIED;
    }

    layer->path = path;
    layer->excellon = kind == "drill";
    adoptImage( *layer, std::move( image ) );
    choosePalette( *layer );

    if( g_observer )
        g_observer->LayerAdded( *layer );

    ( old ? aReader.replaced : aReader.opened ).push_back( layer->id );
}


/// A job file (job_file_reader.cpp, and the parts of it that KiCad's viewer leaves out)
void openJob( const std::string& aName, const std::string& aText, READER& aReader )
{
    json job = json::parse( aText, nullptr, false );

    if( !job.is_object() || !job.contains( "FilesAttributes" ) || !job["FilesAttributes"].is_array() )
    {
        aReader.message( aName, aText.find( "%TJ" ) != std::string::npos ? "job-old" : "job-bad" );
        return;
    }

    auto text = []( const json& aFrom, const char* aKey ) -> std::string
    {
        return aFrom.is_object() && aFrom.contains( aKey ) && aFrom[aKey].is_string() ? aFrom[aKey].get<std::string>()
                                                                                     : std::string();
    };
    auto number = []( const json& aFrom, const char* aKey ) -> double
    {
        return aFrom.is_object() && aFrom.contains( aKey ) && aFrom[aKey].is_number() ? aFrom[aKey].get<double>() : 0.0;
    };

    const json specs = job.value( "GeneralSpecs", json::object() );
    const json project = specs.is_object() ? specs.value( "ProjectId", json::object() ) : json::object();
    const json size = specs.is_object() ? specs.value( "Size", json::object() ) : json::object();

    g_job = json::object();
    g_job["name"] = text( project, "Name" );
    g_job["revision"] = text( project, "Revision" );
    g_job["size"] = { number( size, "X" ) * 1e6, number( size, "Y" ) * 1e6 };
    g_job["copperLayers"] = number( specs, "LayerNumber" );
    g_job["thickness"] = number( specs, "BoardThickness" ) * 1e6;
    g_job["finish"] = text( specs, "Finish" );
    g_job["files"] = json::array();

    for( const json& file : job["FilesAttributes"] )
    {
        if( const std::string path = text( file, "Path" ); !path.empty() )
            g_job["files"].push_back( { { "name", baseName( path ) }, { "function", text( file, "FileFunction" ) } } );
    }

    // Files that were opened before it, and don't say themselves what they are
    for( const auto& layer : g_layers )
    {
        if( !layer->function.empty() )
            continue;

        updateFunction( *layer );
        choosePalette( *layer );

        if( g_observer )
            g_observer->LayerLooksChanged( *layer );
    }

    aReader.message( aName, "job" );
}


void openAny( const std::string& aName, const std::string& aArchive, const uint8_t* aData, size_t aSize,
              const std::string& aOptions, READER& aReader )
{
    if( extension( aName ) == "gbrjob" )
        openJob( aName, std::string( reinterpret_cast<const char*>( aData ), aSize ), aReader );
    else
        openOne( aName, aArchive, aData, aSize, aOptions, aReader );
}


void openZip( const std::string& aName, const std::vector<uint8_t>& aData, const std::string& aOptions,
              READER& aReader )
{
    wxMemoryInputStream memory( aData.data(), aData.size() );
    wxZipInputStream    zip( memory );
    bool                any = false;

    while( std::unique_ptr<wxZipEntry> entry{ zip.GetNextEntry() } )
    {
        any = true;

        if( entry->IsDir() )
            continue;

        const std::string name = utf8( entry->GetName( wxPATH_UNIX ) );

        // What macOS adds to the archives it makes
        if( name.starts_with( "__MACOSX/" ) || baseName( name ).starts_with( "." ) )
            continue;

        std::vector<uint8_t> data;
        uint8_t              buffer[65536];

        while( zip.Read( buffer, sizeof( buffer ) ).LastRead() > 0 )
            data.insert( data.end(), buffer, buffer + zip.LastRead() );

        openAny( name, aName, data.data(), data.size(), aOptions, aReader );
    }

    if( !any )
        aReader.message( aName, "zip-bad" );
}


json apertureJson( D_CODE* aCode )
{
    auto type = [&]() -> const char*
    {
        switch( aCode->m_ApertType )
        {
        case APT_CIRCLE:  return "circle";
        case APT_RECT:    return "rect";
        case APT_OVAL:    return "oval";
        case APT_POLYGON: return "polygon";
        default:          return "macro";
        }
    };

    VECTOR2I size = aCode->m_Size;

    // A macro has no size but its shape's
    if( aCode->m_ApertType == APT_MACRO && aCode->m_Polygon.OutlineCount() )
        size = aCode->m_Polygon.BBox().GetSize();

    json j = { { "dcode", aCode->m_Num_Dcode },
               { "type", type() },
               { "size", point( size ) },
               { "function", utf8( aCode->m_AperFunction ) } };

    if( APERTURE_MACRO* macro = aCode->GetMacro() )
        j["macro"] = utf8( macro->m_AmName );

    if( aCode->m_DrillShape != APT_DEF_NO_HOLE )
        j["hole"] = point( aCode->m_DrillShape == APT_DEF_ROUND_HOLE ? VECTOR2I( aCode->m_Drill.x, aCode->m_Drill.x )
                                                                     : aCode->m_Drill );

    return j;
}


std::string functionOf( GERBER_DRAW_ITEM* aItem )
{
    if( D_CODE* code = aItem->GetDcodeDescr() )
        return utf8( code->m_AperFunction );

    return utf8( aItem->m_AperFunction );
}


std::string netOf( GERBER_DRAW_ITEM* aItem )
{
    return utf8( UnescapeString( aItem->GetNetAttributes().m_Netname ) );
}


/// "F.Cu", "holes", or null
json boardLayerJson( int aLayer )
{
    if( aLayer == UNSELECTED_LAYER )
        return nullptr;

    return aLayer == UNDEFINED_LAYER ? json( "holes" ) : json( utf8( LSET::Name( PCB_LAYER_ID( aLayer ) ) ) );
}


int boardLayerOf( const json& aValue )
{
    if( !aValue.is_string() )
        return UNSELECTED_LAYER;

    const std::string name = aValue.get<std::string>();

    if( name == "holes" )
        return UNDEFINED_LAYER;

    for( int layer = 0; layer < PCB_LAYER_ID_COUNT; ++layer )
    {
        if( utf8( LSET::Name( PCB_LAYER_ID( layer ) ) ) == name )
            return layer;
    }

    return UNSELECTED_LAYER;
}
} // namespace


void SHAREDCOPPER::SetGerberObserver( GERBER_OBSERVER* aObserver )
{
    g_observer = aObserver;
}


const std::vector<std::unique_ptr<OPEN_LAYER>>& SHAREDCOPPER::GerberLayers()
{
    return g_layers;
}


OPEN_LAYER* SHAREDCOPPER::GerberLayer( int aId )
{
    for( const auto& layer : g_layers )
    {
        if( layer->id == aId )
            return layer.get();
    }

    return nullptr;
}


OPEN_LAYER* SHAREDCOPPER::GerberLayerOfSlot( int aSlot )
{
    for( const auto& layer : g_layers )
    {
        if( layer->slot == aSlot )
            return layer.get();
    }

    return nullptr;
}


COLOR4D SHAREDCOPPER::GerberLayerColor( const OPEN_LAYER& aLayer, const std::string& aTheme )
{
    if( aLayer.color != COLOR4D::UNSPECIFIED )
        return aLayer.color;

    COLOR_SETTINGS* colors = PcbColorSettings( aTheme );

    if( aLayer.palette >= 0 )
    {
        // gerbview's, which are made for a black canvas
        const COLOR4D color = colors->GetColor( GERBER_DRAW_LAYER( aLayer.palette % 14 ) );
        return IsLightPcbTheme( aTheme ) ? color.Darkened( 0.35 ) : color;
    }

    if( aLayer.boardLayer != UNDEFINED_LAYER )
        return colors->GetColor( aLayer.boardLayer );

    const bool plated = aLayer.function.empty() || lower( aLayer.function[0] ) != "nonplated";
    return colors->GetColor( plated ? LAYER_PAD_PLATEDHOLES : LAYER_NON_PLATEDHOLES );
}


SHAPE_POLY_SET SHAREDCOPPER::GerberItemPolygon( GERBER_DRAW_ITEM* aItem )
{
    SHAPE_POLY_SET shape;
    VECTOR2I       offset;
    const int      maxError = gerbIUScale.mmToIU( ARC_LOW_DEF_MM );
    D_CODE*        code = aItem->GetDcodeDescr();

    if( aItem->m_ShapeType == GBR_SEGMENT )
    {
        if( code && code->m_ApertType == APT_RECT )
            aItem->ConvertSegmentToPolygon( &shape );
        else
            TransformOvalToPolygon( shape, aItem->m_Start, aItem->m_End, std::max( aItem->m_Size.x, 1 ), maxError,
                                    ERROR_INSIDE );
    }
    else if( aItem->m_ShapeType == GBR_ARC || aItem->m_ShapeType == GBR_CIRCLE )
    {
        const bool     circle = aItem->m_ShapeType == GBR_CIRCLE;
        const VECTOR2I centre = circle ? aItem->m_Start : aItem->m_ArcCentre;
        const int      width = std::max( aItem->m_Size.x, 1 );

        if( circle || aItem->m_Start == aItem->m_End )
        {
            const VECTOR2I on = circle ? aItem->m_End : aItem->m_Start;
            TransformRingToPolygon( shape, centre, KiROUND( on.Distance( centre ) ), width, maxError, ERROR_INSIDE );
        }
        else
        {
            const VECTOR2D from = aItem->m_Start - centre;
            const VECTOR2D to = aItem->m_End - centre;
            const double   a = std::atan2( from.y, from.x );
            double         b = std::atan2( to.y, to.x );

            if( a > b )
                b += 2 * M_PI;

            const VECTOR2I mid = GetRotated( aItem->m_Start, centre, -EDA_ANGLE( ( b - a ) / 2, RADIANS_T ) );
            TransformArcToPolygon( shape, aItem->m_Start, mid, aItem->m_End, width, maxError, ERROR_INSIDE );
        }
    }
    else if( aItem->m_ShapeType == GBR_POLYGON )
    {
        shape = aItem->m_ShapeAsPolygon;
    }
    else if( code )
    {
        code->ConvertShapeToPolygon( aItem );
        shape = code->m_Polygon;
        offset = aItem->m_Start;
    }

    SHAPE_POLY_SET placed;

    for( int i = 0; i < shape.OutlineCount(); ++i )
    {
        placed.NewOutline();

        for( const VECTOR2I& at : shape.COutline( i ).CPoints() )
            placed.Append( aItem->GetABPosition( at + offset ) );

        for( int h = 0; h < shape.HoleCount( i ); ++h )
        {
            placed.NewHole();

            for( const VECTOR2I& at : shape.CHole( i, h ).CPoints() )
                placed.Append( aItem->GetABPosition( at + offset ) );
        }
    }

    return placed;
}


json SHAREDCOPPER::GerberItemJson( const OPEN_LAYER& aLayer, int aIndex )
{
    GERBER_DRAW_ITEM* item = aLayer.image->GetItems()[aIndex];
    D_CODE*           code = item->GetDcodeDescr();

    json j = { { "layer", aLayer.id },
               { "index", aIndex },
               { "clear", item->GetLayerPolarity() },
               { "bbox", box( item->GetBoundingBox() ) },
               { "function", functionOf( item ) } };

    auto place = [&]( const VECTOR2I& aAt )
    {
        return point( item->GetABPosition( aAt ) );
    };

    switch( item->m_ShapeType )
    {
    case GBR_SEGMENT:
        j["shape"] = "line";
        j["start"] = place( item->m_Start );
        j["end"] = place( item->m_End );
        j["width"] = item->m_Size.x * GERBER_NM_PER_IU;
        j["length"] = item->m_Start.Distance( item->m_End ) * GERBER_NM_PER_IU;
        break;

    case GBR_ARC:
    {
        const double radius = item->m_Start.Distance( item->m_ArcCentre );
        const bool   full = item->m_Start == item->m_End;
        const VECTOR2D from = item->m_Start - item->m_ArcCentre;
        const VECTOR2D to = item->m_End - item->m_ArcCentre;
        double         sweep = full ? 2 * M_PI : std::atan2( to.y, to.x ) - std::atan2( from.y, from.x );

        if( sweep < 0 )
            sweep += 2 * M_PI;

        j["shape"] = full ? "circle" : "arc";
        j["start"] = place( item->m_Start );
        j["end"] = place( item->m_End );
        j["center"] = place( item->m_ArcCentre );
        j["radius"] = radius * GERBER_NM_PER_IU;
        j["width"] = item->m_Size.x * GERBER_NM_PER_IU;
        j["length"] = radius * sweep * GERBER_NM_PER_IU;
        break;
    }

    case GBR_CIRCLE:
        j["shape"] = "circle";
        j["center"] = place( item->m_Start );
        j["radius"] = item->m_Start.Distance( item->m_End ) * GERBER_NM_PER_IU;
        j["width"] = item->m_Size.x * GERBER_NM_PER_IU;
        break;

    case GBR_POLYGON: j["shape"] = "region"; break;

    default:
        j["shape"] = "flash";
        j["at"] = place( item->m_Start );
        break;
    }

    if( item->m_DCode >= FIRST_DCODE )
        j["dcode"] = item->m_DCode;

    if( code )
        j["aperture"] = apertureJson( code );

    const GBR_NETLIST_METADATA& net = item->GetNetAttributes();

    if( net.m_NetAttribType & GBR_NETLIST_METADATA::GBR_NETINFO_NET )
        j["net"] = netOf( item );

    if( !net.m_Cmpref.IsEmpty() )
        j["component"] = utf8( net.m_Cmpref );

    if( net.m_NetAttribType & GBR_NETLIST_METADATA::GBR_NETINFO_PAD )
    {
        j["pad"] = utf8( net.m_Padname.GetValue() );

        if( !net.m_PadPinFunction.IsEmpty() )
            j["pinFunction"] = utf8( net.m_PadPinFunction.GetValue() );
    }

    return j;
}


bool SHAREDCOPPER::GerberItemMatches( const OPEN_LAYER& aLayer, GERBER_DRAW_ITEM* aItem, const json& aHighlight )
{
    // (What a clear item takes away belongs to nothing)
    if( !aHighlight.is_object() || aItem->GetLayerPolarity() )
        return false;

    if( aHighlight.contains( "net" ) )
        return ( aItem->GetNetAttributes().m_NetAttribType & GBR_NETLIST_METADATA::GBR_NETINFO_NET )
               && aHighlight["net"] == netOf( aItem );

    if( aHighlight.contains( "component" ) )
        return aHighlight["component"] == utf8( aItem->GetNetAttributes().m_Cmpref );

    if( aHighlight.contains( "function" ) )
        return aHighlight["function"] == functionOf( aItem );

    if( aHighlight.contains( "dcode" ) )
        return aHighlight.value( "layer", 0 ) == aLayer.id && aHighlight["dcode"] == aItem->m_DCode;

    return false;
}


std::string SHAREDCOPPER::GerberOpen( const std::string& aName, const std::vector<uint8_t>& aData,
                                      const std::string& aOptions )
{
    READER reader;

    if( aData.size() > 4 && aData[0] == 'P' && aData[1] == 'K' && aData[2] == 3 && aData[3] == 4 )
        openZip( aName, aData, aOptions, reader );
    else
        openAny( aName, "", aData.data(), aData.size(), aOptions, reader );

    return json( { { "opened", reader.opened }, { "replaced", reader.replaced }, { "messages", reader.messages } } )
            .dump();
}


std::string SHAREDCOPPER::GerberReread( int aLayer, const std::string& aOptions )
{
    OPEN_LAYER* layer = GerberLayer( aLayer );

    if( !layer || !layer->excellon )
        return R"({"ok":false})";

    std::unique_ptr<GERBER_FILE_IMAGE> image = readImage( layer->path, layer->slot, true, aOptions );

    if( !image )
        return R"({"ok":false})";

    if( g_observer )
        g_observer->LayerRemoving( *layer );

    images().DeleteImage( layer->slot );
    adoptImage( *layer, std::move( image ) );

    if( g_observer )
        g_observer->LayerAdded( *layer );

    return R"({"ok":true})";
}


std::string SHAREDCOPPER::GerberLayersJson( const std::string& aTheme )
{
    json out = json::array();

    for( const auto& layer : g_layers )
    {
        GERBER_FILE_IMAGE* image = layer->image;
        const COLOR4D      color = GerberLayerColor( *layer, aTheme );

        json j = { { "id", layer->id },
                   { "name", layer->name },
                   { "archive", layer->archive },
                   { "drill", layer->excellon },
                   { "function", layer->function },
                   { "boardLayer", boardLayerJson( layer->boardLayer ) },
                   { "visible", layer->visible },
                   { "color", hex( color ) },
                   { "alpha", color.a },
                   { "ownColor", layer->color != COLOR4D::UNSPECIFIED },
                   { "offset", { layer->offsetX, layer->offsetY } },
                   { "rotation", layer->rotation },
                   { "items", image->GetItemsCount() },
                   { "clear", image->HasNegativeItems() },
                   { "bbox", image->GetItemsCount() ? box( CalculateGerberBoundingBox( image ) ) : json() },
                   { "x2", image->m_IsX2_file },
                   { "mm", image->m_GerbMetric },
                   { "format", { image->m_FmtLen.x - image->m_FmtScale.x, image->m_FmtScale.x } },
                   { "messages", layer->messages } };

        if( !layer->assumed.empty() )
            j["assumed"] = layer->assumed;

        if( !image->m_MD5_value.IsEmpty() )
            j["md5"] = utf8( image->m_MD5_value );

        if( !image->m_PartString.IsEmpty() )
            j["part"] = utf8( image->m_PartString );

        if( image->m_ImageNegative )
            j["polarity"] = "negative";

        if( image->GetItemsCount() && image->m_Has_MissingDCode )
            j["missingApertures"] = image->m_Has_DCode ? "some" : "all";

        out.push_back( j );
    }

    return out.dump();
}


std::string SHAREDCOPPER::GerberJobJson()
{
    if( !g_job.is_object() )
        return "null";

    json job = g_job;

    for( json& file : job["files"] )
    {
        file["open"] = std::any_of( g_layers.begin(), g_layers.end(),
                                    [&]( const auto& aLayer )
                                    {
                                        return lower( baseName( aLayer->name ) )
                                               == lower( file["name"].get<std::string>() );
                                    } );
    }

    return job.dump();
}


void SHAREDCOPPER::GerberSetLayer( int aLayer, const std::string& aJson )
{
    OPEN_LAYER* layer = GerberLayer( aLayer );
    const json    j = json::parse( aJson, nullptr, false );

    if( !layer || !j.is_object() )
        return;

    bool looks = false;
    bool place = false;

    if( j.contains( "visible" ) && j["visible"].is_boolean() )
    {
        layer->visible = j["visible"].get<bool>();
        looks = true;
    }

    if( j.contains( "color" ) )
    {
        layer->color = colorOf( j["color"] ).value_or( COLOR4D::UNSPECIFIED );
        looks = true;
    }

    if( j.contains( "offset" ) && j["offset"].is_array() && j["offset"].size() == 2 )
    {
        layer->offsetX = j["offset"][0].get<double>();
        layer->offsetY = j["offset"][1].get<double>();
        place = true;
    }

    if( j.contains( "rotation" ) && j["rotation"].is_number() )
    {
        layer->rotation = j["rotation"].get<double>();
        place = true;
    }

    if( place )
        placeImage( *layer );

    if( g_observer && place )
        g_observer->LayerPlaced( *layer );

    if( g_observer && looks )
        g_observer->LayerLooksChanged( *layer );
}


void SHAREDCOPPER::GerberMoveLayer( int aLayer, int aTo )
{
    auto it = std::find_if( g_layers.begin(), g_layers.end(),
                            [&]( const auto& aOther )
                            {
                                return aOther->id == aLayer;
                            } );

    if( it == g_layers.end() )
        return;

    std::unique_ptr<OPEN_LAYER> layer = std::move( *it );
    g_layers.erase( it );
    g_layers.insert( g_layers.begin() + std::clamp( aTo, 0, static_cast<int>( g_layers.size() ) ), std::move( layer ) );

    if( g_observer )
        g_observer->OrderChanged();
}


void SHAREDCOPPER::GerberSortLayers()
{
    std::stable_sort( g_layers.begin(), g_layers.end(),
                      []( const auto& a, const auto& b )
                      {
                          return rank( *a ) < rank( *b );
                      } );

    if( g_observer )
        g_observer->OrderChanged();
}


void SHAREDCOPPER::GerberCloseLayer( int aLayer )
{
    OPEN_LAYER* layer = GerberLayer( aLayer );

    if( !layer )
        return;

    dropImage( *layer );
    std::erase_if( g_layers,
                   [&]( const auto& aOther )
                   {
                       return aOther->id == aLayer;
                   } );

    if( g_layers.empty() )
        g_job = nullptr;

    if( g_observer )
        g_observer->OrderChanged();
}


void SHAREDCOPPER::GerberCloseAll()
{
    for( const auto& layer : g_layers )
        dropImage( *layer );

    g_layers.clear();
    g_job = nullptr;

    if( g_observer )
        g_observer->OrderChanged();
}


std::string SHAREDCOPPER::GerberLists()
{
    std::map<std::string, int> nets, components, functions;
    json                       apertures = json::array();

    for( const auto& layer : g_layers )
    {
        std::map<int, int> uses;

        for( GERBER_DRAW_ITEM* item : layer->image->GetItems() )
        {
            uses[item->m_DCode]++;

            if( item->GetLayerPolarity() )
                continue;

            if( item->GetNetAttributes().m_NetAttribType & GBR_NETLIST_METADATA::GBR_NETINFO_NET )
                nets[netOf( item )]++;

            if( !item->GetNetAttributes().m_Cmpref.IsEmpty() )
                components[utf8( item->GetNetAttributes().m_Cmpref )]++;

            if( const std::string function = functionOf( item ); !function.empty() )
                functions[function]++;
        }

        for( const auto& [number, code] : layer->image->m_ApertureList )
        {
            // (A drill file's "T0" puts the tool away)
            if( ( !code->m_InUse && !code->m_Defined ) || ( layer->excellon && number == FIRST_DCODE ) )
                continue;

            json j = apertureJson( code );
            j["layer"] = layer->id;
            j["items"] = uses[number];
            apertures.push_back( j );
        }
    }

    auto list = []( const std::map<std::string, int>& aMap )
    {
        json out = json::array();

        for( const auto& [name, items] : aMap )
            out.push_back( { { "name", name }, { "items", items } } );

        return out;
    };

    return json( { { "nets", list( nets ) },
                   { "components", list( components ) },
                   { "functions", list( functions ) },
                   { "apertures", apertures } } )
            .dump();
}


std::string SHAREDCOPPER::GerberInfo( int aLayer )
{
    OPEN_LAYER* layer = GerberLayer( aLayer );

    if( !layer )
        return "null";

    return json( { { "items", layer->image->GetItemsCount() },
                   { "apertures", layer->image->GetDcodesCount() },
                   { "bbox", box( CalculateGerberBoundingBox( layer->image ) ) },
                   { "area", layer->image->CalculateCopperArea() } } )
            .dump();
}


std::string SHAREDCOPPER::GerberPng( int aLayer, const std::string& aJson, std::string* aError )
{
    OPEN_LAYER* layer = GerberLayer( aLayer );
    const json    j = json::parse( aJson.empty() ? "{}" : aJson, nullptr, false );

    if( !layer || !j.is_object() )
    {
        *aError = "no such layer";
        return "";
    }

    GERBER_RENDER_OPTIONS options;
    options.dpi = j.value( "dpi", options.dpi );
    options.width = j.value( "width", 0 );
    options.height = j.value( "height", 0 );
    options.antialias = j.value( "antialias", true );

    if( j.contains( "foreground" ) )
        options.foregroundColor = colorOf( j["foreground"] ).value_or( options.foregroundColor );

    if( j.contains( "background" ) )
        options.backgroundColor = colorOf( j["background"] ).value_or( options.backgroundColor );

    wxString          error;
    const std::string out = GERBER_DIR + "/layer.png";

    if( !RenderGerberToPng( wxString::FromUTF8( layer->path ), wxString::FromUTF8( out ), options, &error ) )
    {
        *aError = utf8( error );
        return "";
    }

    return out;
}


std::string SHAREDCOPPER::GerberToBoard( const std::string& aJson, std::string* aError )
{
    const json j = json::parse( aJson, nullptr, false );

    if( !j.is_object() || !j.contains( "layers" ) || !j["layers"].is_object() )
    {
        *aError = "bad request";
        return "";
    }

    std::vector<int> table( GERBER_DRAWLAYERS_COUNT, UNSELECTED_LAYER );
    int              copper = std::clamp( j.value( "copperLayers", 2 ), 2, 32 );

    for( const auto& [id, target] : j["layers"].items() )
    {
        OPEN_LAYER* layer = GerberLayer( std::atoi( id.c_str() ) );

        if( !layer )
            continue;

        const int to = boardLayerOf( target );
        table[layer->slot] = to;

        if( IsInnerCopperLayer( to ) )
            copper = std::max( copper, static_cast<int>( CopperLayerToOrdinal( ToLAYER_ID( to ) ) ) + 2 );
    }

    copper += copper % 2;   // a board has an even number of them

    // A layer that is left out keeps its holes too: KiCad's exporter takes every Excellon file's
    std::vector<std::pair<int, GERBER_FILE_IMAGE*>> aside;

    for( const auto& layer : g_layers )
    {
        if( layer->excellon && table[layer->slot] == UNSELECTED_LAYER )
        {
            aside.emplace_back( layer->slot, layer->image );
            images().AddGbrImage( nullptr, layer->slot );
        }
    }

    const std::string   out = GERBER_DIR + "/board.kicad_pcb";
    GBR_TO_PCB_EXPORTER exporter( &images(), nullptr, wxString::FromUTF8( out ) );
    std::filesystem::create_directories( GERBER_DIR );
    const bool ok = exporter.ExportPcb( table.data(), copper );

    for( const auto& [slot, image] : aside )
        images().AddGbrImage( image, slot );

    if( !ok )
    {
        *aError = "the board could not be written";
        return "";
    }

    // KiCad's list of the board's layers has no user layers after F.Fab's, whatever was sent to them
    std::set<int> more;

    for( int to : table )
    {
        if( to >= User_1 )
            more.insert( to );
    }

    if( !more.empty() )
    {
        std::ifstream     in( out, std::ios::binary );
        std::string       text{ std::istreambuf_iterator<char>( in ), std::istreambuf_iterator<char>() };
        const std::string last = "(" + std::to_string( F_Fab ) + " F.Fab user)\n";
        std::string       lines;

        for( int to : more )
            lines += "\t\t(" + std::to_string( to ) + " " + utf8( LSET::Name( PCB_LAYER_ID( to ) ) ) + " user)\n";

        if( const size_t at = text.find( last ); at != std::string::npos )
        {
            text.insert( at + last.size(), lines );
            writeFile( out, reinterpret_cast<const uint8_t*>( text.data() ), text.size() );
        }
    }

    return out;
}
