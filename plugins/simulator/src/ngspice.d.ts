// SPDX-License-Identifier: AGPL-3.0-or-later
//
// ngspice, as scripts/wasm/spice.sh builds it (app/plugin-bundles.ts puts it into the plugin's script).

declare module "@sharedcopper/ngspice" {
  const factory: import("./engine").NgspiceFactory;
  export default factory;
}
