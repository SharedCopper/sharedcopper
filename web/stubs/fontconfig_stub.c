// SPDX-License-Identifier: AGPL-3.0-or-later
// Stand-in for the Fontconfig functions thirdparty/nanosvg calls to draw an SVG's text (declared in
// web/include/fontconfig/fontconfig.h). The browser has no Fontconfig: a font is found as KiCad's own texts find
// theirs, by web/font/fontconfig_web.cpp. A module without that one draws no SVG text. Built into
// build/wasm/sysroot/lib/libfontconfig.a by scripts/wasm/deps.sh.

#include <fontconfig/fontconfig.h>
#include <stdlib.h>
#include <string.h>

__attribute__( ( weak ) ) char* sharedcopper_match_font( const char* families, int bold, int italic, int* index );

struct _FcPattern
{
    char* families;    // one per line, the one asked for first
    int   weight;
    int   slant;
    char* file;        // a match's
    int   index;
};

FcPattern* FcPatternCreate( void )
{
    FcPattern* p = (FcPattern*) calloc( 1, sizeof( FcPattern ) );

    if( p )
        p->weight = FC_WEIGHT_REGULAR;

    return p;
}

void FcPatternDestroy( FcPattern* p )
{
    if( !p )
        return;

    free( p->families );
    free( p->file );
    free( p );
}

FcBool FcPatternAddInteger( FcPattern* p, const char* object, int i )
{
    if( strcmp( object, FC_WEIGHT ) == 0 )
        p->weight = i;
    else if( strcmp( object, FC_SLANT ) == 0 )
        p->slant = i;

    return FcTrue;
}

FcBool FcPatternAddString( FcPattern* p, const char* object, const FcChar8* s )
{
    if( strcmp( object, FC_FAMILY ) != 0 )
        return FcTrue;

    const size_t had = p->families ? strlen( p->families ) : 0;
    const size_t more = strlen( (const char*) s );
    char*        all = (char*) realloc( p->families, had + more + 2 );

    if( !all )
        return FcFalse;

    memcpy( all + had, s, more );
    memcpy( all + had + more, "\n", 2 );
    p->families = all;
    return FcTrue;
}

FcResult FcPatternGetInteger( const FcPattern* p, const char* object, int n, int* i )
{
    if( n != 0 || !p->file || strcmp( object, FC_INDEX ) != 0 )
        return FcResultNoMatch;

    *i = p->index;
    return FcResultMatch;
}

FcResult FcPatternGetString( const FcPattern* p, const char* object, int n, FcChar8** s )
{
    if( n != 0 || !p->file || strcmp( object, FC_FILE ) != 0 )
        return FcResultNoMatch;

    *s = (FcChar8*) p->file;
    return FcResultMatch;
}

FcBool FcConfigSubstitute( FcConfig* config, FcPattern* p, FcMatchKind kind )
{
    return FcTrue;
}

void FcDefaultSubstitute( FcPattern* pattern )
{
}

FcPattern* FcFontMatch( FcConfig* config, FcPattern* p, FcResult* result )
{
    FcPattern* match = sharedcopper_match_font ? FcPatternCreate() : NULL;

    if( match )
    {
        // (Semibold, 180, and up: halfway between regular and bold)
        match->file = sharedcopper_match_font( p->families ? p->families : "", p->weight > 140,
                                               p->slant > FC_SLANT_ROMAN, &match->index );

        if( !match->file )
        {
            FcPatternDestroy( match );
            match = NULL;
        }
    }

    if( result )
        *result = match ? FcResultMatch : FcResultNoMatch;

    return match;
}

// Same piecewise-linear OpenType (100..1000) to Fontconfig (0..215) weight map as Fontconfig.
int FcWeightFromOpenType( int ot )
{
    static const int map[][2] = { { 0, 0 },     { 100, 0 },    { 200, 40 },  { 300, 50 },
                                  { 350, 55 },  { 380, 75 },   { 400, 80 },  { 500, 100 },
                                  { 600, 180 }, { 700, 200 },  { 800, 205 }, { 900, 210 },
                                  { 1000, 215 } };
    const int n = (int) ( sizeof( map ) / sizeof( map[0] ) );

    if( ot < 0 )
        return -1;

    if( ot > 1000 )
        ot = 1000;

    for( int i = 1; i < n; ++i )
    {
        if( ot <= map[i][0] )
        {
            int x0 = map[i - 1][0], y0 = map[i - 1][1], x1 = map[i][0], y1 = map[i][1];
            return y0 + ( ot - x0 ) * ( y1 - y0 ) / ( x1 - x0 );
        }
    }

    return 215;
}

// UTF-8 decode of one code point; returns bytes consumed or -1 on malformed input.
int FcUtf8ToUcs4( const FcChar8* s, FcChar32* dst, int len )
{
    if( len <= 0 )
        return 0;

    FcChar8  c = s[0];
    int      extra;
    FcChar32 result;

    if( c < 0x80 )
    {
        *dst = c;
        return 1;
    }
    else if( ( c & 0xe0 ) == 0xc0 )
    {
        result = c & 0x1f;
        extra = 1;
    }
    else if( ( c & 0xf0 ) == 0xe0 )
    {
        result = c & 0x0f;
        extra = 2;
    }
    else if( ( c & 0xf8 ) == 0xf0 )
    {
        result = c & 0x07;
        extra = 3;
    }
    else
    {
        return -1;
    }

    if( extra >= len )
        return -1;

    for( int i = 1; i <= extra; ++i )
    {
        if( ( s[i] & 0xc0 ) != 0x80 )
            return -1;

        result = ( result << 6 ) | ( s[i] & 0x3f );
    }

    *dst = result;
    return extra + 1;
}
