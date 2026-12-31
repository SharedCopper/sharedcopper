// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Jobsets' files, runs, and downloads (app/src/jobsets/), and the server's Copy Files and Archive Project
// (server/src/jobset-files.ts).

import { expect, test } from "bun:test";
import { filesToArchive, planCopy } from "../../../server/src/jobset-files";
import { destinationFiles, destinationTitle, downloadName, jobsFor, parseJobset, runJobset, withMovedJob, withoutJob, writeJobset, type Job, type JobRun, type JobsetReply } from "../../src/jobsets/jobset";
import { expandPath, textVariables } from "../../src/jobsets/paths";

const vars = { project: "amp", text: { REV: "B", NAME: "${PROJECTNAME}-${REV}" } };
const job = (id: string, type = "pcb_export_gerbers", settings = {}): Job => ({ id, type, description: "", settings });
const out = (id: string, type: "folder" | "archive", output_path: string, only: string[] = []) => ({ id, type, description: "", only, settings: { output_path } });
const set = () => ({ jobs: [job("a"), job("b"), job("c")], outputs: [out("x", "archive", "out/fab.zip"), out("y", "folder", "docs", ["c", "a"])], meta: { version: 1 } });

test("a path's variables, one naming another; an unknown one stays", () => {
  expect(expandPath("${NAME}/$(REV)/${WHAT}.zip", vars)).toBe("amp-B/B/${WHAT}.zip");
  expect(expandPath("${KIPRJMOD}\\out", vars)).toBe("./out");
  expect(expandPath("${A}", { project: "p", text: { A: "${A}x" } })).toContain("${A}");
  expect(textVariables(new TextEncoder().encode('{"text_variables":{"N":1}}'))).toEqual({ N: "1" });
  expect(textVariables(null)).toEqual({});
});

test("a jobset's file: what may be left out, what isn't known here is kept, keys in KiCad's order", () => {
  const read = parseJobset('{"outputs":[{"type":"folder","new":1}],"jobs":[{"type":"sch_erc","id":"e"}],"later":{"b":1,"a":2}}');
  expect(read.jobs[0]).toEqual({ id: "e", type: "sch_erc", description: "", settings: {} });
  expect(read.outputs[0]).toMatchObject({ type: "folder", new: 1, only: [], description: "" });
  expect(read.outputs[0].id).toBeTruthy();
  const text = writeJobset(read);
  expect(text.indexOf('"jobs"')).toBeLessThan(text.indexOf('"later"'));
  expect(text.indexOf('"a": 2')).toBeLessThan(text.indexOf('"b": 1'));
  expect(writeJobset(parseJobset(text))).toBe(text);
  expect(() => parseJobset("[]")).toThrow("not a jobset");
});

test("a destination's jobs: all, or its own in its order; one that loses its only job doesn't get them all", () => {
  const s = set();
  expect(jobsFor(s, s.outputs[0]).map((j) => j.id)).toEqual(["a", "b", "c"]);
  expect(jobsFor(s, s.outputs[1]).map((j) => j.id)).toEqual(["c", "a"]);
  const without = withoutJob(withoutJob(s, "a"), "c");
  expect(without.jobs.map((j) => j.id)).toEqual(["b"]);
  expect(jobsFor(without, without.outputs[1])).toEqual([]);
  expect(withMovedJob(s, "a", 1).jobs.map((j) => j.id)).toEqual(["b", "a", "c"]);
  expect(withMovedJob(s, "a", -1)).toBe(s);
});

const reply = (name: string, more: Partial<JobsetReply> = {}): JobsetReply => ({ ok: true, exitCode: 0, report: [], files: [{ name, data: btoa(name) }], at: { schematic: 3, board: 7 }, ...more });

