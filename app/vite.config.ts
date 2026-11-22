// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from "vite";

// The core uses SharedArrayBuffer (pthreads), which needs a cross-origin isolated page.
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

export default defineConfig({
  server: { headers: isolation },
  preview: { headers: isolation },
  worker: { format: "es" },
  build: {
    target: "es2022",
    // index.html: the board page (editor / viewer); boards.html: the board list the server shows at /
    rollupOptions: { input: { index: "index.html", boards: "boards.html" } },
  },
});
