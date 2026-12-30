// SPDX-License-Identifier: AGPL-3.0-or-later
// Zones that an edit leaves stale, on a board where filling them takes long (plans/b9-remote-compute.md): the edit goes
// out at once and the server fills them, with Alice and Bob on KiCad's video demo.
//   R1  Alice moves a part: the page isn't held up, her edit is a group of its own, and the server's fill of the zones
//       it changed follows by her name; both pages and the server have the same board
//   R2  History shows one version for the edit, and says what she did, not that zones were filled
//   R3  the checks wait for the fill: the server's DRC is of the board with its zones filled
//   R4  one undo takes back the move and the fill that the server did, exactly; with somebody else's edit since, the
//       zones follow again
//   R5  Alice and Bob edit at the same time: everything ends up the same everywhere, the zones as a fill makes them
//   R6  offline there is no server: the page fills them itself, in the edit's group
//   R7  so for the zones' own changes: a clearance goes out at once and the fill follows; Fill all, and a fill of one
//       zone, are the server's
//   R8  a small fill stays with the page: the same edit on complex_hierarchy, in one group
// Usage: as library-editor.mjs
import { base, context, crashed, createDemo, ev, finish, pageErrors, renderer, runs, site, sleep, step, until, watch } from "./library-harness.mjs";

async function open(name) {
  const p = watch(name, await (await context(name)).newPage());
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=board`);
  await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.drcPanel, null, { timeout: 180000 });
  return p;
}

const state = (p) =>
  ev(p, () => {
    const { session } = window.sharedcopper.collab;
    return { seq: session.serverSeq, pending: session.pendingCount, fill: session.fillJob, checked: session.drc?.seq ?? null, said: document.getElementById("zone-job").textContent };
  });
/** The board's versions after @a since, newest first. */
const versions = async (p, since) => {
  const id = await ev(p, () => window.sharedcopper.collab.session.doc);
  return (await p.page.evaluate((id) => fetch(`/api/boards/${id}/history`).then((r) => r.json()), id)).versions.filter((v) => v.seq > since);
};
/** @a kiid moved on @a p's page: how long that took, and what went out with it. */
const moved = (p, kiid, dx, dy) =>
  ev(
    p,
    async ([kiid, dx, dy]) => {
      const { collab, client } = window.sharedcopper;
      const t = performance.now();
      const r = await collab.session.edit(() => client.request("sharedcopper.edit.v1.MoveExact", { kiids: [kiid], dx, dy }));
      return { ok: r.ok, ms: Math.round(performance.now() - t), ops: collab.session.lastOps.map((o) => `${o.kind} ${o.type}`) };
    },
    [kiid, dx, dy],
  );
/** Until the server has filled what the edits left, and every page has it. */
async function filled(pages, after, ms = 30000) {
  await until(async () => {
    const all = await Promise.all(pages.map(state));
    return all.every((s) => s.pending === 0 && s.seq === all[0].seq && s.seq > after && s.fill?.status === "done");
  }, ms);
  await sleep(200);
}
const same = async (pages) => {
  for (const p of pages) await ev(p, () => window.sharedcopper.collab.session.settled());
  const server = await ev(pages[0], () => window.sharedcopper.collab.serverHash());
  const hashes = await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.boardHash())));
  return hashes.every((h) => h === server.hash);
};
/** How many zones a fill of them all, on the server, still changes. */
async function unfilled(p) {
  const before = await ev(p, () => {
    const { session } = window.sharedcopper.collab;
    const had = session.fillJob?.jid ?? null;
    session.fillOnServer();
    return had;
  });
  let job = null;
  await until(async () => {
    job = (await state(p)).fill;
    return !!job && job.jid !== before && job.jid !== "auto" && job.status !== "running";
  }, 60000);
  if (job.status !== "done") throw new Error(`the server's fill: ${job.error}`);
  return job.fill.changed;
}
// (Two capacitors: the planes, on inner layers, go around their holes)
const PARTS = ["00000000-0000-0000-0000-00005402ccbb", "00000000-0000-0000-0000-00005402ccc5"];
const at = (p, kiid) => ev(p, (k) => window.sharedcopper.collab.info(k).then((i) => [i.x, i.y]), kiid);

