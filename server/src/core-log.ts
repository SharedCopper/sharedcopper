// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a wasm module (the core, the importer, the model loader) says, as the server passes it to Emscripten's
// module factory. KiCad's asserts and wx log lines (printErr) stay out of the server's log unless
// SHAREDCOPPER_CORE_LOG is set, but an abort or a call to exit() always says so: Emscripten writes those
// through printErr too, and a quiet one hid why a server or a job ended.

/** Emscripten module arguments for the module named @a name. */
export function coreModuleArgs(name: string): object {
  const quiet = !process.env.SHAREDCOPPER_CORE_LOG;
  return {
    ...(quiet ? { printErr: () => {} } : {}),
    onAbort: (what: unknown) => console.error(`${name}: aborted: ${String(what)}`),
    onExit: (code: number) => console.error(`${name}: exit(${code}) called`),
  };
}
