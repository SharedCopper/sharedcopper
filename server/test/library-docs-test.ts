// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A library document's bookkeeping, without a core (plans/symbol-editor.md, "The project's file follows the document"):
// which files are one library, what a document finds when it opens after a crash, when it is written, and how git
// commits what was written. The document itself, with KiCad, is tested in the browser suite.
//
//   node --test server/test/library-docs-test.ts       exits 1 if a check fails

import assert from "node:assert/strict";
import { mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { GAP_MS, planCommits, timeline, type GitImport, type GitVersion } from "../src/git-plan.ts";
import {
  filesHash,
  LIBRARY_EDITS,
  libraryDocId,
  libraryFiles,
  libraryOf,
  LibraryWriter,
  parseLibraryDoc,
  ownedLibraryDocId,
  parseOwnedLibraryDoc,
  pathInProject,
  readRecord,
  reconcile,
  WRITE_AFTER_MS,
  WRITE_EVERY_MS,
  writeRecord,
} from "../src/library-docs.ts";

const bytes = (s: string) => new TextEncoder().encode(s);

test("which library a file is in", () => {
  assert.deepEqual(libraryOf("lib/a.kicad_sym"), { path: "lib/a.kicad_sym", folder: false, kind: "symbols" });
  assert.deepEqual(libraryOf("lib/b.kicad_symdir/R.kicad_sym"), { path: "lib/b.kicad_symdir", folder: true, kind: "symbols" });
  assert.deepEqual(libraryOf("lib/b.kicad_symdir"), { path: "lib/b.kicad_symdir", folder: true, kind: "symbols" });
  assert.deepEqual(libraryOf("lib/c.pretty/R.kicad_mod"), { path: "lib/c.pretty", folder: true, kind: "footprints" });
  assert.deepEqual(libraryOf("lib/c.pretty"), { path: "lib/c.pretty", folder: true, kind: "footprints" });
  assert.deepEqual(libraryOf("lib/house.kicad_wks"), { path: "lib/house.kicad_wks", folder: false, kind: "sheets" });
  // (KiCad reads footprints from a .pretty folder only)
  for (const other of ["a.kicad_sch", "lib/R.kicad_mod", "lib/c.pretty/R.kicad_sym.bak", "sym-lib-table", "a.kicad_sym.bak", "lib/b.kicad_symdir/readme.md"])
    assert.equal(libraryOf(other), null, other);
  const all = new Map([
    ["lib/a.kicad_sym", 1],
    ["lib/b.kicad_symdir/R.kicad_sym", 2],
    ["lib/b.kicad_symdir/C.kicad_sym", 3],
    ["a.kicad_sch", 4],
  ]);
  assert.deepEqual([...libraryFiles("lib/b.kicad_symdir", all)], [["R.kicad_sym", 2], ["C.kicad_sym", 3]]);
  assert.deepEqual([...libraryFiles("lib/a.kicad_sym", all)], [["a.kicad_sym", 1]]);
  assert.equal(pathInProject("lib/b.kicad_symdir", true, "R.kicad_sym"), "lib/b.kicad_symdir/R.kicad_sym");
  assert.equal(pathInProject("lib/a.kicad_sym", false, "a.kicad_sym"), "lib/a.kicad_sym");
});

test("a library document's id", () => {
  for (const path of ["a.kicad_sym", "lib/a b.kicad_sym", "lib/b.kicad_symdir", "lib/c.pretty", "house.kicad_wks"])
    assert.deepEqual(parseLibraryDoc(libraryDocId("p1", path)), { project: "p1", path });
  // (A file inside a folder library isn't a library; the folder is)
  for (const id of ["sch:p1", "p1", "lib:p1", "lib:p1/", "lib:/a.kicad_sym", "lib:p1/a.kicad_sch", "lib:p1/b.kicad_symdir/R.kicad_sym"])
    assert.equal(parseLibraryDoc(id), null, id);
});

test("the id of a user's or an organization's library document is never a project's", () => {
  const id = ownedLibraryDocId("user", "u1", "libs/a.kicad_sym");
  assert.deepEqual(parseOwnedLibraryDoc(id), { kind: "user", owner: "u1", path: "libs/a.kicad_sym" });
  assert.deepEqual(parseOwnedLibraryDoc(ownedLibraryDocId("org", "o1", "libs/F.pretty")), { kind: "org", owner: "o1", path: "libs/F.pretty" });
  assert.equal(parseLibraryDoc(id), null);
  assert.equal(parseOwnedLibraryDoc(libraryDocId("u1", "libs/a.kicad_sym")), null);
  for (const other of ["ulib:u1", "ulib:/a.kicad_sym", "ulib:u1/sym-lib-table", "ulib:u1/libs/F.pretty/R.kicad_mod", "olib:o1", "olib:/a.kicad_sym"]) assert.equal(parseOwnedLibraryDoc(other), null, other);
});

test("the files' hash", () => {
  const a = filesHash([["x", bytes("1")], ["y", bytes("2")]]);
  assert.equal(filesHash([["y", bytes("2")], ["x", bytes("1")]]), a);
  assert.notEqual(filesHash([["x", bytes("2")], ["y", bytes("1")]]), a);
  assert.notEqual(filesHash([["x", bytes("1")]]), a);
});

test("opening after a crash", () => {
  const written = { seq: 3, files: "A" };
  const pending = { seq: 7, files: "B" };
  // Nothing happened, or only the document moved on
  assert.deepEqual(reconcile({ path: "p", written }, "A"), { record: { path: "p", written }, state: "same" });
  // Before the file list changed: the write-out never happened
  assert.deepEqual(reconcile({ path: "p", written, pending }, "A"), { record: { path: "p", written }, state: "same" });
  // After it: it did
  assert.deepEqual(reconcile({ path: "p", written, pending }, "B"), { record: { path: "p", written: pending }, state: "same" });
  // Someone else's file
  assert.equal(reconcile({ path: "p", written, pending }, "C").state, "changed");
  assert.equal(reconcile({ path: "p", written }, "B").state, "changed");
});

test("the record on disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "library-docs-"));
  try {
    assert.equal(readRecord(dir), null);
    const record = { path: "lib/a.kicad_sym", written: { seq: 1, files: "A" } };
    writeRecord(dir, record);
    assert.deepEqual(readRecord(dir), record);
    unlinkSync(join(dir, "library.json"));
  } finally {
    rmdirSync(dir);
  }
});

