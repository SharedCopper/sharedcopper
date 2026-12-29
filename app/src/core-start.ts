// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Starting KiCad's core in a page's Worker, and the renderer this browser draws with: every page with a canvas.

import type { CoreClient } from "./client";
import type { Renderer } from "./protocol";

/** Load a build of the core (core-harness/CMakeLists.txt): kicad-web-core, or kicad-web-board without the schematic; or the
 *  Gerber viewer's module, in a Worker of its own (gerber/gerber.worker.ts). */
export function startCore(client: CoreClient, module: "kicad-web-core" | "kicad-web-board" | "kicad-web-gerber") {
  const base = new URL(import.meta.env.BASE_URL, location.href);
  return client.request("sharedcopper.core.v1.Init", {
    coreUrl: new URL(`core/${module}.mjs`, base).href,
    wasmUrl: new URL(`core/${module}.wasm`, base).href,
    fontsUrl: new URL("fonts/", base).href,
    threads: Math.min(8, navigator.hardwareConcurrency || 4),
    loseGpuAt: Number(new URLSearchParams(location.search).get("loseGpuAt")) || undefined,
  });
}

export const RENDERER_KEY = "sharedcopper.renderer";

/** What to draw with: ?renderer=, or the settings' choice. */
export function savedRenderer(): Renderer {
  const asked = new URLSearchParams(location.search).get("renderer");
  if (asked === "webgpu" || asked === "cairo") return asked;
  try {
    const saved = localStorage.getItem(RENDERER_KEY);
    if (saved === "webgpu" || saved === "cairo") return saved;
  } catch {
    // storage blocked: default
  }
  // WebGPU falls back to Cairo where the browser has none
  return "webgpu";
}
