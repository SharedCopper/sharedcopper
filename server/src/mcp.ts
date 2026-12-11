// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Agents over MCP (plans/mcp-agents.md, parity B5): POST /api/mcp, MCP's Streamable HTTP transport, one stateless
// McpServer per request. Only an API token signs in here (Authorization: Bearer scp_...), never a session cookie, so
// a page on another site can't drive it with a signed-in browser; and a request a browser sends from another origin
// is refused. The agent reads what the token's account can read (access.ts), with the account's access.
//
// Tools (read): list_projects, list_boards, board_summary, find_items, get_item; checks: run_drc, run_erc (on a job
// worker, the result shown to everyone in the editor as anyone's check is); render_board (KiCad's `pcb export svg` of a
// side, as a PNG: MCP clients show raster images).

import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { McpServer } from "@modelcontextprotocol/server";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { z } from "zod";
import type { Viewer } from "./access.ts";
import type { DrcMarker } from "../../app/src/collab/protocol.ts";
import type { DocHost } from "./doc-host.ts";
import type { ItemRow } from "./model.ts";
import { SCH_DOC_PREFIX } from "./projects.ts";
import type { DocSession } from "./session.ts";

/** A board as the list shows it (main.ts boardsWithUrls). */
export interface McpBoard {
  id: string;
  name: string;
  title?: string;
  project?: string;
  repo: string;
  url: string;
}

/** A project as the list shows it (main.ts projectsWithUrls). */
export interface McpProject {
  id: string;
  name: string;
  title?: string;
  board?: string | null;
  repo: string;
  url: string;
  gitUrl?: string | null;
}

/** What the MCP endpoint needs from the server (main.ts). */
export interface McpHost {
  /** The token's owner; null without an Authorization header. Throws a 401 for a token that isn't valid. */
  tokenViewer(req: IncomingMessage): Promise<Viewer | null>;
  /** The boards and projects @a req's viewer can read, with their pages' URLs. */
  boards(req: IncomingMessage): Promise<McpBoard[]>;
  projects(req: IncomingMessage): Promise<McpProject[]>;
  /** What @a viewer may do with document @a docId (a board's id). */
  docLevel(viewer: Viewer, docId: string): Promise<"read" | "write" | null>;
  host: DocHost;
  /** The server's public URL: pages' and downloads' links are absolute (null: the request's host, over http). */
  publicUrl: string | null;
  revision: string | null;
}

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

/** A tool's answer: the data as JSON text and as structured content. */
const result = (data: Record<string, unknown>) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }], structuredContent: data });

/** A tool's refusal or failure, said to the agent (MCP's isError: the model reads it and can try again). */
class ToolError extends Error {}
const failed = (e: unknown) => {
  if (!(e instanceof ToolError)) console.error("mcp tool:", e);
  return { content: [{ type: "text" as const, text: String((e as Error).message ?? e) }], isError: true };
};

/** The agent's name in presence and history: the token's name, then its account's (plans/mcp-agents.md). */
export function agentName(v: Viewer): string {
  return v.tokenName ? `${v.tokenName} · ${v.name}` : `${v.name}'s agent`;
}

/** Item classes find_items filters by, as the core names them (KiCad's class names). */
const ITEM_CLASSES = ["FOOTPRINT", "PCB_TRACK", "PCB_ARC", "PCB_VIA", "ZONE", "PCB_SHAPE", "PCB_TEXT", "PCB_TEXTBOX", "PCB_DIMENSION", "PCB_GROUP", "PCB_TARGET"] as const;

/** resvg's wasm, loaded on the first render. */
let resvgReady: Promise<void> | null = null;
const resvg = () => (resvgReady ??= readFile(createRequire(import.meta.url).resolve("@resvg/resvg-wasm/index_bg.wasm")).then((wasm) => initWasm(wasm)));

