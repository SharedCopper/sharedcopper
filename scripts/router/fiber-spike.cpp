// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Router approach (a) spike: can KiCad's tool coroutines (libcontext, coroutine.h) run on
// Emscripten fibers in our build configuration? A tool's Wait() is a stack switch out of the tool
// and back; KiCad code throws C++ exceptions across such frames. This program does both: it
// switches into a fiber, the fiber yields twice (as Wait() would), throws and catches an exception
// inside the fiber, and finishes. Built by scripts/router/fiber-spike.sh with our exception and
// thread flags plus each stack-switching mode Emscripten offers.

#include <emscripten/fiber.h>

#include <cstdio>
#include <cstdlib>
#include <stdexcept>

namespace
{
emscripten_fiber_t g_main;
emscripten_fiber_t g_tool;
int                g_events = 0;

alignas( 16 ) char g_toolStack[256 * 1024];
alignas( 16 ) char g_toolAsyncify[64 * 1024];
alignas( 16 ) char g_mainAsyncify[64 * 1024];

void waitForEvent()
{
    emscripten_fiber_swap( &g_tool, &g_main );
}

void toolMain( void* )
{
    for( int i = 0; i < 2; i++ )
    {
        waitForEvent();
        std::printf( "tool: got event %d\n", g_events );
    }

    try
    {
        throw std::runtime_error( "thrown inside the fiber" );
    }
    catch( const std::exception& e )
    {
        std::printf( "tool: caught '%s'\n", e.what() );
    }

    emscripten_fiber_swap( &g_tool, &g_main );
}
} // namespace


int main()
{
    emscripten_fiber_init_from_current_context( &g_main, g_mainAsyncify, sizeof( g_mainAsyncify ) );
    emscripten_fiber_init( &g_tool, toolMain, nullptr, g_toolStack, sizeof( g_toolStack ), g_toolAsyncify,
                           sizeof( g_toolAsyncify ) );

    for( g_events = 0; g_events < 3; g_events++ )
        emscripten_fiber_swap( &g_main, &g_tool );

    std::printf( "main: done, %d events dispatched\n", g_events );
    return 0;
}
