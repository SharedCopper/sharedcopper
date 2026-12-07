// SPDX-License-Identifier: AGPL-3.0-or-later
// Stand-in for the GLU tessellator that KiCad's OpenGL GAL (common/gal/opengl/opengl_gal.cpp)
// and its VRML exporter (common/io/idf/vrml_layer.cpp) call. Emscripten ships no GLU. The headless
// core never creates an OpenGL canvas and doesn't offer the VRML export (core-harness/src/
// pcb_exports_3d.cpp), so each entry point aborts with its name; the browser viewer (M1) renders
// through the RHI/WebGPU path instead.
// Built into build/wasm/sysroot/lib/libGLU.a by scripts/wasm/deps.sh.

#include <GL/glu.h>
#include <stdio.h>
#include <stdlib.h>

static void unavailable( const char* aName )
{
    fprintf( stderr, "KiCad web core: %s (GLU) is not available\n", aName );
    abort();
}

GLUtesselator* gluNewTess( void )
{
    unavailable( "gluNewTess" );
    return NULL;
}

void gluDeleteTess( GLUtesselator* tess ) { (void) tess; unavailable( "gluDeleteTess" ); }

void gluTessBeginPolygon( GLUtesselator* tess, GLvoid* data )
{
    (void) tess; (void) data; unavailable( "gluTessBeginPolygon" );
}

void gluTessBeginContour( GLUtesselator* tess ) { (void) tess; unavailable( "gluTessBeginContour" ); }
void gluTessEndContour( GLUtesselator* tess ) { (void) tess; unavailable( "gluTessEndContour" ); }
void gluTessEndPolygon( GLUtesselator* tess ) { (void) tess; unavailable( "gluTessEndPolygon" ); }

void gluTessProperty( GLUtesselator* tess, GLenum which, GLdouble data )
{
    (void) tess; (void) which; (void) data; unavailable( "gluTessProperty" );
}

void gluTessVertex( GLUtesselator* tess, GLdouble* location, GLvoid* data )
{
    (void) tess; (void) location; (void) data; unavailable( "gluTessVertex" );
}

void gluTessCallback( GLUtesselator* tess, GLenum which, _GLUfuncptr CallBackFunc )
{
    (void) tess; (void) which; (void) CallBackFunc; unavailable( "gluTessCallback" );
}

void gluTessNormal( GLUtesselator* tess, GLdouble valueX, GLdouble valueY, GLdouble valueZ )
{
    (void) tess; (void) valueX; (void) valueY; (void) valueZ; unavailable( "gluTessNormal" );
}

const GLubyte* gluErrorString( GLenum error )
{
    (void) error;
    unavailable( "gluErrorString" );
    return NULL;
}
