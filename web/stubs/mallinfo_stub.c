// SPDX-License-Identifier: AGPL-3.0-or-later
// mallinfo() for OpenCASCADE's memory report (OSD_MemInfo, which the core with OCCT links:
// kicad-web-core-mcad). The cores allocate with mimalloc (-sMALLOC=mimalloc), and Emscripten's
// mallinfo() comes only with its dlmalloc. The report is informational: no figures, all zero.
// Built into build/wasm/sysroot/lib/libmallinfo.a by scripts/wasm/deps.sh.

#include <malloc.h>
#include <string.h>

struct mallinfo mallinfo( void )
{
    struct mallinfo info;
    memset( &info, 0, sizeof( info ) );
    return info;
}
