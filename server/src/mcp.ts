// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Agents over MCP (plans/mcp-agents.md, parity B5): POST /api/mcp, MCP's Streamable HTTP transport, one stateless
// McpServer per request. An API token (Authorization: Bearer scp_...) or an app's OAuth access token for this
// resource (step 8: Auth.mcpViewer; unsigned, the 401 points at the protected resource metadata to sign in) signs in
// here, never a session cookie, so a page on another site can't drive it with a signed-in browser; and a request a
// browser sends from another origin is refused. The agent reads what its account can read (access.ts), with the
// account's access.
//
// Tools (read): list_projects, list_boards, board_summary, find_items, get_item; checks: run_drc, run_erc (on a job
// worker, the result shown to everyone in the editor as anyone's check is); render_board (KiCad's `pcb export svg` of a
// side, as a PNG: MCP clients show raster images). Edits (an editor's or owner's token): place_footprints, move_items,
// flip_items, set_fields, set_properties, delete_items, each one group in the board's history by the agent, live for
// everyone (DocSession.agentEdit), with dryRun only what it would change, or with propose held for a person to accept
// (list_proposals; the editor's Agent proposals panel). Schematics: schematic_summary, and set_symbol_fields (live or
// dryRun: the schematic editor has no proposals panel yet). On a server with the AI assistant: ask_assistant, which asks
// it about a design on the account's credits, or with its user's own API key (ai/http.ts askForAgent).
//
// Answers are server-sent events, not plain JSON: the transport keeps the stream alive while a slow tool (a check, the
// assistant) works, so a proxy in between doesn't give up on it.

import type { IncomingMessage, ServerResponse } from "node:http";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Viewer } from "./access.ts";
import type { AgentReviewRule } from "./accounts-db.ts";
import type { DrcMarker, ErcViolation } from "../../app/src/collab/protocol.ts";
import type { KiCadCore } from "./core.ts";
import type { DocHost } from "./doc-host.ts";
import type { ItemRow } from "./model.ts";
import { SCH_DOC_PREFIX } from "./projects.ts";
import { BOARD_BACKGROUND, svgToPng } from "./raster.ts";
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
  /** Who sent @a req (an API token's owner, or an OAuth app's user: Auth.mcpViewer), or the 401 to answer. */
  viewer(req: IncomingMessage): Promise<{ viewer: Viewer } | { status: number; error: string; challenge: string }>;
  /** The boards and projects @a req's viewer can read, with their pages' URLs. */
  boards(req: IncomingMessage): Promise<McpBoard[]>;
  projects(req: IncomingMessage): Promise<McpProject[]>;
  /** What @a viewer may do with document @a docId (a board's id). */
  docLevel(viewer: Viewer, docId: string): Promise<"read" | "write" | null>;
  /** The levels that make @a viewer's agent edits to @a docId wait for review (strictest wins: any one), or none. */
  agentReview(viewer: Viewer, docId: string): Promise<AgentReviewRule[]>;
  host: DocHost;
  /** Ask the AI assistant for @a viewer's agent (ai/http.ts askForAgent); null: there's none here, and no tool for it. */
  ask:
    | ((
        req: IncomingMessage,
        viewer: Viewer,
        o: { doc: string; question: string; conversation: string | null; signal: AbortSignal; step: (tool: string) => void },
      ) => Promise<{ error: string } | { answer: string; stop: string; conversation: string; credits: number; paidWith: string }>)
    | null;
  /** The server's public URL: pages' and downloads' links are absolute (null: the request's host, over http). */
  publicUrl: string | null;
  revision: string | null;
}

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

/** A tool's answer: the data as JSON text and as structured content. */
/** A tool's answer. Its text is compact: a model pays for every token of it, indentation included. */
const result = (data: Record<string, unknown>) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }], structuredContent: data });

/** A tool's refusal or failure, said to the agent (MCP's isError: the model reads it and can try again). */
class ToolError extends Error {}
const failed = (e: unknown) => {
  if (!(e instanceof ToolError)) console.error("mcp tool:", e);
  return { content: [{ type: "text" as const, text: String((e as Error).message ?? e) }], isError: true };
};

/** The agent's name in presence and history: its token's or app's name, then its account's (plans/mcp-agents.md). */
export function agentName(v: Viewer): string {
  return v.tokenName ? `${v.tokenName} · ${v.name}` : `${v.name}'s agent`;
}

