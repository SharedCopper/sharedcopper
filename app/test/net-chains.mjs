// SPDX-License-Identifier: AGPL-3.0-or-later
// Net chains end to end (app/src/schematic/net-chains-panel.ts, core-harness/src/sch_net_chains.cpp, board_net_chains.cpp) on
// KiCad's pic_programmer demo, with the document server (data dir) and headless pages of Alice and Bob:
//   N1  a part's menu opens the Net Chains panel with the ones at that part
//   N2  one of them, picked: lit on the sheet with a name to change; Enter makes it, for Bob too; a taken name is refused
//   N3  a wire on it: its card says the chain; all of the chain, on the board too; Esc clears both
//   N4  a pin's menu: another end, and the net taken out of it; an undo each
//   N5  between two parts or pins: what joins them, and why nothing does
//   N6  Schematic Setup's page leads to the panel
//   B1  Update PCB brings the chains to the board, on Bob's too
//   B2  the board's menu and ` light the whole chain, and the schematic follows; a pad becomes an end; an undo
//   P1  phone width (390 px)
//   V1  whoever can only look has the chains, but nothing to make or change
//
//   node net-chains.mjs <library-editor.mjs's arguments>
import { join } from "node:path";
import { testAccount } from "../../server/test/test-org.ts";
import { base, context, crashed, createDemo, dataDir, ev, finish, out, pageErrors, renderer, runs, site, step, until, viewer, watch } from "./library-harness.mjs";

const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });

async function openProject(name, { view = "sch", ctx } = {}) {
  const p = watch(name, await (ctx ?? (await context(name))).newPage());
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=${view}`);
  await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.project?.session?.connected, null, { timeout: 180000 });
  return p;
}

const PANEL = "#sch-netchains";
const NAME = "LINE_A";
/** What the panel lists, and what is lit on the schematic. */
const listed = (p) =>
  ev(p, () => {
    const { netChains, pane } = window.sharedcopper.project;
    return { shown: netChains.shown, chains: netChains.chains, potentials: netChains.potentials, picked: netChains.picked, lit: pane.chain, net: pane.net };
  });
const seqOf = (p, which) =>
  ev(p, async (w) => {
    const session = w === "sch" ? window.sharedcopper.project.session : window.sharedcopper.collab.session;
    await session.settled(20000);
    return session.serverSeq;
  }, which);
const undo = async (p, which = "sch") => {
  const s = await seqOf(p, which);
  await ev(p, (w) => (w === "sch" ? window.sharedcopper.project.session : window.sharedcopper.collab.session).undo(), which);
  return !!(await until(async () => (await seqOf(p, which)) > s));
};
const chainsOf = (p) => ev(p, async () => (await window.sharedcopper.client.request("sharedcopper.schchains.v1.List", {})).chains);
const statusOf = (p) => p.page.textContent("#status");

/** The menu of a schematic item: a symbol's UUID, or a pin's. */
async function menuAt(p, kiids) {
  await p.page.keyboard.press("Escape");
  await ev(p, async (k) => {
    const { tools, contextMenu, pane } = window.sharedcopper.project;
    await tools.select(k);
    const { cx = 0, cy = 0 } = pane.viewport() ?? {};
    await contextMenu.open({ x: cx, y: cy }, { x: 40, y: 40 });
  }, kiids);
}
/** Its Net Chain submenu's entries. */
async function chainMenu(p) {
  const item = p.page.locator('[role="menuitem"][data-label="Net Chain"]');
  await p.page.locator('[role="menu"]:visible').first().waitFor({ timeout: 10000 });
  if (!(await item.count())) return [];
  await item.hover();
  await p.page.getByRole("menu", { name: "Net Chain" }).waitFor({ timeout: 5000 });
  // (a submenu with no room beside its menu lies over it, under its own name)
  return (await p.page.getByRole("menu", { name: "Net Chain" }).getByRole("menuitem").allTextContents()).filter((t) => t !== "Net Chain");
}
const chooseChain = (p, name) => p.page.getByRole("menu", { name: "Net Chain" }).getByRole("menuitem", { name }).click();

/** The board's chains, as its piece has them. */
const boardChains = (p) =>
  ev(p, async () => {
    const { state } = await window.sharedcopper.client.request("sharedcopper.collab.v1.StateOf", { kiid: "board-net-chains" });
    return state ? JSON.parse(atob(state)).chains : null;
  });
const lit = (p) => ev(p, () => ({ net: window.sharedcopper.collab.view.highlightedNet, chain: window.sharedcopper.collab.view.highlightedChain }));

try {
  await createDemo("pic_programmer");
  const alice = await openProject("Alice");
  const bob = await openProject("Bob");
  const all = await ev(alice, async () => (await window.sharedcopper.client.request("sharedcopper.schchains.v1.List", {})).potentials);
  // One whose nets have names, so that the board has them too
  const first = all.find((p) => p.nets.length >= 2 && p.from[0] !== p.to[0]);
  const part = (ref) => ev(alice, async (r) => (await window.sharedcopper.project.findSymbols([r]))[0], ref);
  /** The pin @a number of @a ref, by its UUID. */
  const pin = ([ref, number]) =>
    ev(alice, async ({ ref, number }) => {
      const { project } = window.sharedcopper;
      const [{ uuid }] = await project.findSymbols([ref]);
      const files = await project.save();
      const text = Object.values(files).join("\n");
      const at = text.indexOf(`(uuid "${uuid}")`);
      return new RegExp(`\\(pin "${number}"\\s*\\(uuid "([^"]+)"`).exec(text.slice(at))[1];
    }, { ref, number });

  if (runs("N1")) {
    const symbol = await part(first.from[0]);
    await menuAt(alice, [symbol.uuid]);
    const entries = await chainMenu(alice);
    await shot(alice, "n1-menu");
    await chooseChain(alice, "Create Net Chain…");
    await alice.page.locator(PANEL).waitFor({ timeout: 10000 });
    await until(async () => (await listed(alice)).potentials.length > 0);
    const l = await listed(alice);
    await shot(alice, "n1-panel");
    step("N1 a part's menu opens the panel with the net chains at that part", {
      offered: entries.join() === "Create Net Chain…",
      from: (await alice.page.locator(`${PANEL} input`).first().inputValue()) === first.from[0],
      found: l.potentials.some((p) => p.name === first.name),
      fewer: l.potentials.length < all.length || all.length === 1,
      none: l.chains.length === 0,
      fits: await alice.page.locator(PANEL).evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
    }, { entries, potentials: l.potentials.length, all: all.length });
  }

  if (runs("N2")) {
    await ev(alice, (from) => window.sharedcopper.project.netChains.show({ from }), first.from[0]);
    await until(async () => (await listed(alice)).potentials.length > 0);
    await ev(bob, () => window.sharedcopper.project.netChains.show());
    await alice.page.locator(`${PANEL} .netchain`, { hasText: `${first.from.join(".")} to ${first.to.join(".")}` }).first().click();
    const name = alice.page.locator(PANEL).getByLabel("Name");
    await name.waitFor({ timeout: 10000 });
    await until(async () => !!(await listed(alice)).lit);
    const picked = await listed(alice);
    const suggested = await name.inputValue();
    const focused = await name.evaluate((e) => e === document.activeElement && e.selectionStart === 0 && e.selectionEnd === e.value.length);
    await shot(alice, "n2-picked");
    const before = await seqOf(alice, "sch");
    await alice.page.keyboard.type(NAME);
    await alice.page.keyboard.press("Enter");
    const made = await until(async () => (await listed(alice)).chains.find((c) => c.name === NAME));
    const after = await seqOf(alice, "sch");
    const said = await statusOf(alice);
    const his = await until(async () => (await listed(bob)).chains.find((c) => c.name === NAME));
    await shot(alice, "n2-made");
    const l = await listed(alice);
    // The same name again
    const other = l.potentials[0];
    let refused = "";
    if (other) {
      await ev(alice, (n) => window.sharedcopper.project.netChains.choose(window.sharedcopper.project.netChains.potentials.find((p) => p.name === n)), other.name);
      await name.fill(NAME);
      await alice.page.getByRole("button", { name: "Create Net Chain", exact: true }).click();
      refused = await until(() => ev(alice, (q) => [...document.querySelectorAll(`${q} [role=status]`)].map((e) => e.textContent).find((t) => /already/.test(t)), PANEL));
    }
    step("N2 picked, named, and made; Bob has it; a taken name is refused", {
      lit: picked.lit?.name === "" && picked.lit.nets.length >= 2,
      suggested: suggested === first.name || suggested.length > 0,
      focused,
      made: !!made && made.nets >= 2,
      one: after === before + 1,
      said: said === `Created net chain ${NAME}`,
      litNow: l.lit?.name === NAME,
      gone: !l.potentials.some((p) => p.from.join() === first.from.join() && p.to.join() === first.to.join()),
      bob: !!his,
      refused: refused === `There is already a net chain named ${NAME}.`,
    }, { suggested, said, refused, before, after });
    await ev(alice, () => window.sharedcopper.project.netChains.hide());
    await ev(bob, () => window.sharedcopper.project.netChains.hide());
  } else await ev(alice, (n) => window.sharedcopper.project.createNetChain(n), NAME);

  const [chain] = await chainsOf(alice);
  const nets = await ev(alice, async (name) => {
    const { pane } = window.sharedcopper.project;
    // (with the sheet of its ends, whatever was shown last)
    await pane.highlightChain({ chain: name }, { go: true });
    const { nets } = pane.chain;
    await pane.highlightNet("");
    return nets;
  }, NAME);

  if (runs("N3")) {
    await ev(alice, (n) => window.sharedcopper.project.pane.highlightNet(n), nets[0]);
    const card = alice.page.locator("#sch-info");
    const net = await card.innerText();
    await card.getByRole("button", { name: "Highlight Net Chain" }).click();
    await until(async () => (await listed(alice)).lit?.name === NAME);
    await until(async () => (await lit(alice)).net > 0);
    const whole = await card.innerText(), board = await lit(alice);
    await shot(alice, "n3-lit");
    await alice.page.locator("#sch-canvas").click({ position: { x: 4, y: 4 }, button: "middle" });
    await alice.page.keyboard.press("Escape");
    const cleared = await until(async () => !(await listed(alice)).lit && (await lit(alice)).net === 0);
    step("N3 a net's card says its chain and lights all of it, on the board too", {
      net: net.includes(nets[0]) && net.includes(NAME),
      whole: whole.includes(NAME) && nets.every((n) => whole.includes(n)),
      // (Update PCB hasn't brought the chain to the board yet: its nets light all the same)
      board: board.net > 0 && board.chain === "",
      cleared,
    }, { net, whole, board, nets });
  }

  if (runs("N4")) {
    const kiid = await pin(chain.from);
    await menuAt(alice, [kiid]);
    const atEnd = await chainMenu(alice);
    await alice.page.keyboard.press("Escape");
    await alice.page.keyboard.press("Escape");
    // Any other pin on it
    const other = await ev(alice, async (name) => {
      const { project } = window.sharedcopper;
      const text = Object.values(await project.save()).join("\n");
      for (const m of text.matchAll(/\(pin "[^"]*"\s*\(uuid "([^"]+)"/g)) {
        await project.tools.select([m[1]]);
        const { netChain } = await window.sharedcopper.client.request("sharedcopper.schselect.v1.Actions", {});
        if (netChain?.chain === name && netChain.end) return m[1];
      }
      return null;
    }, NAME);
    await menuAt(alice, [other]);
    const atPin = await chainMenu(alice);
    await shot(alice, "n4-menu");
    await chooseChain(alice, "End at This Pin");
    const moved = await until(async () => (await chainsOf(alice)).find((c) => c.to.join() !== chain.to.join()));
    const bobs = moved && (await until(async () => (await chainsOf(bob))[0]?.to.join() === moved.to.join()));
    const back = (await undo(alice)) && (await until(async () => (await chainsOf(alice))[0].to.join() === chain.to.join()));
    await menuAt(alice, [kiid]);
    await chainMenu(alice);
    await chooseChain(alice, "Remove from Net Chain");
    const left = await until(async () => {
      const said = await statusOf(alice);
      return / net chain LINE_A/.test(said) && !said.startsWith("Net chain") && said;
    });
    const smaller = await ev(alice, async (name) => {
      const { ok, nets } = await window.sharedcopper.client.request("sharedcopper.sch.v1.HighlightChain", { chain: name });
      return ok ? nets.length : 0;
    }, NAME);
    const restored = (await undo(alice)) && (await until(async () => (await chainsOf(alice))[0]?.nets === chain.nets));
    step("N4 a pin's menu: another end, and its net taken out; an undo each", {
      atEnd: atEnd.includes(`Highlight “${NAME}”`) && !atEnd.includes("End at This Pin") && atEnd.includes("Remove from Net Chain"),
      atPin: atPin.includes("Start at This Pin") && atPin.includes("End at This Pin"),
      moved: !!moved,
      bob: !!bobs,
      back: !!back,
      left: nets.length > 2 ? left === `Removed from net chain ${NAME}` : left === `Deleted net chain ${NAME}: only one net was left in it`,
      smaller: smaller < nets.length,
      restored: !!restored,
    }, { atEnd, atPin, left, smaller });
  }

  if (runs("N5")) {
    await ev(alice, () => window.sharedcopper.project.netChains.show());
    const inputs = alice.page.locator(`${PANEL} .netchain-ends input`);
    const problem = () => alice.page.locator(`${PANEL} .netchain-ends ~ [role=status]`).textContent();
    const focused = await inputs.first().evaluate((e) => e === document.activeElement);
    await inputs.nth(0).fill("R999");
    await inputs.nth(1).fill(first.to[0]);
    const missing = await until(async () => /R999/.test(await problem()) && problem());
    await inputs.nth(0).fill(chain.from.join("."));
    await inputs.nth(1).fill(chain.to.join("."));
    const taken = await until(async () => /already/.test(await problem()) && problem());
    await shot(alice, "n5-taken");
    const rest = all.filter((p) => !p.nets.some((n) => nets.includes(n)) && p.nets.length);
    let hand = null;
    for (const a of rest.slice(0, 4)) {
      for (const b of rest.slice(0, 4)) {
        if (hand || a === b) continue;
        await inputs.nth(0).fill(a.from.join("."));
        await inputs.nth(1).fill(b.to.join("."));
        await alice.page.waitForTimeout(500);
        hand = (await listed(alice)).potentials.find((p) => p.manual) ?? null;
      }
    }
    await shot(alice, "n5-by-hand");
    const detail = await alice.page.locator(`${PANEL} .netchain-detail`).allTextContents();
    step("N5 between two parts or pins: what joins them, or why nothing does", {
      focused,
      missing: missing === "The schematic has no R999.",
      taken: !!taken && taken.includes(NAME),
      hand: !!hand && detail.some((d) => d.includes("By hand")),
    }, { missing, taken, hand, detail });
    await ev(alice, () => window.sharedcopper.project.netChains.hide());
  }

  if (runs("N6")) {
    await ev(alice, () => window.sharedcopper.project.netChains.show());
    await alice.page.locator(PANEL).getByRole("button", { name: "Edit Names and Classes…" }).click();
    const setup = alice.page.locator("#sch-setup");
    await setup.locator(`li[data-chain="${NAME}"]`).waitFor({ timeout: 20000 });
    await ev(alice, () => window.sharedcopper.project.netChains.hide());
    await setup.getByRole("button", { name: "Create Net Chain…" }).click();
    step("N6 Schematic Setup's page and the panel lead to each other", { shown: !!(await until(async () => (await listed(alice)).shown)) });
    await ev(alice, () => (window.sharedcopper.project.netChains.hide(), window.sharedcopper.project.setup.hide()));
  }

  if (runs("B1") || runs("B2")) {
    const none = await boardChains(alice);
    await ev(alice, () => window.sharedcopper.project.updatePcb.show());
    await until(() => ev(alice, () => !document.querySelector("#sch-update-pcb .dlg-actions .primary-btn").disabled));
    await alice.page.locator("#sch-update-pcb .dlg-actions .primary-btn").click();
    const mine = await until(async () => (await boardChains(alice))?.[NAME], 60000);
    const his = await until(async () => (await boardChains(bob))?.[NAME]);
    await ev(alice, () => window.sharedcopper.project.updatePcb.hide());
    step("B1 Update PCB brings the chains to the board, on Bob's too", {
      none: !!none && !Object.keys(none).length,
      mine: !!mine && mine.nets.length === nets.length && mine.pads?.length === 2,
      his: JSON.stringify(his) === JSON.stringify(mine),
    }, { mine, his });
  }

  if (runs("B2")) {
    const { pads } = (await boardChains(bob))[NAME];
    await ev(bob, () => window.sharedcopper.project.setMode("split"));
    const spot = (kiid, up = 0) =>
      ev(bob, async ({ k, up }) => {
        const { collab } = window.sharedcopper;
        const [x, y, w, h] = (await collab.info(k)).bbox;
        const r = collab.view.canvas.getBoundingClientRect(), c = collab.view.worldToCss(x + w / 2, y + h * (0.5 - up));
        return { x: r.left + c.x, y: r.top + c.y };
      }, { k: kiid, up });
    /** The board around a pad; where it is on the page, once the view has settled. */
    const show = async (kiid) => {
      await ev(bob, async (k) => {
        const { collab } = window.sharedcopper;
        const [x, y, w, h] = (await collab.info(k)).bbox;
        await collab.view.setViewport(x + w / 2 - 200 * 50000, y + h / 2 - 200 * 50000, 50000);
      }, kiid);
      let q = await spot(kiid);
      await until(async () => {
        const before = q;
        await bob.page.waitForTimeout(120);
        q = await spot(kiid);
        return Math.hypot(q.x - before.x, q.y - before.y) < 0.5;
      });
      return q;
    };
    const q = await show(pads[0]);
    await bob.page.mouse.move(q.x, q.y, { steps: 3 });
    // (Split's keys go to the canvas that was pressed last)
    await bob.page.mouse.click(q.x, q.y);
    await bob.page.keyboard.press("Escape");
    const press = async (ok) => {
      await bob.page.keyboard.press("Backquote");
      return until(async () => ok(await lit(bob)), 8000);
    };
    const net = await press((l) => l.net > 0 && !l.chain);
    const whole = await press((l) => l.net > 0 && l.chain === NAME);
    const follows = await until(async () => (await listed(bob)).lit?.name === NAME);
    await shot(bob, "b2-lit");
    const cleared = await press((l) => l.net === 0);
    // The menu, at an end, and at a pad that isn't one
    const menuOf = async (kiid) => {
      await bob.page.keyboard.press("Escape");
      await ev(bob, async (k) => {
        await window.sharedcopper.collab.select([k]);
        await window.sharedcopper.collab.tool.settledSelection();
      }, kiid);
      // (off its middle, where the tracks end)
      const c = await spot(kiid, 0.35);
      await bob.page.mouse.click(c.x, c.y, { button: "right" });
      return chainMenu(bob);
    };
    const atEnd = await menuOf(pads[0]);
    await shot(bob, "b2-menu");
    await chooseChain(bob, "Highlight Net Chain");
    const byMenu = await until(async () => (await lit(bob)).chain === NAME);
    const other = await ev(bob, async ({ nets, pads }) => {
      const { collab } = window.sharedcopper;
      for (const { kiid } of await collab.list("PAD")) if (!pads.includes(kiid) && nets.includes((await collab.info(kiid)).net)) return kiid;
      return null;
    }, { nets, pads });
    await show(other);
    const atPad = await menuOf(other);
    await chooseChain(bob, "Start at This Pad");
    const moved = await until(async () => (await boardChains(alice))[NAME].pads[0] === other);
    const back = (await undo(bob, "board")) && (await until(async () => (await boardChains(alice))[NAME].pads[0] === pads[0]));
    step("B2 the board's key and menu light the whole chain, and the schematic follows", {
      net: !!net,
      whole: !!whole,
      follows: !!follows,
      cleared: !!cleared,
      atEnd: atEnd.join() === "Highlight Net Chain",
      byMenu: !!byMenu,
      atPad: atPad.join() === "Highlight Net Chain,Start at This Pad,End at This Pad",
      moved: !!moved,
      back: !!back,
    }, { atEnd, atPad, lit: await lit(bob) });
  }

  if (runs("P1")) {
    const phone = await openProject("Pat", { ctx: await context("Pat", { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true }) });
    await ev(phone, () => (window.sharedcopper.project.setMode("sch"), window.sharedcopper.project.netChains.show()));
    await until(async () => (await listed(phone)).chains.length > 0);
    await phone.page.locator(`${PANEL} .netchain`).last().click();
    await phone.page.waitForTimeout(400);
    await shot(phone, "p1-phone");
    const f = await ev(phone, (q) => {
      const r = document.querySelector(q).getBoundingClientRect();
      return { left: r.left, right: r.right, page: document.documentElement.scrollWidth, wide: innerWidth };
    }, PANEL);
    step("P1 the panel fits a phone", { fits: f.left >= 0 && f.right <= f.wide + 1 && f.page <= f.wide }, f);
    await phone.page.context().close();
  }

  if (runs("V1")) {
    const vera = await openProject("Vera", { ctx: await viewer(testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" })) });
    await ev(vera, () => window.sharedcopper.project.netChains.show());
    const listedToo = await until(async () => (await listed(vera)).chains.some((c) => c.name === NAME));
    const [end] = (await chainsOf(vera)).map((c) => c.from);
    await menuAt(vera, [await pin(end)]);
    const entries = await chainMenu(vera);
    step("V1 whoever can only look has the chains, but nothing to make or change", {
      listed: !!listedToo,
      make: !(await vera.page.locator(PANEL).getByLabel("From").isVisible()),
      menu: entries.join() === `Highlight “${NAME}”`,
    }, { entries });
  }
  step("no page errors", { none: pageErrors.length === 0 }, { pageErrors: pageErrors.slice(0, 5) });
} catch (e) {
  await crashed(e);
}
await finish();