/** A side as render_board draws it: KiCad's layers (`pcb export svg`), the back seen from behind. */
const SIDES = {
  top: { layers: "Edge.Cuts,F.SilkS,F.Mask,F.Cu", mirror: false },
  bottom: { layers: "Edge.Cuts,B.SilkS,B.Mask,B.Cu", mirror: true },
} as const;
/** KiCad's default board background (the SVG's own background is transparent). */
const BOARD_BACKGROUND = "#001023";

/** nm to mm, rounded to the nanometre. */
const mm = (nm: number | undefined) => (nm === undefined ? undefined : Math.round(nm) / 1e6);

const itemOut = (i: ItemRow) => ({
  kiid: i.kiid,
  class: i.class,
  ...(i.ref ? { ref: i.ref } : {}),
  ...(i.x !== undefined ? { xMm: mm(i.x), yMm: mm(i.y) } : {}),
  ...(i.bbox ? { bboxMm: i.bbox.map((v) => mm(v)) } : {}),
});

function server(d: McpHost, req: IncomingMessage, viewer: Viewer): McpServer {
  const mcp = new McpServer(
    { name: "SharedCopper", version: d.revision ?? "dev" },
    {
      instructions: [
        "SharedCopper is a live, collaborative KiCad editor. Projects hold a schematic and a board; boards can also stand alone.",
        "Start with list_projects or list_boards, then board_summary for a board's footprints and item counts.",
        "Lengths are millimetres; item ids are KiCad KIIDs. You act as your API token's account, with its access.",
      ].join(" "),
    },
  );
  const abs = (path: string) => new URL(path, d.publicUrl ?? `http://${req.headers.host}`).href;

  /** A board the viewer can read, opened for the call (released after @a f). */
  const withBoard = <T>(id: string, f: (doc: DocSession) => T | Promise<T>) => withDoc(id, "board", "list_boards", f);
  /** A document (a board's id, or sch:<project>) the viewer can read, opened for the call (released after @a f). */
  async function withDoc<T>(id: string, what: string, lister: string, f: (doc: DocSession) => T | Promise<T>): Promise<T> {
    const shown = id.replace(SCH_DOC_PREFIX, "");
    const level = await d.docLevel(viewer, id);
    if (!level) throw new ToolError(`no ${what} ${shown} (or your account can't read it): ${lister} lists the ones you can`);
    const lease = await d.host.acquire(id);
    if (!lease) throw new ToolError(`no ${what} ${shown}`);
    try {
      return await f(lease.doc);
    } finally {
      lease.release();
    }
  }

  mcp.registerTool(
    "list_projects",
    {
      title: "List projects",
      description: "The KiCad projects your account can read: id, name, its board's id, its page, and its git remote.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const list = await d.projects(req);
        return result({
          projects: list.map((p) => ({ id: p.id, name: p.title || p.name, file: p.name, board: p.board ?? null, url: abs(p.url), gitUrl: p.gitUrl ? abs(p.gitUrl) : null })),
        });
      } catch (e) {
        return failed(e);
      }
    },
  );

  mcp.registerTool(
    "list_boards",
    {
      title: "List boards",
      description: "The boards your account can read: id, name, the project it belongs to (if any), and its page.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const list = await d.boards(req);
        return result({ boards: list.map((b) => ({ id: b.id, name: b.title || b.name, file: `${b.name}.kicad_pcb`, project: b.project ?? null, url: abs(b.url) })) });
      } catch (e) {
        return failed(e);
      }
    },
  );

  mcp.registerTool(
    "board_summary",
    {
      title: "Board summary",
      description: "A board now: its version (seq), who has it open, how many items of each class it has, and every footprint (reference, KIID, position).",
      inputSchema: z.object({ board: z.string().describe("The board's id (list_boards, or a project's board)") }),
      annotations: { readOnlyHint: true },
    },
    async ({ board }) => {
      try {
        return result(
          await withBoard(board, (doc) => {
            const items = doc.items();
            const counts: Record<string, number> = {};
            for (const i of items) counts[i.class] = (counts[i.class] ?? 0) + 1;
            const info = doc.info();
            return {
              id: doc.id,
              name: doc.name,
              seq: info.seq,
              lastChange: info.lastChange ? new Date(info.lastChange).toISOString() : null,
              openBy: info.clients.map((c) => c.name),
              counts,
              footprints: items.filter((i) => i.class === "FOOTPRINT").map(itemOut),
            };
          }),
        );
      } catch (e) {
        return failed(e);
      }
    },
  );

  mcp.registerTool(
    "find_items",
    {
      title: "Find items",
      description: "A board's items, filtered by KiCad class and/or footprint reference (a regular expression, case-insensitive). Each with KIID, class, reference, position and bounding box (mm).",
      inputSchema: z.object({
        board: z.string().describe("The board's id"),
        class: z.enum(ITEM_CLASSES).optional().describe("Only items of this KiCad class"),
        ref: z.string().optional().describe('Only footprints whose reference matches this regular expression, e.g. "^C1[0-9]$"'),
        limit: z.number().int().min(1).max(5000).default(500).describe("At most this many items"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ board, class: cls, ref, limit }) => {
      try {
        let re: RegExp | null = null;
        if (ref !== undefined) {
          try {
            re = new RegExp(ref, "i");
          } catch (e) {
            throw new ToolError(`ref isn't a regular expression: ${(e as Error).message}`);
          }
        }
        return result(
          await withBoard(board, (doc) => {
            const all = doc.items().filter((i) => (!cls || i.class === cls) && (!re || (i.ref !== undefined && re.test(i.ref))));
            return { total: all.length, items: all.slice(0, limit).map(itemOut), truncated: all.length > limit };
          }),
        );
      } catch (e) {
        return failed(e);
      }
    },
  );

  mcp.registerTool(
    "get_item",
    {
      title: "Get item",
      description: "One board item as KiCad describes it: class, type, reference, value, net, layer, bounding box (nm), and more.",
      inputSchema: z.object({ board: z.string().describe("The board's id"), kiid: z.string().describe("The item's KIID (find_items)") }),
      annotations: { readOnlyHint: true },
    },
    async ({ board, kiid }) => {
      try {
        const item = await withBoard(board, (doc) => doc.itemDetail(kiid));
        if (!item) throw new ToolError(`board ${board} has no item ${kiid}`);
        return result({ item });
      } catch (e) {
        return failed(e);
      }
    },
  );

  const by = `agent:${agentName(viewer)}`;
  const marker = (m: DrcMarker) => ({ type: m.type, severity: m.severity, description: m.description, xMm: mm(m.x), yMm: mm(m.y), items: m.items });

  mcp.registerTool(
    "run_drc",
    {
      title: "Run DRC",
      description:
        "KiCad's design rules check on a board as it is now (on the server; the report also shows in the editor for everyone). Violations and unconnected items, each with its type, severity, description, position (mm) and the KIIDs involved.",
      inputSchema: z.object({
        board: z.string().describe("The board's id"),
        limit: z.number().int().min(1).max(2000).default(200).describe("At most this many violations (and as many unconnected items) listed"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ board, limit }) => {
      try {
        const r = await withBoard(board, (doc) => doc.drc(`mcp-${crypto.randomUUID()}`, by));
        const unconnected = r.unconnectedItems ?? [];
        return result({
          seq: r.seq,
          violations: r.violations,
          unconnected: r.unconnected,
          markers: r.markers.slice(0, limit).map(marker),
          unconnectedItems: unconnected.slice(0, limit).map(marker),
          truncated: r.markers.length > limit || unconnected.length > limit,
          ms: r.ms,
        });
      } catch (e) {
        return failed(e);
      }
    },
  );

  mcp.registerTool(
    "run_erc",
    {
      title: "Run ERC",
      description:
        "eeschema's electrical rules check on a project's schematic as it is now (on the server; the report also shows in the editor for everyone). Each violation with its code, severity, description, and sheet.",
      inputSchema: z.object({
        project: z.string().describe("The project's id (list_projects)"),
        limit: z.number().int().min(1).max(2000).default(200).describe("At most this many violations listed"),
        excluded: z.boolean().default(false).describe("Also list the violations the project excludes"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ project, limit, excluded }) => {
      try {
        const r = await withDoc(`${SCH_DOC_PREFIX}${project}`, "project", "list_projects", (doc) => doc.erc(`mcp-${crypto.randomUUID()}`, by));
        const shown = r.violations.filter((v) => excluded || !v.excluded);
        return result({
          seq: r.seq,
          errors: r.errors,
          warnings: r.warnings,
          excluded: r.excluded,
          violations: shown.slice(0, limit),
          truncated: shown.length > limit,
          ms: r.ms,
        });
      } catch (e) {
        return failed(e);
      }
    },
  );

  mcp.registerTool(
    "render_board",
    {
      title: "Render board",
      description:
        "A picture of one side of a board as it is now (PNG): its outline, copper, solder mask and silkscreen, as KiCad plots them, the back seen from behind. Use it to see placement and routing.",
      inputSchema: z.object({
        board: z.string().describe("The board's id"),
        side: z.enum(["top", "bottom"]).default("top"),
        width: z.number().int().min(200).max(4000).default(1600).describe("The image's width in pixels"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ board, side, width }) => {
      try {
        const { layers, mirror } = SIDES[side];
        const r = await withBoard(board, (doc) =>
          doc.pcbExport("svg", { layers, "mode-single": true, "fit-page-to-board": true, "exclude-drawing-sheet": true, ...(mirror ? { mirror: true } : {}) }),
        );
        if (!r.ok || !r.files.length) {
          throw new Error(`KiCad's SVG export failed: ${r.error ?? (r.report.filter((l) => l.severity === "error").map((l) => l.text.trim()).join(" ") || "no file")}`);
        }
        await resvg();
        const svg = Buffer.from(r.files[0].data, "base64").toString("utf8");
        const png = new Resvg(svg, { fitTo: { mode: "width", value: width }, background: BOARD_BACKGROUND }).render().asPng();
        return {
          content: [
            { type: "image" as const, data: Buffer.from(png).toString("base64"), mimeType: "image/png" },
            { type: "text" as const, text: `Board ${board}, ${side} side, at seq ${r.seq} (${width} px wide).` },
          ],
        };
      } catch (e) {
        return failed(e);
      }
    },
  );

  return mcp;
}

/** POST (and GET, DELETE) /api/mcp. */
export async function mcpRoute(d: McpHost, req: IncomingMessage, res: ServerResponse): Promise<void> {
  // A browser page on another site must not reach this (the token is the only sign-in, but a page could still
  // send one it was given): MCP clients aren't browsers and send no Origin
  const origin = req.headers.origin;
  if (origin && origin !== "null" && new URL(origin).host.toLowerCase() !== String(req.headers.host).toLowerCase()) {
    return json(res, 403, { error: "cross-site request" });
  }
  let viewer: Viewer | null;
  try {
    viewer = await d.tokenViewer(req);
  } catch (e) {
    return json(res, (e as { status?: number }).status ?? 401, { error: String((e as Error).message ?? e) }, { "WWW-Authenticate": 'Bearer realm="SharedCopper"' });
  }
  if (!viewer) {
    return json(res, 401, { error: "an API token is needed (Authorization: Bearer scp_...): make one in your account's settings" }, { "WWW-Authenticate": 'Bearer realm="SharedCopper"' });
  }
  // Stateless: no sessions to resume, so GET (a server-to-client stream) and DELETE (end a session) have nothing to do
  if (req.method !== "POST") return json(res, 405, { error: "POST MCP messages here (Streamable HTTP, stateless)" }, { Allow: "POST" });

  const mcp = server(d, req, viewer);
  const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void mcp.close();
  });
  await mcp.connect(transport);
  await transport.handleRequest(req, res);
}
