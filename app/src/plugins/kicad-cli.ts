// SPDX-License-Identifier: AGPL-3.0-or-later
//
// kicad-cli for a Python plugin (plugins/python/src/_kicad_cli.py reads its command line): the server runs the command
// on the design as it has it now, as an export of its own, or, for 3D models, renderings, and checks, as a job of a
// jobset.

import type { JobsetReply } from "../jobsets/jobset";
import { unzip } from "../unzip";
import { isObject, list, may, object, one, text, wrong, type Check, type Json } from "./check";
import { LIMITS } from "./limits";

const options: Check<Record<string, string[]>> = (v, at) =>
  isObject(v) && Object.keys(v).length <= 200 ? Object.fromEntries(Object.entries(v).map(([k, x]) => [text(100)(k, at), list(text(10_000), 1000)(x, `${at}.${k}`)])) : wrong(at, "must be an object");
const settings: Check<Json> = (v, at) => (isObject(v) && JSON.stringify(v).length <= 10_000 ? v : wrong(at, "must be an object of up to 10,000 characters"));
/** What it runs. @a options: kicad-cli's, by their long names, each with its values; @a settings: of the job besides. */
const read = object({ of: one("board", "schematic"), command: text(100), options: may(options), settings: may(settings) }) as Check<{
  of: "board" | "schematic";
  command: string;
  options?: Record<string, string[]>;
  settings?: Json;
}>;

/** What the command came to. The files' bytes come beside it, one after the other. */
interface Ran {
  /** kicad-cli's */
  exitCode: number;
  files: { name: string; size: number }[];
  report: string[];
  error?: string;
}

const CHECKS: Record<string, string> = { drc: "pcb_drc", erc: "sch_erc" };
const AS_JOBS = new Set(["render", "step", "stpz", "glb", "stl", "ply", "u3d", "3dpdf", "brep", "xao", "vrml", "idf"]);

type Line = { severity: string; text: string };
const lines = (report: Line[] = []) => report.map((l) => l.text.trim());
const errors = (report: Line[] = []) => lines(report.filter((l) => l.severity === "error")).join("\n");

async function together(files: { name: string; data: Uint8Array }[], ran: Omit<Ran, "files">) {
  const data = new Uint8Array(await new Blob(files.map((f) => f.data as Uint8Array<ArrayBuffer>)).arrayBuffer());
  if (data.length > LIMITS.projectBytes) throw new Error(`the files are over ${LIMITS.projectBytes >> 20} MB`);
  return { body: JSON.stringify({ ...ran, files: files.map((f) => ({ name: f.name, size: f.data.length })) } satisfies Ran), data };
}

/** Run @a asked on the page's project and its board, each null where there is none. */
export async function kicadCli(project: string | null, board: string | null, asked: unknown) {
  const { of, command, options = {}, settings = {} } = read(asked, "command");
  const id = of === "board" ? board : project;
  if (!id) throw new Error(`No ${of} is open`);
  const params = new URLSearchParams(Object.entries(options).flatMap(([name, values]) => values.map((v) => [name, v])));
  if (command in CHECKS || (of === "board" && AS_JOBS.has(command))) return job(project, { of, command, params: params.toString() }, settings);
  const at = `/api/${of === "board" ? "boards" : "projects"}/${encodeURIComponent(id)}/export`;
  const res = await fetch(`${at}/${encodeURIComponent(command)}?${params}`, { cache: "no-store" });
  if (!res.ok) {
    const said = (await res.json().catch(() => ({}))) as { error?: string; exitCode?: number; report?: Line[] };
    return together([], { exitCode: said.exitCode || 1, report: [], error: errors(said.report) || said.error || `HTTP ${res.status}` });
  }
  const data = new Uint8Array(await res.arrayBuffer());
  const said = /filename\*=UTF-8''([^;]+)/i.exec(res.headers.get("Content-Disposition") ?? "");
  if (!said) throw new Error("The server's answer isn't a file");
  const name = decodeURIComponent(said[1]);
  const files = res.headers.has("X-SharedCopper-Files") ? await unzip(data, LIMITS.projectBytes, `the files are over ${LIMITS.projectBytes >> 20} MB`) : [{ name, data }];
  return together(files, { exitCode: 0, report: [] });
}

async function job(project: string | null, request: { of: string; command: string; params: string }, settings: Json) {
  if (!project) throw new Error("This board isn't in a project. In SharedCopper, kicad-cli needs a project for 3D exports, renderings, and checks. Add the board to a project and try again.");
  const at = `/api/projects/${encodeURIComponent(project)}/job`;
  const send = async <T>(url: string, body: object) => {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const answer = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as T & { error?: string };
    return { ok: res.ok, answer };
  };
  let entry = { type: CHECKS[request.command], settings: {} as Json };
  if (!entry.type) {
    const { ok, answer } = await send<typeof entry>(`${at}/entry`, request);
    if (!ok) return together([], { exitCode: 1, report: [], error: answer.error });
    entry = answer;
  }
  const { ok, answer } = await send<JobsetReply>(at, { type: entry.type, settings: { ...entry.settings, ...settings } });
  if (!ok) throw new Error(answer.error);
  // (A check that failed for what it found has its report all the same)
  const found = answer.files.map((f) => ({ name: f.name, data: Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0)) }));
  const error = answer.ok || found.length ? undefined : answer.error || errors(answer.report) || "The command failed";
  return together(found, { exitCode: answer.exitCode, report: lines(answer.report), error });
}
