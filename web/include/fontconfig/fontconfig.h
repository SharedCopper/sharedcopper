// SPDX-License-Identifier: AGPL-3.0-or-later
// KiCadWeb stub: types only. include/font/fontconfig.h includes this header, but the web core
// replaces the code that calls Fontconfig (common/font/fontconfig.cpp) with its own lookup
// over fonts in the virtual filesystem, so no Fontconfig function is ever declared here.
#ifndef KICADWEB_FONTCONFIG_H
#define KICADWEB_FONTCONFIG_H

typedef unsigned char FcChar8;
typedef struct _FcPattern FcPattern;
typedef struct _FcConfig FcConfig;
typedef struct _FcFontSet FcFontSet;
typedef struct _FcObjectSet FcObjectSet;

#endif
