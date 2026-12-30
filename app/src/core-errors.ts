// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What KiCad's code throws, as errors with their text. A C++ exception that reaches JavaScript is a bare
// WebAssembly.Exception, which says nothing about itself; the module can read its text (Emscripten's
// EXPORT_EXCEPTION_HANDLING_HELPERS, core-harness/CMakeLists.txt). Used by the pages and by the server.

interface Helpers {
  /** The C++ type, and what() for a std::exception. */
  getExceptionMessage?(e: unknown): [type: string, message?: string];
  decrementExceptionRefcount?(e: unknown): void;
}

const isCpp = (e: unknown) => Object.prototype.toString.call(e) === "[object WebAssembly.Exception]";

/** What @a module's code threw, as an Error with its text; anything else as it is. */
export function spoken(module: object, e: unknown): unknown {
  const { getExceptionMessage, decrementExceptionRefcount } = module as Helpers;
  if (!isCpp(e) || !getExceptionMessage) return e;
  const [type, message] = getExceptionMessage(e);
  decrementExceptionRefcount?.(e);
  return new Error(message || `KiCad's code threw ${type}`);
}

/** @a module, whose functions from here on throw errors that say what went wrong. */
export function withSpokenErrors<T extends object>(module: T): T {
  // (Embind's functions are plain properties of the module; those with an underscore are its own)
  for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(module))) {
    const fn = d.value as unknown;
    if (typeof fn !== "function" || !d.writable || name.startsWith("_") || name.endsWith("ExceptionRefcount") || name === "getExceptionMessage") continue;
    (module as Record<string, unknown>)[name] = (...args: unknown[]) => {
      try {
        return fn(...args);
      } catch (e) {
        throw spoken(module, e);
      }
    };
  }
  return module;
}