test("a run: each job once, on what the first was given; a failure keeps its destination's files back, violations don't", async () => {
  const s = set();
  s.jobs.push(job("no", "special_execute"));
  const runs = new Map<string, JobRun>();
  const asked: unknown[] = [];
  const send = async (j: Job, at?: unknown) => {
    asked.push([j.id, at]);
    if (j.id === "a") return reply("a", { ok: false, exitCode: 5 });
    if (j.id === "b") return reply("b", { ok: false, exitCode: 1, report: [{ severity: "error", text: "No layers.\n" }] });
    return reply("c");
  };
  await runJobset(s, s.outputs, runs, send, () => {}, new AbortController().signal);
  const at = { schematic: 3, board: 7 };
  expect(asked).toEqual([["a", undefined], ["b", at], ["c", at]]);
  expect(runs.get("a")).toMatchObject({ state: "failed", violations: true });
  expect(runs.get("b")).toMatchObject({ state: "failed", error: "No layers." });
  expect(runs.get("no")!.state).toBe("left out");
  expect(destinationFiles(s, s.outputs[0], runs)).toEqual({ files: new Map(), error: "PCB: Export Gerbers failed." });
  expect([...destinationFiles(s, s.outputs[1], runs).files.keys()]).toEqual(["c", "a"]);
});

test("a run that is stopped, and jobs that didn't run", async () => {
  const s = set();
  const runs = new Map<string, JobRun>();
  const stop = new AbortController();
  await runJobset(s, s.outputs, runs, async (j) => (stop.abort(), reply(j.id)), () => {}, stop.signal);
  expect([...runs.values()].map((r) => r.state)).toEqual(["done", "stopped", "stopped"]);
  expect(destinationFiles(s, s.outputs[1], runs).error).toBe("Not all of its jobs ran.");
});

test("a download's name", () => {
  expect(downloadName(out("x", "archive", "out/${NAME}.zip"), vars)).toBe("amp-B");
  expect(downloadName(out("x", "folder", "out/docs/"), vars)).toBe("docs");
  expect(downloadName(out("x", "folder", ""), vars)).toBe("amp");
  expect(destinationTitle(out("x", "archive", "${PROJECTNAME}.zip"), vars)).toBe("amp.zip");
  expect(destinationTitle({ ...out("x", "folder", "a"), description: "Docs" }, vars)).toBe("Docs");
});

const PATHS = ["amp.kicad_pro", "amp.kicad_sch", "docs/a.pdf", "docs/sub/b.txt", "docs/x.lck", "libs/one.kicad_sym", "read me.md"];
const copied = (settings: Record<string, unknown>) => planCopy(PATHS, settings, vars);
const names = (settings: Record<string, unknown>) => copied(settings).copies.map((c) => c.name);

test("Copy Files: a file, a folder with and without its name, a pattern; never outside the project", () => {
  expect(names({ source: "${PROJECTNAME}.kicad_sch", dest: "src" })).toEqual(["src/amp.kicad_sch"]);
  expect(names({ source: "docs", dest: "" })).toEqual(["docs/a.pdf", "docs/sub/b.txt"]);
  expect(names({ source: "${KIPRJMOD}/docs/", dest: "all" })).toEqual(["all/a.pdf", "all/sub/b.txt"]);
  expect(names({ source: "amp.kicad_*", dest: "" })).toEqual(["amp.kicad_pro", "amp.kicad_sch"]);
  expect(names({ source: "docs/*", dest: "" })).toEqual(["a.pdf", "sub/b.txt"]);
  expect(copied({ source: "../secret" }).error).toBe("../secret is outside the project's folder.");
  expect(copied({ source: "/etc/passwd" }).error).toContain("is outside the project's folder");
  expect(copied({ source: "docs", dest: "../../up" }).error).toContain("must stay inside the download");
  expect(copied({ source: "gone.txt" }).error).toBe("There is no gone.txt in the project.");
  expect(copied({ source: "*.zzz" })).toEqual({ copies: [] });
  expect(copied({ source: "*.zzz", zero_copies_error: true }).error).toBe("No files of the project match *.zzz.");
  expect(copied({}).error).toBe("No source path is set.");
});

test("Archive Project: KiCad's files, and with the extra ones", () => {
  const paths = [...PATHS, ".git/config", "sym-lib-table", "fab/amp-F_Cu.gtl", "fab/amp.gm1", "case.STEP"];
  expect(filesToArchive(paths, false)).toEqual(["amp.kicad_pro", "amp.kicad_sch", "libs/one.kicad_sym", "sym-lib-table"]);
  expect(filesToArchive(paths, true)).toEqual(["amp.kicad_pro", "amp.kicad_sch", "docs/a.pdf", "docs/sub/b.txt", "libs/one.kicad_sym", "sym-lib-table", "fab/amp-F_Cu.gtl", "fab/amp.gm1", "case.STEP"]);
});
