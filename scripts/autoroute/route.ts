// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Autoroute a .kicad_pcb from the command line (plans/autoroute.md), no browser: the routed board is
// written to --out. Two ways to run the router:
//
//   --server <url>   a SharedCopper server routes it (POST /api/autoroute: its routers, its core);
//                    nothing to install here but Node
//   --local          here: KiCad's core (--core <dir with kicad-web-core.mjs/.wasm>) for the Specctra
//                    conversion and the router: Freerouting (--jar freerouting-<version>.jar, --java
//                    <launcher>) or SharedCopper Router (--router-bin <sharedcopper-router>)
//
//   node scripts/autoroute/route.ts <board.kicad_pcb> --out <routed.kicad_pcb>
//     (--server <url> | --local --core <dir> (--jar <jar> --java <java> | --router sharedcopper --router-bin <program>))
//     [--router freerouting|sharedcopper]  (default: the server's default; Freerouting with --local)
//     [--pro <board.kicad_pro>]  (default: next to the board, if there)
//     [--passes N] [--time-limit <seconds>] [--nets A,B,...] [--reroute] [--no-optimize]
//     [--threads N] [--heap 4g] [--result <result.json>] [--require-complete] [--skip-broken-rules]
//
// --reroute: the existing tracks may be replaced (default: they stay as they are). SharedCopper Router has
// no --reroute, --passes or --no-optimize: asking it for one is an error. Custom rules that KiCad can't
// read are an error too, unless --skip-broken-rules says to route without them. Progress goes to
// stderr. Exit status: 0 routed (the board written), 3 routed but connections are left
// (--require-complete), 1 failed, 2 bad arguments.
//
// Node 22.18+ (type stripping).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import type { AutorouteOptions, AutorouteProgress } from "../../app/src/collab/protocol.ts";
import { isRouterId, type Router } from "../../server/src/router/router.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string", short: "o" },
    pro: { type: "string" },
    server: { type: "string" },
    local: { type: "boolean", default: false },
    core: { type: "string" },
    jar: { type: "string" },
    java: { type: "string" },
    router: { type: "string" },
    "router-bin": { type: "string" },
    passes: { type: "string" },
    "time-limit": { type: "string" },
    nets: { type: "string" },
    reroute: { type: "boolean", default: false },
    "no-optimize": { type: "boolean", default: false },
    threads: { type: "string" },
    heap: { type: "string", default: "4g" },
    result: { type: "string" },
    "require-complete": { type: "boolean", default: false },
    "skip-broken-rules": { type: "boolean", default: false },
  },
});

function fail(msg: string, code = 2): never {
  console.error(`error: ${msg}`);
  process.exit(code);
}

const input = positionals[0];
if (positionals.length !== 1 || !input) fail("one board file (.kicad_pcb) is required");
if (!values.out) fail("--out <routed.kicad_pcb> is required");
if (!values.server === !values.local) fail("give --server <url> or --local");
const num = (name: string, v: string | undefined) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) fail(`--${name} must be a positive number (got ${JSON.stringify(v)})`);
  return n;
};
if (values.router !== undefined && !isRouterId(values.router)) fail(`--router must be freerouting or sharedcopper (got ${JSON.stringify(values.router)})`);
const options: AutorouteOptions = {
  router: values.router,
  passes: num("passes", values.passes),
  timeLimit: num("time-limit", values["time-limit"]),
  nets: values.nets ? values.nets.split(",").map((n) => n.trim()).filter(Boolean) : undefined,
  keepExisting: !values.reroute,
  optimize: !values["no-optimize"],
  skipBrokenRules: values["skip-broken-rules"],
};
const pcb = readFileSync(input);
const proPath = values.pro ?? join(dirname(input), basename(input).replace(/\.kicad_pcb$/i, ".kicad_pro"));
const pro = existsSync(proPath) ? readFileSync(proPath) : null;
if (values.pro && !pro) fail(`no project file ${values.pro}`);
const stem = basename(input).replace(/\.kicad_pcb$/i, "");

