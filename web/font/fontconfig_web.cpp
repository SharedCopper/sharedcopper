/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper replacement for KiCad common/font/fontconfig.cpp (Copyright The KiCad Developers,
 * GPL-3.0-or-later). A browser has no Fontconfig and no system font directories, so this
 * implements the same FONTCONFIG interface over a small font index:
 *
 *  - every font file in the directories listed in $KICAD_WEB_FONT_DIRS (colon-separated,
 *    default "/fonts"), which the host mounts into the virtual filesystem, or, when
 *    $KICAD_WEB_FONT_INDEX names one, the index of such a directory that SHAREDCOPPER_FontIndex()
 *    wrote (the browser: it fetches a font file only when a text first uses that font,
 *    through the host's Module.sharedCopperFetchFont), and
 *  - the embedded font files a document passes in (aEmbeddedFiles).
 *
 * Family and style names come from FreeType, and the bold/italic classification and the
 * result codes follow KiCad's Fontconfig implementation, so callers see the same behaviour.
 * Matching is simpler than Fontconfig's (no per-language names): an exact family match wins,
 * otherwise the family that Fontconfig's own rules would put in its place among the pinned ones
 * (substituteFamily()), otherwise the first font in the index. Parity with the native oracle is tracked as risk R6 in docs/build/m0-recipe.md.
 * Built through KiCad patch 0005 (KICAD_WEB_LAYER), so it stays under KiCad's license.
 */

#include <font/fontconfig.h>

#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <mutex>
#include <sstream>
#include <string>
#include <vector>

#include <dirent.h>
#include <unistd.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

#include <ft2build.h>
#include FT_FREETYPE_H

#include <wx/intl.h>
#include <wx/log.h>
#include <wx/string.h>

#include <reporter.h>

using namespace fontconfig;

namespace
{
struct FACE
{
    std::string file;
    std::string rel;           // file's path below the directory it was found in
    int         index = 0;
    wxString    family;
    wxString    style;
};

std::mutex        g_mutex;
std::vector<FACE> g_faces;     // scanned directories
bool              g_scanned = false;


void addFile( std::vector<FACE>& aOut, const std::string& aPath, const std::string& aRel = {} )
{
    static FT_Library lib = nullptr;

    if( !lib && FT_Init_FreeType( &lib ) != 0 )
        return;

    FT_Face face = nullptr;

    if( FT_New_Face( lib, aPath.c_str(), -1, &face ) != 0 )
        return;

    const FT_Long faces = face->num_faces;
    FT_Done_Face( face );

    for( FT_Long i = 0; i < faces; ++i )
    {
        if( FT_New_Face( lib, aPath.c_str(), i, &face ) != 0 )
            continue;

        if( FT_IS_SCALABLE( face ) && face->family_name )
        {
            aOut.push_back( { aPath, aRel, static_cast<int>( i ), wxString::FromUTF8( face->family_name ),
                              wxString::FromUTF8( face->style_name ? face->style_name : "" ) } );
        }

        FT_Done_Face( face );
    }
}


void scanDir( const std::string& aDir, const std::string& aRel = {} )
{
    DIR* dir = opendir( aDir.c_str() );

    if( !dir )
        return;

    std::vector<std::string> names;

    while( dirent* ent = readdir( dir ) )
    {
        std::string name = ent->d_name;

        if( name == "." || name == ".." )
            continue;

        std::string path = aDir + "/" + name;

        if( ent->d_type == DT_DIR )
            scanDir( path, aRel + name + "/" );
        else
            names.push_back( name );
    }

    closedir( dir );

    // Directory order is not stable across filesystems; sort so results are deterministic.
    std::sort( names.begin(), names.end() );

    for( const std::string& name : names )
        addFile( g_faces, aDir + "/" + name, aRel + name );
}


/// The index SHAREDCOPPER_FontIndex() wrote: one face per line, "file\tindex\tfamily\tstyle", the
/// files relative to the index's directory, in the order a scan of that directory finds them.
void readIndex( const std::string& aPath )
{
    std::ifstream in( aPath );

    if( !in )
    {
        wxLogError( wxS( "Font index %s could not be read." ), wxString::FromUTF8( aPath ) );
        return;
    }

    const std::string dir = aPath.substr( 0, aPath.find_last_of( '/' ) );
    std::string       line;

    while( std::getline( in, line ) )
    {
        std::vector<std::string> cols;
        std::stringstream        ss( line );
        std::string              col;

        while( std::getline( ss, col, '\t' ) )
            cols.push_back( col );

        if( cols.size() < 3 )
            continue;

        g_faces.push_back( { dir + "/" + cols[0], cols[0], std::atoi( cols[1].c_str() ),
                             wxString::FromUTF8( cols[2] ),
                             wxString::FromUTF8( cols.size() > 3 ? cols[3] : "" ) } );
    }
}


/// Make sure a face's file is in the filesystem: an indexed font is fetched the first time a
/// text uses it. False if it is missing and can't be fetched.
bool ensurePresent( const FACE& aFace )
{
    if( access( aFace.file.c_str(), R_OK ) == 0 )
        return true;

#ifdef __EMSCRIPTEN__
    // The filesystem lives on the main runtime thread, so the fetch runs there (a synchronous
    // request: the core runs in a worker). Checked again there: another thread may have fetched it.
    const std::string dir = aFace.file.substr( 0, aFace.file.find_last_of( '/' ) );
    return MAIN_THREAD_EM_ASM_INT(
                   {
                       var path = UTF8ToString( $0 );
                       if( FS.analyzePath( path ).exists )
                           return 1;
                       var fetchFont = Module["sharedCopperFetchFont"];
                       if( !fetchFont )
                           return 0;
                       var data = fetchFont( UTF8ToString( $1 ) );
                       if( !data )
                           return 0;
                       FS.mkdirTree( UTF8ToString( $2 ) );
                       FS.writeFile( path, data );
                       return 1;
                   },
                   aFace.file.c_str(), aFace.rel.c_str(), dir.c_str() )
           != 0;
#else
    return false;
#endif
}


void ensureScanned()
{
    if( g_scanned )
        return;

    g_scanned = true;

    if( const char* index = std::getenv( "KICAD_WEB_FONT_INDEX" ); index && *index )
    {
        readIndex( index );
        return;
    }

    const char* env = std::getenv( "KICAD_WEB_FONT_DIRS" );
    std::string dirs = env && *env ? env : "/fonts";
    size_t      start = 0;

    while( start <= dirs.size() )
    {
        size_t end = dirs.find( ':', start );

        if( end == std::string::npos )
            end = dirs.size();

        if( end > start )
            scanDir( dirs.substr( start, end - start ) );

        start = end + 1;
    }
}


/// The pinned family that stands in for @a aFamily (lower case), as Fontconfig's rules choose one: the Liberation fonts
/// have the metrics of Arial, Times New Roman, and Courier New (30-metric-aliases.conf), and other names go by their kind
/// (45-latin.conf), a sans serif when nothing says otherwise (49-sansserif.conf).
wxString substituteFamily( const wxString& aFamily )
{
    auto has = [&]( std::initializer_list<const char*> aWords )
    {
        return std::any_of( aWords.begin(), aWords.end(),
                            [&]( const char* aWord ) { return aFamily.Contains( wxString::FromUTF8( aWord ) ); } );
    };

    if( has( { "mono", "courier", "consol", "typewriter", "terminal", "fixed", "menlo", "letter gothic", "ocr" } ) )
        return wxS( "liberation mono" );

    if( has( { "sans", "arial", "helvetica", "gothic" } ) )
        return wxS( "liberation sans" );

    if( has( { "serif", "times", "roman", "georgia", "garamond", "cambria", "palatino", "antiqua", "bookman", "century",
               "baskerville", "bodoni", "caslon", "didot", "minion", "constantia", "charter" } ) )
    {
        return wxS( "liberation serif" );
    }

    return wxS( "liberation sans" );
}


void styleFlags( const wxString& aStyle, bool aWantBold, bool& aHasBold, bool& aHasItal )
{
    wxString lower = aStyle.Lower();

    aHasBold = false;

    if( lower.Contains( wxS( "thin" ) ) || lower.Contains( wxS( "light" ) )
        || lower.Contains( wxS( "regular" ) ) || lower.Contains( wxS( "roman" ) )
        || lower.Contains( wxS( "book" ) ) )
    {
        aHasBold = false;
    }
    else if( lower.Contains( wxS( "medium" ) ) || lower.Contains( wxS( "semibold" ) )
             || lower.Contains( wxS( "demibold" ) ) )
    {
        aHasBold = aWantBold;
    }
    else if( lower.Contains( wxS( "bold" ) ) || lower.Contains( wxS( "heavy" ) )
             || lower.Contains( wxS( "black" ) ) || lower.Contains( wxS( "thick" ) )
             || lower.Contains( wxS( "dark" ) ) )
    {
        aHasBold = true;
    }

    aHasItal = lower.Contains( wxS( "italic" ) ) || lower.Contains( wxS( "oblique" ) )
               || lower.Contains( wxS( "slant" ) );
}
} // namespace


/// The font index of the scanned directories, as readIndex() reads it (the server serves its
/// own core's, so a browser knows every pinned face without downloading the files).
std::string SHAREDCOPPER_FontIndex()
{
    std::lock_guard lock( g_mutex );
    ensureScanned();
    std::string out;

    for( const FACE& face : g_faces )
    {
        out += face.rel + "\t" + std::to_string( face.index ) + "\t" + std::string( face.family.ToUTF8() )
               + "\t" + std::string( face.style.ToUTF8() ) + "\n";
    }

    return out;
}


static FONTCONFIG* g_config = nullptr;

REPORTER* FONTCONFIG::s_reporter = nullptr;


wxString FONTCONFIG::Version()
{
    return wxS( "sharedcopper-index" );
}


FONTCONFIG::FONTCONFIG()
{
}


void FONTCONFIG::SetReporter( REPORTER* aReporter )
{
    std::lock_guard lock( g_mutex );
    s_reporter = aReporter;
}


REPORTER& FONTCONFIG::GetReporter()
{
    std::lock_guard lock( g_mutex );
    return s_reporter ? *s_reporter : NULL_REPORTER::GetInstance();
}


FONTCONFIG* Fontconfig()
{
    if( !g_config )
        g_config = new FONTCONFIG();

    return g_config;
}


FONTCONFIG::FF_RESULT FONTCONFIG::FindFont( const wxString& aFontName, wxString& aFontFile,
                                            int& aFaceIndex, bool aBold, bool aItalic,
                                            const std::vector<wxString>* aEmbeddedFiles )
{
    wxString lowerName = aFontName.Lower();

    // Same rule as KiCad's implementation: these words in the requested name imply bold.
    if( lowerName.Contains( wxS( "bold" ) ) || lowerName.Contains( wxS( "heavy" ) )
        || lowerName.Contains( wxS( "black" ) ) || lowerName.Contains( wxS( "thick" ) )
        || lowerName.Contains( wxS( "dark" ) ) )
    {
        aBold = true;
    }

    std::vector<FACE> candidates;

    if( aEmbeddedFiles )
    {
        for( const wxString& file : *aEmbeddedFiles )
            addFile( candidates, std::string( file.ToUTF8() ) );
    }

    {
        std::lock_guard lock( g_mutex );
        ensureScanned();
        candidates.insert( candidates.end(), g_faces.begin(), g_faces.end() );
    }

    if( candidates.empty() )
    {
        if( s_reporter )
            s_reporter->Report( wxString::Format( _( "Error loading font '%s'." ), aFontName ) );

        return FF_RESULT::FF_ERROR;
    }

    // Best match: same family, else its substitute, then fewest style mismatches. Ties keep index order.
    const wxString substitute = substituteFamily( lowerName );
    const FACE*    best = nullptr;
    int            bestScore = -1;

    for( const FACE& face : candidates )
    {
        bool hasBold, hasItal;
        styleFlags( face.style, aBold, hasBold, hasItal );

        int score = 0;

        if( face.family.Lower().StartsWith( lowerName ) )
            score += 8;
        else if( face.family.Lower() == substitute )
            score += 4;

        score += ( hasBold == aBold ) ? 2 : 0;
        score += ( hasItal == aItalic ) ? 1 : 0;

        if( score > bestScore )
        {
            best = &face;
            bestScore = score;
        }
    }

    if( !ensurePresent( *best ) )
    {
        if( s_reporter )
            s_reporter->Report( wxString::Format( _( "Error loading font '%s': %s could not be fetched." ),
                                                  aFontName, wxString::FromUTF8( best->rel ) ) );

        wxLogError( wxS( "Font file %s could not be fetched." ), wxString::FromUTF8( best->file ) );
        return FF_RESULT::FF_ERROR;
    }

    aFontFile = wxString::FromUTF8( best->file );
    aFaceIndex = best->index;

    bool hasBold, hasItal;
    styleFlags( best->style, aBold, hasBold, hasItal );

    const bool familyMatched = best->family.Lower().StartsWith( lowerName );
    FF_RESULT  retval = FF_RESULT::FF_SUBSTITUTE;

    if( familyMatched )
        retval = ( aBold != hasBold || aItalic != hasItal ) ? FF_RESULT::FF_SUBSTITUTE
                                                             : FF_RESULT::FF_OK;

    if( aBold && !hasBold && aItalic && !hasItal )
        retval = FF_RESULT::FF_MISSING_BOLD_ITAL;
    else if( aBold && !hasBold )
        retval = FF_RESULT::FF_MISSING_BOLD;
    else if( aItalic && !hasItal )
        retval = FF_RESULT::FF_MISSING_ITAL;

    if( !familyMatched && s_reporter )
    {
        s_reporter->Report( wxString::Format( _( "Font '%s' not found; substituting '%s'." ),
                                              aFontName, best->family ) );
    }

    return retval;
}


/// Fontconfig's FcFontMatch() for KiCad's nanosvg, which draws an SVG's text through it (web/stubs/fontconfig_stub.c):
/// the first of @a aFamilies (one per line) that there is, else what stands in for the first. The file's path is
/// malloc()ed; null when there are no fonts.
extern "C" char* sharedcopper_match_font( const char* aFamilies, int aBold, int aItalic, int* aIndex )
{
    std::vector<wxString> families;
    std::stringstream     lines( aFamilies );

    for( std::string line; std::getline( lines, line ); )
        families.push_back( wxString::FromUTF8( line ) );

    if( families.empty() )
        families.push_back( wxS( "sans-serif" ) );

    wxString wanted = families.front();

    {
        std::lock_guard lock( g_mutex );
        ensureScanned();

        auto there = [&]( const wxString& aFamily )
        {
            return std::any_of( g_faces.begin(), g_faces.end(),
                                [&]( const FACE& aFace ) { return aFace.family.IsSameAs( aFamily, false ); } );
        };

        if( auto it = std::find_if( families.begin(), families.end(), there ); it != families.end() )
            wanted = *it;
    }

    wxString file;

    if( Fontconfig()->FindFont( wanted, file, *aIndex, aBold != 0, aItalic != 0, nullptr )
        == FONTCONFIG::FF_RESULT::FF_ERROR )
    {
        return nullptr;
    }

    return strdup( std::string( file.ToUTF8() ).c_str() );
}


void FONTCONFIG::ListFonts( std::vector<std::string>& aFonts, const std::string& aDesiredLang,
                            const std::vector<wxString>* aEmbeddedFiles, bool aForce )
{
    if( m_fontInfoCache.empty() || m_fontCacheLastLang != aDesiredLang || aForce )
    {
        m_fontInfoCache.clear();

        std::vector<FACE> faces;

        if( aEmbeddedFiles )
        {
            for( const wxString& file : *aEmbeddedFiles )
                addFile( faces, std::string( file.ToUTF8() ) );
        }

        {
            std::lock_guard lock( g_mutex );
            ensureScanned();
            faces.insert( faces.end(), g_faces.begin(), g_faces.end() );
        }

        for( const FACE& face : faces )
        {
            std::string family( face.family.ToUTF8() );
            FONTINFO    info( face.file, std::string( face.style.ToUTF8() ), family );
            auto        it = m_fontInfoCache.find( family );

            if( it == m_fontInfoCache.end() )
                m_fontInfoCache.emplace( family, info );
            else
                it->second.Children().push_back( info );
        }

        m_fontCacheLastLang = aDesiredLang;
    }

    for( const auto& [family, info] : m_fontInfoCache )
        aFonts.push_back( info.Family() );
}


// Declared private in include/font/fontconfig.h; only the Fontconfig-backed implementation
// uses them, but they must exist for the class to be complete.
bool FONTCONFIG::isLanguageMatch( const wxString& aSearchLang, const wxString& aSupportedLang )
{
    return aSearchLang.Lower() == aSupportedLang.Lower();
}


void FONTCONFIG::getAllFamilyStrings( FONTCONFIG_PAT&                               aPat,
                                      std::unordered_map<std::string, std::string>& aFamStringMap )
{
}


std::string FONTCONFIG::getFamilyStringByLang( FONTCONFIG_PAT& aPat, const wxString& aDesiredLang )
{
    return std::string();
}


std::string FONTCONFIG::getFcString( FONTCONFIG_PAT& aPat, const char* aObj, int aIdx )
{
    return std::string();
}
