// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The assistant's tools (plans/ai-allowance.md): the MCP server agents already use (mcp.ts, B5), run in-process for
// the signed-in user through an in-memory transport, so the assistant reads, checks and renders exactly what an
// agent of theirs could, with their access, and nothing new to keep in step. Design review gets the read-only ones.

import type { IncomingMessage } from "node:http";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { Viewer } from "../access.ts";
import { mcpServer, type McpHost } from "../mcp.ts";
import type { AiToolOutput, AiToolResult, AiToolSpec } from "./backend.ts";

/** Design review's tools: reading a design, checking it, and looking at it. Nothing that edits. */
export const REVIEW_TOOLS = ["board_summary", "find_items", "get_item", "run_drc", "run_erc", "render_board", "schematic_summary"] as const;

/** The name the assistant's checks run under, in the editor's DRC and ERC reports: "Claude · <user>". */
export const ASSISTANT_NAME = "Claude";

/** A user's tools for one conversation turn; close() when done. */
export interface AiTools {
  specs: AiToolSpec[];
  call(id: string, name: string, input: unknown): Promise<AiToolResult>;
  close(): Promise<void>;
}

/** @a host for the assistant: a document whose org turned the assistant off (@a orgAllows false) isn't there, so a
 *  question about another org's design can't read it either. */
export const assistantHost = (host: McpHost, orgAllows: (docId: string) => Promise<boolean>): McpHost => ({
  ...host,
  // (the assistant can't ask itself)
  ask: null,
  docLevel: async (viewer, docId) => ((await orgAllows(docId)) ? host.docLevel(viewer, docId) : null),
});

/** The tools @a allowed of @a viewer's MCP server, answering as @a req's host. */
export async function assistantTools(host: McpHost, req: IncomingMessage, viewer: Viewer, allowed: readonly string[]): Promise<AiTools> {
  const server = mcpServer(host, req, { ...viewer, tokenName: ASSISTANT_NAME });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "sharedcopper-assistant", version: "1" });
  await client.connect(clientSide);
  const close = async () => {
    await client.close();
    await server.close();
  };
  try {
    const listed = (await client.listTools()).tools.filter((t) => allowed.includes(t.name));
    const missing = allowed.filter((n) => !listed.some((t) => t.name === n));
    if (missing.length) throw new Error(`the MCP server has no tool ${missing.join(", ")} (ai/tools.ts REVIEW_TOOLS is stale)`);
    const specs = listed.map((t) => ({ name: t.name, description: t.description ?? t.title ?? t.name, inputSchema: t.inputSchema as Record<string, unknown> }));
    return {
      specs,
      async call(id, name, input) {
        if (!allowed.includes(name)) return { id, isError: true, content: [{ type: "text", text: `there's no tool "${name}" here` }] };
        const r = await client.callTool({ name, arguments: (input ?? {}) as Record<string, unknown> });
        const content: AiToolOutput[] = [];
        for (const c of (r.content ?? []) as { type: string; text?: string; data?: string; mimeType?: string }[]) {
          if (c.type === "text" && c.text !== undefined) content.push({ type: "text", text: c.text });
          else if (c.type === "image" && c.data && c.mimeType) content.push({ type: "image", data: c.data, mimeType: c.mimeType });
        }
        if (!content.length) content.push({ type: "text", text: "(no output)" });
        return { id, isError: r.isError === true, content };
      },
      close,
    };
  } catch (e) {
    await close();
    throw e;
  }
}
