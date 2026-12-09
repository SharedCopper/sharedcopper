// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Linked into a copy of the core by scripts/router/fiber-spike.sh to measure approach (a)'s cost:
// a fiber switch reachable through an indirect call, as a coroutine tool's Wait() is reached from
// TOOL_MANAGER's dispatch (virtual calls). Asyncify then has to instrument every function that may
// be on the stack during a switch.

#include <emscripten/emscripten.h>
#include <emscripten/fiber.h>

namespace
{
void swapProbe( emscripten_fiber_t* aFrom, emscripten_fiber_t* aTo )
{
    emscripten_fiber_swap( aFrom, aTo );
}
} // namespace

using SWAP = void ( * )( emscripten_fiber_t*, emscripten_fiber_t* );

volatile SWAP g_sharedcopperSwap = &swapProbe;

extern "C" EMSCRIPTEN_KEEPALIVE void sharedcopper_fiber_probe( emscripten_fiber_t* aFrom, emscripten_fiber_t* aTo )
{
    g_sharedcopperSwap( aFrom, aTo );
}