const t0 = performance.now();
const progress = (p: AutorouteProgress) =>
  console.error(`[${((performance.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${p.message}${p.violations !== undefined ? `, ${p.violations} violations` : ""}`);

interface Done {
  added: number;
  removed: number;
  kept: number;
  skipped: number;
  unconnected: number;
  router: string;
  warnings: string[];
  ms: number;
  last: AutorouteProgress | null;
}

async function viaServer(server: string): Promise<{ done: Done; pcb: Uint8Array }> {
  const form = new FormData();
  form.set("pcb", new Blob([pcb]), basename(input));
  if (pro) form.set("pro", new Blob([pro]), basename(proPath));
  form.set("options", JSON.stringify(options));
  const abort = new AbortController();
  process.once("SIGINT", () => abort.abort());
  const res = await fetch(new URL("/api/autoroute", server), { method: "POST", body: form, signal: abort.signal });
  if (!res.ok || !res.body) fail(`${server}: ${res.status} ${await res.text()}`, 1);
  let buffered = "";
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    buffered += chunk;
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const m = JSON.parse(line) as { progress?: AutorouteProgress; done?: Done; pcb?: string; error?: string };
      if (m.progress) progress(m.progress);
      if (m.error) fail(m.error, 1);
      if (m.done && m.pcb) return { done: m.done, pcb: Buffer.from(m.pcb, "base64") };
    }
  }
  fail(`${server} closed the response before the result`, 1);
}

/** The router --local runs. */
async function localRouter(): Promise<Router> {
  const threads = num("threads", values.threads) ?? Math.max(1, availableParallelism() - 1);
  if (values.router === "sharedcopper") {
    if (!values["router-bin"]) fail("--local --router sharedcopper needs --router-bin");
    const { sharedCopperRouterAt } = await import("../../server/src/router/sharedcopper.ts");
    return sharedCopperRouterAt(values["router-bin"], threads);
  }
  if (!values.jar || !values.java) fail("--local with Freerouting needs --jar and --java");
  const { FreeroutingRouter } = await import("../../server/src/router/freerouting.ts");
  const version = /freerouting-(\d+\.\d+\.\d+)\.jar$/.exec(values.jar)?.[1];
  if (!version) fail(`--jar must be the release jar, freerouting-<version>.jar (got ${values.jar})`);
  return new FreeroutingRouter({ java: values.java, jar: values.jar, version, maxHeap: values.heap, threads });
}

async function locally(): Promise<{ done: Done; pcb: Uint8Array }> {
  if (!values.core) fail("--local needs --core");
  const { autoroute, Routers } = await import("../../server/src/router/router.ts");
  const router = new Routers([await localRouter()]).pick(options);
  const { loadCore } = await import("../../server/src/core.ts");
  const { coreBoardSide } = await import("../../server/src/router/board-side.ts");
  const core = await loadCore({ coreDir: values.core });
  const abort = new AbortController();
  process.once("SIGINT", () => abort.abort());
  const board = { pcb: new Uint8Array(pcb), pro: pro ? new Uint8Array(pro) : null, stem, seq: 0 };
  const r = await autoroute(coreBoardSide(core), router, () => board, options, progress, abort.signal, { save: true });
  const { added, removed, kept, skipped, unconnected } = r.imported;
  return { done: { added, removed, kept, skipped, unconnected, router: router.name, warnings: r.warnings, ms: r.route.ms, last: r.route.last }, pcb: r.imported.pcb! };
}

try {
  const { done, pcb: routed } = values.server ? await viaServer(values.server) : await locally();
  writeFileSync(values.out, routed);
  if (values.result) writeFileSync(values.result, JSON.stringify(done, null, 1));
  console.error(
    `${done.router}: added ${done.added}, replaced ${done.removed}, kept ${done.kept} tracks and vias; ` +
      `${done.unconnected} unconnected; ${(done.ms / 1000).toFixed(0)} s routing -> ${values.out}`,
  );
  process.exit(values["require-complete"] && done.unconnected > 0 ? 3 : 0);
} catch (e) {
  fail((e as Error)?.message ?? String(e), 1);
}