test("when a library is written", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  try {
    const wrote: number[] = [];
    let fail = false;
    const w = new LibraryWriter(
      async () => {
        wrote.push(Date.now());
        if (fail) throw new Error("no disk");
        w.settled("d");
      },
      () => {},
    );
    const settle = () => new Promise<void>((r) => setImmediate(r));
    const start = Date.now();
    w.changed("d");
    mock.timers.tick(WRITE_AFTER_MS - 1);
    assert.equal(wrote.length, 0);
    mock.timers.tick(1);
    await settle();
    assert.deepEqual(wrote, [start + WRITE_AFTER_MS]);

    // Edits every 10 s never leave a 20 s gap: written at 5 minutes all the same
    wrote.length = 0;
    const first = Date.now();
    for (let t = 0; t < WRITE_EVERY_MS - 10_000; t += 10_000) {
      w.changed("d");
      mock.timers.tick(10_000);
    }
    w.changed("d");
    assert.equal(wrote.length, 0);
    mock.timers.tick(10_000);
    await settle();
    assert.deepEqual(wrote, [first + WRITE_EVERY_MS]);

    // A failed write is tried again, and a good one ends it
    wrote.length = 0;
    fail = true;
    w.changed("d");
    mock.timers.tick(WRITE_AFTER_MS);
    await settle();
    assert.equal(wrote.length, 1);
    fail = false;
    mock.timers.tick(WRITE_EVERY_MS);
    await settle();
    assert.equal(wrote.length, 2);
    mock.timers.tick(WRITE_EVERY_MS * 3);
    await settle();
    assert.equal(wrote.length, 2);
  } finally {
    mock.timers.reset();
  }
});

test("git: library edits join the edits around them", () => {
  const from = { schematic: 0, board: null, imports: 0 };
  const T = 1_000_000_000;
  const min = 60_000;
  const sch = (seq: number, at: number, author: string, name?: string): GitVersion => ({ doc: "schematic", seq, at, author, summary: `edit ${seq}`, name });
  const lib = (n: number, at: number, author: string, before: number, source: string | null = LIBRARY_EDITS): GitImport => ({
    n,
    at,
    author,
    source,
    versions: {},
    seqsBefore: { schematic: before, board: null },
    files: [{ path: "lib/a.kicad_sym", action: "updated" }],
  });
  const plan = (versions: GitVersion[], imports: GitImport[]) => planCommits(timeline(from, versions, [], imports));

  // An hour in the editor, written every five minutes: one commit
  const hour = plan([], Array.from({ length: 12 }, (_, i) => lib(i + 1, T + i * 5 * min, i < 8 ? "Ann" : "Bo", 0)));
  assert.equal(hour.length, 1);
  assert.equal(hour[0].author, "Ann");
  assert.deepEqual(hour[0].state, { schematic: 0, board: null, imports: 12 });
  assert.match(hour[0].message, /^Edited the library file lib\/a\.kicad_sym\n\nLibrary file lib\/a\.kicad_sym by Ann and Bo\n/);
  assert.match(hour[0].message, /Co-authored-by: Bo <>/);

  // With schematic edits around it
  const mixed = plan([sch(1, T, "Ann"), sch(2, T + 2 * min, "Ann")], [lib(1, T + min, "Ann", 1)]);
  assert.equal(mixed.length, 1);
  assert.match(mixed[0].message, /^Edited the schematic and the library file lib\/a\.kicad_sym \(2 versions\)\n/);
  assert.deepEqual(mixed[0].state, { schematic: 2, board: null, imports: 1 });

  // One schematic edit alone keeps its own subject
  assert.match(plan([sch(1, T, "Ann")], [])[0].message, /^Schematic: edit 1\n/);

  // A gap, a name, and a real import still end a commit
  assert.equal(plan([], [lib(1, T, "Ann", 0), lib(2, T + GAP_MS + 1, "Ann", 0)]).length, 2);
  const named = plan([sch(1, T + min, "Ann", "Rev A")], [lib(1, T, "Ann", 0), lib(2, T + 2 * min, "Ann", 1)]);
  assert.deepEqual(named.map((c) => c.kind), ["named", "edits"]);
  const imported = plan([], [lib(1, T, "Ann", 0), lib(2, T + min, "Bo", 0, "upload"), lib(3, T + 2 * min, "Ann", 0)]);
  assert.deepEqual(imported.map((c) => c.kind), ["edits", "import", "edits"]);
});