/** Item classes find_items filters by, as the core names them (KiCad's class names). */
const ITEM_CLASSES = ["FOOTPRINT", "PCB_TRACK", "PCB_ARC", "PCB_VIA", "ZONE", "PCB_SHAPE", "PCB_TEXT", "PCB_TEXTBOX", "PCB_DIMENSION", "PCB_GROUP", "PCB_TARGET"] as const;

/** A side as render_board draws it: KiCad's layers (`pcb export svg`), the back seen from behind. */
const SIDES = {
  top: { layers: "Edge.Cuts,F.SilkS,F.Mask,F.Cu", mirror: false },
  bottom: { layers: "Edge.Cuts,B.SilkS,B.Mask,B.Cu", mirror: true },
} as const;

/** A footprint's own fields (KiCad's mandatory fields), set as its properties; the rest are free fields. */
const MANDATORY_FIELDS = new Set(["Reference", "Value", "Datasheet", "Description"]);

/** nm to mm, rounded to the nanometre. */
const mm = (nm: number | undefined) => (nm === undefined ? undefined : Math.round(nm) / 1e6);

const itemOut = (i: ItemRow) => ({
  kiid: i.kiid,
  class: i.class,
  ...(i.ref ? { ref: i.ref } : {}),
  ...(i.x !== undefined ? { xMm: mm(i.x), yMm: mm(i.y) } : {}),
  ...(i.bbox ? { bboxMm: i.bbox.map((v) => mm(v)) } : {}),
});

/** The MCP server for @a viewer, answering @a req (its host makes links absolute). The in-app assistant uses it too,
 *  in-process (ai/tools.ts). */
