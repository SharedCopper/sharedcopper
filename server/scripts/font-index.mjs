// SPDX-License-Identifier: AGPL-3.0-or-later
// The pinned fonts' index (web/font/fontconfig_web.cpp's SHAREDCOPPER_FontIndex) as the server serves it at
// /fonts/index.tsv, for what serves the app without the server: `scripts/app-assets.sh` and the browser
// tests' own file servers (app/test/*.mjs). Prints it.
//
//   node font-index.mjs <core dir> <fonts dir>

import { loadCore } from "../src/core.ts";

const [coreDir, fontsDir] = process.argv.slice(2);
if (!coreDir || !fontsDir) throw new Error("usage: font-index.mjs <core dir> <fonts dir>");
const index = (await loadCore({ coreDir, fontsDir })).fontIndex();
if (!index) throw new Error(`no fonts in ${fontsDir}`);
process.stdout.write(index, () => process.exit(0));