try {
  await createDemo("video");
  const [alice, bob] = await Promise.all([open("Alice"), open("Bob")]);
  const both = [alice, bob];
  // (The file's fills are of an older KiCad)
  const first = await unfilled(alice);
  await until(async () => (await state(bob)).seq === (await state(alice)).seq, 20000);

  let since = (await state(alice)).seq;
  const was = await at(alice, PARTS[0]);
  {
    const m = await moved(alice, PARTS[0], 2e6, 0);
    const during = await state(alice);
    await filled(both, since + 1);
    const settled = await ev(alice, () => window.sharedcopper.collab.session.settled(1000));
    const vs = await versions(alice, since);
    step(
      "R1 the edit goes out at once, and the server fills",
      {
        "the page isn't held up": m.ok && m.ms < 1500,
        "she knows that it's filled": settled,
        "a group of its own": m.ops.length === 1 && m.ops[0] === "modify FOOTPRINT",
        "then the fill, by her name": vs.length === 2 && vs[0].author === "Alice" && vs[0].follows === true && !vs[1].follows,
        "the panel says so": /^Filled \d+ zones/.test((await state(bob)).said),
        "the same everywhere": await same(both),
        "nothing left to fill": (await unfilled(alice)) === 0,
      },
      { first, m, during, vs, after: await state(alice) },
    );
  }

  if (runs("R2")) {
    await alice.page.click("#history-panel .panel-toggle");
    const row = alice.page.locator("#history-body .history-row").first();
    await row.waitFor({ timeout: 10000 });
    const text = await row.innerText();
    step("R2 History says what she did", { "one row": /Alice/.test(text), "her move": /mov/i.test(text), "not the fill": !/zone|fill/i.test(text) }, { text });
    await alice.page.click("#history-panel .panel-toggle");
  }

  if (runs("R3")) {
    const from = (await state(alice)).seq;
    await moved(alice, PARTS[0], 0, 1e6);
    await filled(both, from + 1);
    await until(async () => (await state(alice)).checked > from, 90000);
    const s = await state(alice);
    step("R3 the check is of the filled board", { "of the last version": s.checked === s.seq && s.seq === from + 2 }, { from, s });
  }

  if (runs("R4")) {
    const hash = () => ev(bob, () => window.sharedcopper.collab.boardHash());
    const start = await hash();
    const undo = async () => {
      const from = (await state(alice)).seq;
      const undone = await ev(alice, () => window.sharedcopper.collab.session.undo());
      return { undone, from };
    };
    let from = (await state(alice)).seq;
    await moved(alice, PARTS[0], 0, 1e6);
    await filled(both, from + 1);
    const moveHash = await hash();
    const one = await undo();
    await until(async () => (await state(bob)).seq > one.from, 20000);
    await ev(alice, () => window.sharedcopper.collab.session.settled());
    const vs = await versions(alice, one.from);
    const exact = { "undone": one.undone, "moved before": moveHash !== start, "exactly as it was": (await hash()) === start, "one version": vs.length === 1 && !vs[0].follows, "the same at first": await same(both) };

    from = (await state(alice)).seq;
    await moved(alice, PARTS[0], 0, 1e6);
    await moved(bob, PARTS[1], 3e5, 0);
    await filled(both, from + 2);
    const before = await at(alice, PARTS[0]);
    const two = await undo();
    await filled(both, two.from + 1);
    const vs2 = await versions(alice, two.from);
    const now = await at(bob, PARTS[0]);
    step(
      "R4 undo takes back the fill too, and the zones follow where others edited since",
      { ...exact, "it's back": now[1] === before[1] - 1e6, "and filled": vs2.length === 2 && vs2[0].follows === true, "the same everywhere": await same(both), "nothing left to fill": (await unfilled(alice)) === 0 },
      { was, before, now, vs, vs2, log: await ev(alice, () => window.sharedcopper.collab.session.log.slice(-9)) },
    );
    await ev(bob, () => window.sharedcopper.collab.session.undo());
    await filled(both, two.from + 3).catch(() => {});
  }

  if (runs("R5")) {
    const from = (await state(alice)).seq;
    const edits = [];
    for (let i = 0; i < 4; i++) edits.push(...(await Promise.all([moved(alice, PARTS[0], 0, 3e5), moved(bob, PARTS[1], 3e5, 0)])));
    await filled(both, from + 8);
    const vs = await versions(alice, from);
    step(
      "R5 two people at once",
      { "every edit is there": edits.every((e) => e.ok) && vs.filter((v) => !v.follows).length === 8, "filled less often than edited": vs.filter((v) => v.follows).length < 8, "the same everywhere": await same(both), "nothing left to fill": (await unfilled(alice)) === 0 },
      { edits, vs: vs.map((v) => [v.seq, v.author, v.follows ?? false, v.summary]) },
    );
  }

  if (runs("R6")) {
    const from = (await state(alice)).seq;
    await ev(alice, () => window.sharedcopper.collab.session.setOffline(true));
    const m = await moved(alice, PARTS[0], -3e5, 0);
    await ev(alice, () => window.sharedcopper.collab.session.setOffline(false));
    await until(async () => (await state(bob)).seq > from && (await state(alice)).pending === 0, 30000);
    await sleep(1500);
    const vs = await versions(alice, from);
    step("R6 offline, the page fills", { "in the edit's group": m.ok && m.ops.includes("modify ZONE"), "one version": vs.length === 1, "the same everywhere": await same(both), "nothing left to fill": (await unfilled(alice)) === 0 }, { m, vs });
  }

  if (runs("R7")) {
    const from = (await state(alice)).seq;
    const { zones } = await ev(alice, () => window.sharedcopper.client.request("sharedcopper.zone.v1.List", {}));
    const kiid = zones[0].kiid;
    await ev(alice, (k) => window.sharedcopper.collab.tool.select([k]), kiid);
    const field = alice.page.locator('#zone-form input[name="clearance"]');
    await field.waitFor({ timeout: 10000 });
    await field.fill("0.5");
    const t = Date.now();
    await field.press("Tab");
    await until(async () => /^Zone updated/.test(await alice.page.locator("#status").innerText()), 20000);
    const ms = Date.now() - t;
    await filled(both, from + 1);
    const vs = await versions(alice, from);
    const left = await unfilled(alice);
    // (Unfilled here, so that there is something to do)
    const empty = () => ev(alice, (k) => window.sharedcopper.collab.session.edit(() => window.sharedcopper.client.request("sharedcopper.zone.v1.Fill", { kiids: [k], unfill: true }), { refill: false }).then((r) => r.ok), kiid);
    const isFilled = () => ev(bob, (k) => window.sharedcopper.collab.zoneInfo(k).then((i) => i.filled), kiid);
    await empty();
    await until(async () => !(await isFilled()), 10000);
    const before = (await state(alice)).seq;
    await alice.page.click("#zone-fill");
    await until(async () => /on the server/.test(await alice.page.locator("#status").innerText()), 10000);
    const all = { said: await alice.page.locator("#status").innerText(), filled: await until(isFilled, 30000), vs: await versions(alice, before) };
    step(
      "R7 the zones' own changes",
      { "a clearance goes out at once": ms < 1500 && vs.length === 2 && vs[0].follows === true && !vs[1].follows, "nothing left to fill": left === 0, "Fill all is the server's": all.filled === true && all.vs.length === 1, "the same everywhere": await same(both) },
      { ms, vs, left, all },
    );
  }

  for (const p of both) await p.page.close();
  if (runs("R8")) {
    await createDemo("complex_hierarchy");
    const carol = await open("Carol");
    await unfilled(carol);
    since = (await state(carol)).seq;
    const kiid = await ev(carol, () => window.sharedcopper.collab.list("FOOTPRINT").then((l) => l[0].kiid));
    const m = await moved(carol, kiid, 1e6, 0);
    await sleep(1500);
    const vs = await versions(carol, since);
    step("R8 a small fill stays with the page", { "with the edit": m.ok && m.ops.includes("modify FOOTPRINT") && m.ops.includes("modify ZONE"), "one version": vs.length === 1, "the same on the server": await same([carol]) }, { m, vs });
  }
  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
