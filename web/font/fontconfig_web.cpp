/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb replacement for KiCad common/font/fontconfig.cpp (Copyright The KiCad Developers,
 * GPL-3.0-or-later). A browser has no Fontconfig and no system font directories, so this
 * implements the same FONTCONFIG interface over a small font index:
 *
 *  - every font file in the directories listed in $KICAD_WEB_FONT_DIRS (colon-separated,
 *    default "/fonts"), which the host mounts into the virtual filesystem, and
 *  - the embedded font files a document passes in (aEmbeddedFiles).
 *
 * Family and style names come from FreeType, and the bold/italic classification and the
 * result codes follow KiCad's Fontconfig implementation, so callers see the same behaviour.
 * Matching is simpler than Fontconfig's (no substitution rules, aliases or per-language
 * names): an exact family match wins, otherwise the first font in the index is the
 * substitute. Parity with the native oracle is tracked as risk R6 in docs/build/m0-recipe.md.
 * Built through KiCad patch 0005 (KICAD_WEB_LAYER), so it stays under KiCad's license.
 */

#include <font/fontconfig.h>

#include <algorithm>
#include <cstdlib>
#include <mutex>
#include <string>
#include <vector>

#include <dirent.h>

#include <ft2build.h>
#include FT_FREETYPE_H

#include <wx/intl.h>
#include <wx/string.h>

#include <reporter.h>

using namespace fontconfig;

namespace
{
struct FACE
{
    std::string file;
    int         index = 0;
    wxString    family;
    wxString    style;
};

std::mutex        g_mutex;
std::vector<FACE> g_faces;     // scanned directories
bool              g_scanned = false;


void addFile( std::vector<FACE>& aOut, const std::string& aPath )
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
            aOut.push_back( { aPath, static_cast<int>( i ), wxString::FromUTF8( face->family_name ),
                              wxString::FromUTF8( face->style_name ? face->style_name : "" ) } );
        }

        FT_Done_Face( face );
    }
}


void scanDir( const std::string& aDir )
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
            scanDir( path );
        else
            names.push_back( path );
    }

    closedir( dir );

    // Directory order is not stable across filesystems; sort so results are deterministic.
    std::sort( names.begin(), names.end() );

    for( const std::string& path : names )
        addFile( g_faces, path );
}


void ensureScanned()
{
    if( g_scanned )
        return;

    g_scanned = true;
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


static FONTCONFIG* g_config = nullptr;

REPORTER* FONTCONFIG::s_reporter = nullptr;


wxString FONTCONFIG::Version()
{
    return wxS( "kicadweb-index" );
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

    // Best match: same family, then fewest style mismatches. Ties keep index order.
    const FACE* best = nullptr;
    int         bestScore = -1;

    for( const FACE& face : candidates )
    {
        bool hasBold, hasItal;
        styleFlags( face.style, aBold, hasBold, hasItal );

        int score = 0;

        if( face.family.Lower().StartsWith( lowerName ) )
            score += 4;

        score += ( hasBold == aBold ) ? 2 : 0;
        score += ( hasItal == aItalic ) ? 1 : 0;

        if( score > bestScore )
        {
            best = &face;
            bestScore = score;
        }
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
