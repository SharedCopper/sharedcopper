// SPDX-License-Identifier: AGPL-3.0-or-later
//
// When the server checks documents by itself (server/src/checks.ts), with stand-in documents and jobs, no core: once a
// document is quiet, and at the latest a while after the first change; one check at a time; only with an editor there,
// where the repo's setting allows it, and where there's something new; a slow one less often, and one that never ends
// not again.
//
//   node server/test/checks-test.ts        exits 1 if any check fails

import { ContinuousChecks, type ChecksOptions } from "../src/checks.ts";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let failed = 0;
const check = (name: string, pass: boolean, detail: unknown = {}) => {
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass ? "" : `: ${JSON.stringify(detail)}`}`);
  if (!pass) failed++;
};

/** A document: how long its check takes, and when each began (ms since the start) and of which seq. */
class Doc {
  seq = 0;
  hasEditors = true;
  checkedAt: number | null | undefined;
  get unchecked() {
    // (null: neither a board nor a schematic)
    return this.checkedAt !== null && this.checkedAt !== this.seq;
  }
  readonly began: number[] = [];
  readonly of: number[] = [];
  private readonly ms: number;
  private readonly t0 = performance.now();
  private readonly fails: boolean;
  static busy = 0;
  static most = 0;
  constructor(ms = 5, fails = false) {
    this.ms = ms;
    this.fails = fails;
  }
  async check() {
    const { seq } = this;
    this.began.push(performance.now() - this.t0);
    this.of.push(seq);
    Doc.most = Math.max(Doc.most, ++Doc.busy);
    // (Ended by the worker's close, as a job is)
    await Promise.race([sleep(this.ms), closing.promise.then(() => Promise.reject(new Error("job worker exited")))]).finally(() => Doc.busy--);
    if (this.fails) throw new Error("the core aborted");
    this.checkedAt = seq;
  }
}

/** Until the worker is closed, and closing it. */
const ending = () => {
  let resolve = () => {};
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};
let closing = ending();
let closes = 0;
const jobs = {
  close: async () => {
    closes++;
    closing.resolve();
    closing = ending();
  },
} as unknown as ChecksOptions["jobs"];

const start = (docs: Record<string, Doc>, o: Partial<ChecksOptions> = {}) =>
  new ContinuousChecks({
    peek: (id) => docs[id] as never,
    jobs,
    enabled: async () => true,
    quietMs: 60,
    maxWaitMs: 250,
    rest: 0,
    limitMs: 5000,
    log: () => {},
    ...o,
  });
const edit = (c: ContinuousChecks, docs: Record<string, Doc>, id: string) => {
  docs[id].seq++;
  c.changed(id);
};

{
  const docs = { a: new Doc() };
  const c = start(docs);
  for (let i = 0; i < 4; i++) {
    edit(c, docs, "a");
    await sleep(20);
  }
  await sleep(200);
  check("C1 one check for edits that come close together, of the last one", docs.a.of.join() === "4", docs.a);
  c.changed("a");
  await sleep(150);
  check("C2 opened again with nothing new: none", docs.a.of.length === 1, docs.a);
  c.close();
}

{
  const docs = { a: new Doc() };
  const c = start(docs);
  const until = performance.now() + 700;
  while (performance.now() < until) {
    edit(c, docs, "a");
    await sleep(20);
  }
  const during = docs.a.of.length;
  await sleep(200);
  check("C3 edits that never pause are checked now and then, and the last one after them", during >= 1 && during <= 3 && docs.a.checkedAt === docs.a.seq, { during, ...docs.a });
  c.close();
}

{
  const docs = { a: new Doc(80), b: new Doc(80), c: new Doc(80) };
  Doc.most = 0;
  const c = start(docs);
  for (const id of ["a", "b", "c"]) edit(c, docs, id);
  await sleep(600);
  check("C4 one at a time, and everyone's turn comes", Doc.most === 1 && Object.values(docs).every((d) => d.of.length === 1), { most: Doc.most, docs });
  c.close();
}

{
  const docs = { nobody: new Doc(), off: new Doc(), library: new Doc() };
  docs.nobody.hasEditors = false;
  docs.library.checkedAt = null;
  const c = start(docs, { enabled: async (id) => id !== "off" });
  for (const id of ["nobody", "off", "library", "gone"]) c.changed(id);
  await sleep(250);
  check("C5 not without an editor, not where it's off, not where there's nothing to check", Object.values(docs).every((d) => !d.of.length), docs);
  docs.nobody.hasEditors = true;
  c.changed("nobody");
  await sleep(150);
  check("C6 but once somebody opens it", docs.nobody.of.length === 1, docs.nobody);
  c.close();
}

{
  const docs = { slow: new Doc(100), quick: new Doc(5) };
  const c = start(docs, { rest: 4 });
  edit(c, docs, "slow");
  await sleep(200);
  edit(c, docs, "slow");
  edit(c, docs, "quick");
  await sleep(200);
  const waits = docs.slow.of.length === 1 && docs.quick.of.length === 1;
  await sleep(500);
  const gap = docs.slow.began[1] - docs.slow.began[0];
  check("C7 a slow one rests, and holds nobody else up", waits && docs.slow.of.length === 2 && gap >= 480, { waits, gap, docs });
  c.close();
}

{
  const docs = { broken: new Doc(5, true), fine: new Doc() };
  const c = start(docs);
  edit(c, docs, "broken");
  await sleep(120);
  edit(c, docs, "fine");
  edit(c, docs, "broken");
  await sleep(250);
  check("C8 one that fails is tried again with the next change, and the others go on", docs.broken.of.length === 2 && docs.fine.of.length === 1 && c.stats.failed === 2, { docs, stats: c.stats });
  c.close();
}

{
  const docs = { endless: new Doc(60_000), fine: new Doc() };
  const c = start(docs, { limitMs: 100 });
  closes = 0;
  edit(c, docs, "endless");
  await sleep(300);
  const ended = closes === 1;
  edit(c, docs, "endless");
  edit(c, docs, "fine");
  await sleep(250);
  const once = docs.endless.of.length === 1 && docs.fine.of.length === 1;
  c.forget("endless");
  edit(c, docs, "endless");
  await sleep(100);
  check("C9 one that takes too long is ended, and not tried again until the document is opened anew", ended && once && docs.endless.of.length === 2, { ended, once, docs });
  c.close();
}

{
  const docs = { a: new Doc() };
  const c = start(docs);
  edit(c, docs, "a");
  c.close();
  await sleep(150);
  check("C10 nothing after the end", docs.a.of.length === 0, docs.a);
}

console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
