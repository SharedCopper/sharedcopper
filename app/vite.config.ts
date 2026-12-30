// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from "vite";
import { guidePlugin } from "./guide-plugin";
import { iconPlugin } from "./icon-plugin";
import { pluginBundles } from "./plugin-bundles";
import { pointerPlugin } from "./pointer-plugin";

// The core uses SharedArrayBuffer (pthreads), which needs a cross-origin isolated page.
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

export default defineConfig({
  // The user guide's pages (../docs/guide/*.md) are modules (guide-plugin.ts), and so are the tool pointers' images
  // (pointer-plugin.ts); the HTML's icons are drawn from src/icons.ts (icon-plugin.ts); ../plugins has the plugins that
  // come with the app (plugin-bundles.ts)
  plugins: [guidePlugin(), iconPlugin(), pointerPlugin(), pluginBundles({ calculator: { "calc.wasm": "/core/kicad-web-calc.wasm" }, simulator: { "ngspice.wasm": "/core/ngspice.wasm" } })],
  server: { headers: isolation, fs: { allow: [".", "../docs/guide", "../plugins", "../python.lock"] } },
  preview: { headers: isolation },
  worker: { format: "es" },
  build: {
    target: "es2022",
    // index.html: the board page (editor / viewer); boards.html: the home page the server shows at / (and /new);
    // account.html: the account pages (sign in, settings, an org's page, a repo's settings: src/pages/);
    // docs.html: the user guide at /docs (src/docs/); library.html: the library editor (src/library/);
    // drawing-sheet.html: the drawing sheet editor (src/sheet/);
    // gerbers.html: the Gerber viewer at /gerbers (src/gerber/)
    rollupOptions: { input: { index: "index.html", boards: "boards.html", account: "account.html", docs: "docs.html", library: "library.html", "drawing-sheet": "drawing-sheet.html", gerbers: "gerbers.html" } },
  },
});
