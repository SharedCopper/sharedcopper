// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The add-in's problem reports, end to end: its report form (SwHarness report) against the server's own report route
// (server/src/mcad/api.ts, feedback.ts) on a fresh database on 127.0.0.1.
//
//   node mcad/solidworks/test/report-test.ts <work dir> [baseline.idx]
//
//  1. the add-in: what is taken out of a report, crashes found at the next start, the log's turn, and the form
//  2. the server keeps what it sent: the message, the versions and failures, and the file, under the tool's name
// With a baseline (node server/test/mcad-idx-test.ts --out <dir>), also in a hidden SolidWorks: what it says of itself,
// a failure in a real board, and the design in the file when the user includes it. Exits 1 if any check fails.

import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FsBlobStore } from "../../../server/src/blobs.ts";
import { DB_FILE, MetaDb } from "../../../server/src/db.ts";
import { FeedbackDb, FeedbackUpstream, peerReport } from "../../../server/src/feedback.ts";
import { mcadApi, mcadPeerCall } from "../../../server/src/mcad/api.ts";
import { McadError, type McadExchange } from "../../../server/src/mcad/exchange.ts";

const here = dirname(fileURLToPath(import.meta.url));
const harness = resolve(here, "../bin/harness/Debug/SwHarness.exe");
const work = resolve(process.argv[2] ?? join(here, "../bin/report-test"));
const baseline = process.argv[3] ? resolve(process.argv[3]) : null;
mkdirSync(work, { recursive: true });

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail !== "" ? `: ${JSON.stringify(detail).slice(0, 600)}` : ""}`);
}

const code = "report-test-link-code-7f3a";
const dir = mkdtempSync(join(tmpdir(), "sc-report-"));
const db = new MetaDb(join(dir, DB_FILE));
const blobs = new FsBlobStore(dir);
const feedback = new FeedbackDb(db);
// Never started: a copy stays in the outbox
const upstream = new FeedbackUpstream({ url: "https://receiver.invalid/", instance: "https://app.example.com", revision: null, feedback, blobs, log: () => {} });
upstream.stop();
const exchange = {
  isGone: () => false,
  hasLinkCode: () => true,
  isLinkCode: (_b: string, _p: string, token: string | null) => token === code,
  authorize(board: string, id: string, token: string | null) {
    if (token !== code) throw new McadError(403, "wrong code");
    return { id, board, name: "SolidWorks on Bench", createdBy: "Ada", tokenHash: "x" };
  },
} as unknown as McadExchange;

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const parts = url.pathname.split("/").filter(Boolean);
  const json = (r: typeof res, status: number, b: unknown) => void r.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(b));
  const rest = parts.slice(4);
  if (parts[3] !== "mcad" || !mcadPeerCall(exchange, req, parts[2], rest)) return json(res, 404, { error: "unknown endpoint" });
  mcadApi(exchange, json, req, res, parts[2], rest, url.searchParams, null, (p, rq, rs) => peerReport({ feedback, blobs, upstream, viewer: async () => null }, p, rq, rs)).catch((e) =>
    json(res, (e as { status?: number }).status ?? 500, { error: (e as Error).message }),
  );
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const link = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/boards/b1/mcad/p1`;

const { exit, out } = await new Promise<{ exit: number; out: string }>((done) =>
  execFile(harness, ["report", work, link, code, ...(baseline ? [baseline] : [])], { encoding: "utf8", timeout: 900_000, maxBuffer: 1 << 26 }, (err, stdout, stderr) =>
    done({ exit: err ? (typeof err.code === "number" ? err.code : 1) : 0, out: `${stdout}${err ? stderr : ""}` }),
  ),
);
console.log(out.trim());
check("the harness's own checks pass", exit === 0, exit);

const rows = await feedback.after(undefined, 10);
check("the server kept each report", rows.length === (baseline ? 2 : 1), rows.length);
for (const row of rows) {
  const m = row.metadata as { peer: { name: string }; solidworks: Record<string, unknown>; failures: { while: string; error: string; steps: string[] }[] };
  check("the message, under the tool's name, with a copy asked for", row.text === "It stopped" && row.userId === null && m.peer.name === "SolidWorks on Bench" && row.upstream === "pending", row);
  check("the add-in's version and build", /^\d+\.\d+\.\d+$/.test(String(m.solidworks.addIn)) && /^[0-9a-f]{7,}/.test(String(m.solidworks.revision)), m.solidworks);
  check("the crash, then the failure", m.failures.some((f) => f.error.includes("couldn't extrude Zone GND in <folder>\\a.SLDPRT")), m.failures);
  const file = (await blobs.get(`feedback/${row.id}/file/${row.fileName}`))!;
  const names = Buffer.from(file).toString("latin1");
  check("the file, with the log", row.fileName === "sharedcopper-report.zip" && names.includes("addin.log"), row.fileName);
  check("neither the link code nor the work folder went out", !JSON.stringify(row).includes(code) && !JSON.stringify(row).toLowerCase().includes(JSON.stringify(work).slice(1, -1).toLowerCase()));
}
if (baseline && rows.length === 2) {
  const names = Buffer.from((await blobs.get(`feedback/${rows[1].id}/file/${rows[1].fileName}`))!).toString("latin1");
  check("the design, when included", names.includes("design/board.sharedcopper.xml") && names.includes("design/last-message.idx"));
}

server.close();
db.close();
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
