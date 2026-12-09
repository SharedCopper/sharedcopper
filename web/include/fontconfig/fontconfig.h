// SPDX-License-Identifier: AGPL-3.0-or-later
// SharedCopper stand-in for <fontconfig/fontconfig.h>: the subset of the Fontconfig API that the web
// core's sources mention, with Fontconfig's own names and signatures.
//
// - include/font/fontconfig.h needs only the types; the web core replaces the code that queries
//   Fontconfig (common/font/fontconfig.cpp) with web/font/fontconfig_web.cpp (patch 0005).
// - thirdparty/nanosvg (SVG text) calls the functions below. They are implemented in
//   web/stubs/fontconfig_stub.c as "no fonts available": matching always fails, so nanosvg
//   draws no SVG text. SVG import is an editor feature, not part of the headless core.
#ifndef SHAREDCOPPER_FONTCONFIG_H
#define SHAREDCOPPER_FONTCONFIG_H

#ifdef __cplusplus
extern "C" {
#endif

typedef unsigned char  FcChar8;
typedef unsigned short FcChar16;
typedef unsigned int   FcChar32;
typedef int            FcBool;

#define FcFalse 0
#define FcTrue  1

#define FC_MAJOR    2
#define FC_MINOR    15
#define FC_REVISION 0

#define FC_FAMILY     "family"
#define FC_FAMILYLANG "familylang"
#define FC_STYLE      "style"
#define FC_SLANT      "slant"
#define FC_WEIGHT     "weight"
#define FC_FILE       "file"
#define FC_INDEX      "index"
#define FC_LANG       "lang"
#define FC_OUTLINE    "outline"

#define FC_WEIGHT_REGULAR 80
#define FC_WEIGHT_BOLD    200
#define FC_SLANT_ROMAN    0
#define FC_SLANT_ITALIC   100

typedef enum _FcResult
{
    FcResultMatch,
    FcResultNoMatch,
    FcResultTypeMismatch,
    FcResultNoId,
    FcResultOutOfMemory
} FcResult;

typedef enum _FcMatchKind
{
    FcMatchPattern,
    FcMatchFont,
    FcMatchScan
} FcMatchKind;

typedef struct _FcPattern   FcPattern;
typedef struct _FcConfig    FcConfig;
typedef struct _FcObjectSet FcObjectSet;
typedef struct _FcLangSet   FcLangSet;

typedef struct _FcFontSet
{
    int         nfont;
    int         sfont;
    FcPattern** fonts;
} FcFontSet;

FcPattern* FcPatternCreate( void );
void       FcPatternDestroy( FcPattern* p );
FcBool     FcPatternAddInteger( FcPattern* p, const char* object, int i );
FcBool     FcPatternAddString( FcPattern* p, const char* object, const FcChar8* s );
FcResult   FcPatternGetInteger( const FcPattern* p, const char* object, int n, int* i );
FcResult   FcPatternGetString( const FcPattern* p, const char* object, int n, FcChar8** s );
FcBool     FcConfigSubstitute( FcConfig* config, FcPattern* p, FcMatchKind kind );
void       FcDefaultSubstitute( FcPattern* pattern );
FcPattern* FcFontMatch( FcConfig* config, FcPattern* p, FcResult* result );
int        FcWeightFromOpenType( int ot_weight );
int        FcUtf8ToUcs4( const FcChar8* src_orig, FcChar32* dst, int len );

#ifdef __cplusplus
}
#endif

#endif