export function mcpServer(d: McpHost, req: IncomingMessage, viewer: Viewer): McpServer {
  const mcp = new McpServer(
    { name: "SharedCopper", version: d.revision ?? "dev" },
    {
      instructions: [
        "SharedCopper is a live, collaborative KiCad editor. Projects hold a schematic and a board; boards can also stand alone.",
        "Start with list_projects or list_boards, then board_summary for a board's footprints and item counts, or schematic_summary for a project's symbols.",
        "Lengths are millimetres; item ids are KiCad KIIDs. You act as the account you signed in with, with its access.",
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
  /** An ERC violation without what only the editor uses (its exclusion key and its marker's protobuf are most of it). */
  const ercOut = (v: ErcViolation) => ({
    code: v.code,
    severity: v.severity,
    description: v.description,
    sheet: v.sheetName,
    page: v.page,
    xMm: mm(v.x),
    yMm: mm(v.y),
    items: v.items.map((i) => ({ kiid: i.kiid, description: i.description, ...(i.sheet !== undefined && i.sheet !== v.sheet ? { sheet: i.sheet } : {}) })),
    ...(v.excluded ? { excluded: true } : {}),
    ...(v.comment ? { comment: v.comment } : {}),
  });
  const marker = (m: DrcMarker) => ({ type: m.type, severity: m.severity, description: m.description, xMm: mm(m.x), yMm: mm(m.y), items: m.items });

  mcp.registerTool(
    "run_drc",
    {
      title: "Run DRC",
      description:
        "KiCad's design rules check on a board as it is now (on the server; the report also shows in the editor for everyone). Violations, unconnected items, and the board's differences from its schematic, each with its type, severity, description, position (mm) and the KIIDs involved.",
      inputSchema: z.object({
        board: z.string().describe("The board's id"),
        limit: z.number().int().min(1).max(2000).default(200).describe("At most this many of each kind listed"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ board, limit }) => {
      try {
        const r = await withBoard(board, (doc) => doc.drc(`mcp-${crypto.randomUUID()}`, by));
        const { unconnectedItems: unconnected = [], schematicDifferences: differences = [] } = r;
        return result({
          seq: r.seq,
          violations: r.violations,
          unconnected: r.unconnected,
          markers: r.markers.slice(0, limit).map(marker),
          unconnectedItems: unconnected.slice(0, limit).map(marker),
          schematicDifferences: differences.slice(0, limit).map(marker),
          truncated: [r.markers, unconnected, differences].some((l) => l.length > limit),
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
        "eeschema's electrical rules check on a project's schematic as it is now (on the server; the report also shows in the editor for everyone). Each violation with its code, severity, description, sheet, position (mm), and the items involved.",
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
          violations: shown.slice(0, limit).map(ercOut),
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
        const png = await svgToPng(Buffer.from(r.files[0].data, "base64").toString("utf8"), width, BOARD_BACKGROUND);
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

  // ---- Edits

  /** A document the viewer can edit (a board's id, or sch:<project>), opened for the call. */
  async function withEditableDoc<T>(id: string, what: string, lister: string, f: (doc: DocSession) => T | Promise<T>): Promise<T> {
    const shown = id.replace(SCH_DOC_PREFIX, "");
    const level = await d.docLevel(viewer, id);
    if (!level) throw new ToolError(`no ${what} ${shown} (or your account can't read it): ${lister} lists the ones you can`);
    if (level !== "write") throw new ToolError(`your account can view ${what} ${shown} but not change it (an editor or owner of its organization can)`);
    return withDoc(id, what, lister, f);
  }

  /** The KIIDs of @a targets (each a KIID, or a footprint's reference) on @a doc. */
  function resolve(doc: DocSession, targets: string[]): string[] {
    const items = doc.items();
    const kiids = new Set(items.map((i) => i.kiid));
    const byRef = new Map<string, string[]>();
    for (const i of items) if (i.class === "FOOTPRINT" && i.ref) byRef.set(i.ref, [...(byRef.get(i.ref) ?? []), i.kiid]);
    return targets.map((t) => {
      if (kiids.has(t)) return t;
      const found = byRef.get(t);
      if (!found) throw new ToolError(`no item or footprint reference "${t}" on board ${doc.id}`);
      if (found.length > 1) throw new ToolError(`${found.length} footprints are "${t}" (${found.join(", ")}): name one by its KIID`);
      return found[0];
    });
  }

  const author = agentName(viewer);
  const targetsSchema = z.array(z.string()).min(1).max(5000).describe("KIIDs, or footprint references (e.g. \"R7\")");
  const dryRunSchema = z.boolean().default(false).describe("Only say what would change; change nothing");
  /** Every edit tool's way to land: live, a dry run, or a proposal for a person to accept. */
  const landing = {
    dryRun: dryRunSchema,
    propose: z.boolean().default(false).describe("Don't change the board: propose the change, for someone with the board open to accept or reject (list_proposals follows it)"),
    note: z.string().max(2000).optional().describe("What the change is for, shown with it in the board's history or proposal"),
  };

  /** Run @a steps on @a board as one group (DocSession.agentEdit) and answer with what changed (or was proposed). */
  const editBoard = (board: string, o: { dryRun: boolean; propose: boolean; note?: string }, steps: (doc: DocSession) => ((core: KiCadCore, b: number) => string)[]) =>
    editDoc(board, "board", "list_boards", o, steps);

  async function editDoc(id: string, what: string, lister: string, o: { dryRun: boolean; propose?: boolean; note?: string }, steps: (doc: DocSession) => ((core: KiCadCore, h: number) => string)[]) {
    // Review settings (plans/mcp-agents.md step 5a): any level asking for review makes the edit a proposal
    const review = o.dryRun ? [] : await d.agentReview(viewer, id);
    const why = review.map((r) => `${r.level} ${r.name}`).join(", ");
    if (review.length && o.propose === undefined)
      throw new ToolError(`edits to this ${what} wait for review (set by ${why}), and ${what} proposals aren't supported yet: only dryRun works here`);
    const mode = o.dryRun ? "dryRun" : o.propose || review.length ? "propose" : "apply";
    const r = await withEditableDoc(id, what, lister, (doc) => doc.agentEdit(steps(doc), author, mode, { userId: viewer.userId, note: o.note ?? null }));
    if (!r.ok) throw new ToolError(`the edit was refused: ${r.error}`);
    return result({
      applied: mode === "apply" && r.changed.length > 0,
      ...(r.proposal ? { proposal: r.proposal, status: "pending" } : {}),
      ...(review.length && !o.propose ? { reviewRequired: `held for review: ${why} asks for it (list_proposals follows it)` } : {}),
      dryRun: o.dryRun,
      seq: r.seq,
      summary: r.summary,
      changed: r.changed,
    });
  }

  const nothing = JSON.stringify({ ok: true, ops: [] });
  const mmToNm = (v: number) => Math.round(v * 1e6);

  mcp.registerTool(
    "place_footprints",
    {
      title: "Place footprints",
      description:
        "Put footprints where you say: each at a position (mm, KiCad's board coordinates, Y down), an orientation (degrees, counter-clockwise), and a side. What you leave out stays as it is. All of it is one change in the board's history, live for everyone with the board open.",
      inputSchema: z.object({
        board: z.string().describe("The board's id"),
        placements: z
          .array(
            z.object({
              footprint: z.string().describe("Its reference (e.g. \"U2\") or KIID"),
              xMm: z.number().optional(),
              yMm: z.number().optional(),
              rotationDeg: z.number().optional().describe("Its orientation, degrees counter-clockwise"),
              side: z.enum(["front", "back"]).optional(),
            }),
          )
          .min(1)
          .max(2000),
        ...landing,
      }),
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async ({ board, placements, ...o }) => {
      try {
        return await editBoard(board, o, (doc) => {
          const kiids = resolve(doc, placements.map((p) => p.footprint));
          return placements.flatMap((p, n) => {
            const kiid = kiids[n];
            const info = (core: KiCadCore, b: number) => JSON.parse(core.itemInfo(b, kiid)) as { class: string; x: number; y: number; orientation?: number; layer?: string };
            const flip = (core: KiCadCore, b: number) => {
              const i = info(core, b);
              if (i.class !== "FOOTPRINT") throw new ToolError(`${p.footprint} is a ${i.class}, not a footprint`);
              const back = i.layer === "B.Cu";
              return p.side && (p.side === "back") !== back ? core.editFlip(b, JSON.stringify([kiid])) : nothing;
            };
            const move = (core: KiCadCore, b: number) => {
              const i = info(core, b);
              const dx = p.xMm === undefined ? 0 : mmToNm(p.xMm) - i.x;
              const dy = p.yMm === undefined ? 0 : mmToNm(p.yMm) - i.y;
              let rotation = p.rotationDeg === undefined ? 0 : (((p.rotationDeg - (i.orientation ?? 0)) % 360) + 540) % 360 - 180;
              if (Math.abs(rotation) < 1e-9) rotation = 0;
              if (!dx && !dy && !rotation) return nothing;
              return core.editMoveExact(b, JSON.stringify([kiid]), JSON.stringify({ dx, dy, rotation, anchor: "item" }));
            };
            return [flip, move];
          });
        });
      } catch (e) {
        return failed(e);
      }
    },
  );

  mcp.registerTool(
    "move_items",
    {
      title: "Move items",
      description: "Move items by an offset (mm) and/or rotate each about its own position (degrees, counter-clockwise), as pcbnew's Move Exactly. One change in the board's history.",
      inputSchema: z.object({
        board: z.string().describe("The board's id"),
        items: targetsSchema,
        dxMm: z.number().default(0),
        dyMm: z.number().default(0).describe("Y down, as KiCad's board coordinates"),
        rotationDeg: z.number().default(0),
        ...landing,
      }),
      annotations: { destructiveHint: false },
    },
    async ({ board, items, dxMm, dyMm, rotationDeg, ...o }) => {
      try {
        return await editBoard(board, o, (doc) => {
          const kiids = resolve(doc, items);
          return [(core, b) => core.editMoveExact(b, JSON.stringify(kiids), JSON.stringify({ dx: mmToNm(dxMm), dy: mmToNm(dyMm), rotation: rotationDeg, anchor: "item" }))];
        });
      } catch (e) {
        return failed(e);
      }
    },
  );

  mcp.registerTool(
    "flip_items",
    {
      title: "Flip items",
      description: "Flip items to the board's other side (footprints change side), as pcbnew's Flip. One change in the board's history.",
      inputSchema: z.object({ board: z.string().describe("The board's id"), items: targetsSchema, ...landing }),
      annotations: { destructiveHint: false },
    },
    async ({ board, items, ...o }) => {
      try {
        return await editBoard(board, o, (doc) => {
          const kiids = resolve(doc, items);
          return [(core, b) => core.editFlip(b, JSON.stringify(kiids))];
        });
      } catch (e) {
        return failed(e);
      }
    },
  );

  mcp.registerTool(
    "set_fields",
    {
      title: "Set footprint fields",
      description:
        "Set footprints' fields by name: Reference, Value, Datasheet, Description, or any custom field (a custom field that doesn't exist yet is added; null removes one). One change in the board's history.",
      inputSchema: z.object({
        board: z.string().describe("The board's id"),
        changes: z
          .array(z.object({ footprint: z.string().describe("Its reference or KIID"), fields: z.record(z.string(), z.string().nullable()) }))
          .min(1)
          .max(5000),
        ...landing,
      }),
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async ({ board, changes, ...o }) => {
      try {
        return await editBoard(board, o, (doc) => {
          const kiids = resolve(doc, changes.map((c) => c.footprint));
          // KiCad's own fields are the footprint's properties; the rest are its free fields
          const steps: ((core: KiCadCore, b: number) => string)[] = [];
          const free: { kiid: string; fields: Record<string, string | null> }[] = [];
          changes.forEach((c, n) => {
            const own: Record<string, string> = {};
            const rest: Record<string, string | null> = {};
            for (const [name, value] of Object.entries(c.fields)) {
              if (!MANDATORY_FIELDS.has(name)) rest[name] = value;
              else if (value === null) throw new ToolError(`${name} is one of KiCad's own fields: it can't be removed`);
              else own[name] = value;
            }
            if (Object.keys(own).length) steps.push((core, b) => core.editSetProps(b, kiids[n], JSON.stringify(own)));
            if (Object.keys(rest).length) free.push({ kiid: kiids[n], fields: rest });
          });
          if (free.length) steps.push((core, b) => core.editSetFields(b, JSON.stringify(free)));
          return steps;
        });
      } catch (e) {
        return failed(e);
      }
    },
  );

  mcp.registerTool(
    "set_properties",
    {
      title: "Set properties",
      description:
        "Set KiCad properties on items, by the names pcbnew's Properties panel shows (e.g. \"Locked\", \"Track Width\", \"Layer\", \"Net\"), as pcbnew would. Lengths as KiCad's text with units (e.g. \"0.25 mm\"). One change in the board's history.",
      inputSchema: z.object({
        board: z.string().describe("The board's id"),
        items: targetsSchema,
        values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
        ...landing,
      }),
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async ({ board, items, values, ...o }) => {
      try {
        return await editBoard(board, o, (doc) => {
          const kiids = resolve(doc, items);
          return [(core, b) => core.boardSetItemProperties(b, JSON.stringify({ kiids, values }))];
        });
      } catch (e) {
        return failed(e);
      }
    },
  );

  mcp.registerTool(
    "delete_items",
    {
      title: "Delete items",
      description: "Delete items from a board (people can undo it from the board's history). One change in the board's history.",
      inputSchema: z.object({ board: z.string().describe("The board's id"), items: targetsSchema, ...landing }),
      annotations: { destructiveHint: true },
    },
    async ({ board, items, ...o }) => {
      try {
        return await editBoard(board, o, (doc) => {
          const kiids = resolve(doc, items);
          return [(core, b) => core.editDelete(b, JSON.stringify(kiids))];
        });
      } catch (e) {
        return failed(e);
      }
    },
  );

  // ---- Schematics (a project's, the document sch:<project>)

  mcp.registerTool(
    "schematic_summary",
    {
      title: "Schematic summary",
      description:
        "A project's schematic now: its version (seq), how many items of each class it has, and its symbols (reference, KIID, sheet file, position, and every field: Value, Footprint, Datasheet, custom ones). A symbol with several units is listed once per unit.",
      inputSchema: z.object({
        project: z.string().describe("The project's id (list_projects)"),
        limit: z.number().int().min(1).max(5000).default(1000).describe("At most this many symbols listed"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ project, limit }) => {
      try {
        return result(
          await withDoc(`${SCH_DOC_PREFIX}${project}`, "project", "list_projects", (doc) => {
            const items = doc.items();
            const counts: Record<string, number> = {};
            for (const i of items) counts[i.class] = (counts[i.class] ?? 0) + 1;
            const symbols = items.filter((i) => i.class === "SCH_SYMBOL");
            return {
              project,
              seq: doc.info().seq,
              counts,
              symbols: symbols.slice(0, limit).map((i) => ({
                reference: i.ref ?? null,
                kiid: i.kiid,
                sheet: i.parent ?? null,
                xMm: mm(i.x),
                yMm: mm(i.y),
                fields: Object.fromEntries((doc.schProperties(i.kiid)?.fields ?? []).filter((f) => f.name !== "Reference").map((f) => [f.name, f.text])),
              })),
              truncated: symbols.length > limit,
            };
          }),
        );
      } catch (e) {
        return failed(e);
      }
    },
  );

  mcp.registerTool(
    "set_symbol_fields",
    {
      title: "Set symbol fields",
      description:
        "Set schematic symbols' fields by name: Reference, Value, Footprint (\"Library:Name\"), Datasheet, Description, or any custom field (one that doesn't exist yet is added, hidden). A reference names every unit of its symbol. One change in the schematic's history, live for everyone (dryRun: only what would change).",
      inputSchema: z.object({
        project: z.string().describe("The project's id (list_projects)"),
        changes: z
          .array(z.object({ symbol: z.string().describe("Its reference (e.g. \"U3\") or a unit's KIID"), fields: z.record(z.string(), z.string()) }))
          .min(1)
          .max(5000),
        dryRun: dryRunSchema,
        note: landing.note,
      }),
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async ({ project, changes, ...o }) => {
      try {
        return await editDoc(`${SCH_DOC_PREFIX}${project}`, "project", "list_projects", o, (doc) => {
          const symbols = doc.items().filter((i) => i.class === "SCH_SYMBOL");
          const kiids = new Set(symbols.map((i) => i.kiid));
          // (the units of one symbol share its reference)
          const byRef = new Map<string, string[]>();
          for (const i of symbols) if (i.ref) byRef.set(i.ref, [...(byRef.get(i.ref) ?? []), i.kiid]);
          const steps: ((core: KiCadCore, h: number) => string)[] = [];
          for (const c of changes) {
            const units = kiids.has(c.symbol) ? [c.symbol] : byRef.get(c.symbol);
            if (!units) throw new ToolError(`no symbol "${c.symbol}" in project ${project}'s schematic (schematic_summary lists them)`);
            for (const kiid of units)
              for (const [name, text] of Object.entries(c.fields)) steps.push((core, h) => core.schEditSetField(h, kiid, JSON.stringify({ name, text })));
          }
          return steps;
        });
      } catch (e) {
        return failed(e);
      }
    },
  );

  mcp.registerTool(
    "list_proposals",
    {
      title: "List proposals",
      description:
        "A board's proposals (edits made with propose: true), newest first: waiting, accepted (with the version it became), or rejected (with why). Each with its author, note, summary, and the items it changes.",
      inputSchema: z.object({
        board: z.string().describe("The board's id"),
        status: z.enum(["pending", "accepted", "rejected"]).optional().describe("Only these"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ board, status }) => {
      try {
        return result({ proposals: await withBoard(board, (doc) => doc.proposals().filter((p) => !status || p.status === status)) });
      } catch (e) {
        return failed(e);
      }
    },
  );

  const ask = d.ask;
  if (ask)
    mcp.registerTool(
      "ask_assistant",
      {
        title: "Ask the assistant",
        description:
          "Ask SharedCopper's own AI assistant about a design, such as for a design review. It reads the design, runs DRC and ERC, looks at renders, and answers in Markdown; it changes nothing. It can take several minutes. Each question uses the account's monthly Assistant credits, or its owner's own Claude API key if they saved one, so ask only when the user wants its opinion. One question at a time per account.",
        inputSchema: z.object({
          board: z.string().optional().describe("The board's id. Give this or project"),
          project: z.string().optional().describe("The project's id, to ask about its schematic (and its board, if it has one). Give this or board"),
          question: z.string().describe("The question, at most 8,000 characters"),
          conversation: z.string().optional().describe("To follow up: the conversation an earlier answer named, with the same board or project. It's kept for about two hours"),
        }),
        // (not read-only: it spends credits)
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      },
      async ({ board, project, question, conversation }, ctx) => {
        try {
          if (!board === !project) throw new ToolError("give a board or a project (one of them)");
          const progressToken = ctx.mcpReq._meta?.progressToken;
          let steps = 0;
          const r = await ask(req, viewer, {
            doc: board ?? SCH_DOC_PREFIX + project,
            question,
            conversation: conversation ?? null,
            signal: ctx.mcpReq.signal,
            step: (tool) => {
              if (progressToken === undefined) return;
              // (the client may be gone: the assistant hears that from the signal)
              ctx.mcpReq.notify({ method: "notifications/progress", params: { progressToken, progress: ++steps, message: tool } }).catch(() => {});
            },
          });
          if ("error" in r) throw new ToolError(r.error);
          return result(r);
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
  const who = await d.viewer(req);
  if (!("viewer" in who)) return json(res, who.status, { error: who.error }, { "WWW-Authenticate": who.challenge });
  const viewer = who.viewer;
  // Stateless: no sessions to resume, so GET (a server-to-client stream) and DELETE (end a session) have nothing to do
  if (req.method !== "POST") return json(res, 405, { error: "POST MCP messages here (Streamable HTTP, stateless)" }, { Allow: "POST" });

  const mcp = mcpServer(d, req, viewer);
  const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    void transport.close();
    void mcp.close();
  });
  await mcp.connect(transport);
  await transport.handleRequest(req, res);
}
