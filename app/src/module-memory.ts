// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The memory a module of KiCad's code runs in, made here rather than by the module's own glue. Its threads share it, and a
// browser may set aside a shared memory's whole maximum as it makes one: an iPhone or iPad refuses the 4 GB the modules are
// built with (WebKit bug 255103), however little of it a board would use. So it asks for less when it has to.

const PAGE = 65536;
const MB = (1024 * 1024) / PAGE;

/** The most a module may grow to, in MB, largest first (the first is what they're built with, core-harness/CMakeLists.txt). */
const LIMITS_MB = [4096, 2048, 1024, 512];

/** What the modules start with, in MB: the core's INITIAL_MEMORY, and the smaller modules'. */
export const CORE_MB = 256;
export const SMALL_MB = 128;

/** A module's option with its memory (Emscripten's `wasmMemory`), starting at @a initialMb. */
export function moduleMemory(
  initialMb: number,
  make: (d: WebAssembly.MemoryDescriptor) => WebAssembly.Memory = (d) => new WebAssembly.Memory(d),
): { wasmMemory: WebAssembly.Memory } {
  for (const limit of LIMITS_MB) {
    try {
      return { wasmMemory: make({ initial: initialMb * MB, maximum: limit * MB, shared: true }) };
    } catch (e) {
      // (RangeError: no room for it)
      if (!(e instanceof RangeError)) throw e;
    }
  }
  throw new Error("This browser has too little memory free. Close other tabs or apps, then reload the page.");
}
