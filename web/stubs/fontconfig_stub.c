// SPDX-License-Identifier: AGPL-3.0-or-later
// Stand-in for the Fontconfig functions thirdparty/nanosvg calls (declared in
// web/include/fontconfig/fontconfig.h). The browser has no Fontconfig; font lookup for KiCad
// text goes through web/font/fontconfig_web.cpp instead. Here every match fails, so nanosvg
// renders no SVG text. Built into build/wasm/sysroot/lib/libfontconfig.a by scripts/wasm/deps.sh.

#include <fontconfig/fontconfig.h>
#include <stdlib.h>

struct _FcPattern
{
    int unused;
};

FcPattern* FcPatternCreate( void )
{
    return (FcPattern*) calloc( 1, sizeof( FcPattern ) );
}

void FcPatternDestroy( FcPattern* p )
{
    free( p );
}

FcBool FcPatternAddInteger( FcPattern* p, const char* object, int i )
{
    return FcTrue;
}

FcBool FcPatternAddString( FcPattern* p, const char* object, const FcChar8* s )
{
    return FcTrue;
}

FcResult FcPatternGetInteger( const FcPattern* p, const char* object, int n, int* i )
{
    return FcResultNoMatch;
}

FcResult FcPatternGetString( const FcPattern* p, const char* object, int n, FcChar8** s )
{
    return FcResultNoMatch;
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
    if( result )
        *result = FcResultNoMatch;

    return NULL;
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
