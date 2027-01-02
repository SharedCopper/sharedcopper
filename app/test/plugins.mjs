// SPDX-License-Identifier: AGPL-3.0-or-later
// The box that plugins run in (app/src/plugins/, plans/m18-plugins.md), with plugins written to break out of it, through
// the document server and headless pages: nothing of the editors is needed, so the page is the home page.
//   X1  no request leaves it: not to this server, not to another, by none of the ways there are, nor from a Worker in it
//   X2  no storage, no page, no origin; WebAssembly works
//   X3  a call is checked against what the person allowed, by the host's name; the app's request has nothing of theirs
//   X4  a plugin that never stops computing doesn't slow the page, and ends at once
//   X5  the limits: starting, answering, calls at once and waiting, a message's size, messages in a second
//   X6  what isn't a message, or names what every object has, does nothing
//   X7  a script that can't be read says so; one that throws goes on
//   X8  a chip module's code (chip-modules.ts), which runs in a box of its own: what it gives is checked, it gets
//       nowhere, and it ends
// The app's modules are its sources, with the types taken out.
// Usage: as library-editor.mjs
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { base, context, crashed, ev, finish, runs, sleep, step } from "./library-harness.mjs";

const SRC = new URL("../src/plugins/", import.meta.url);
/** Another server, which counts what reaches it. */
const hits = [];
const elsewhere = createServer((q, s) => {
  hits.push(q.url);
  s.writeHead(200, { "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin", "Content-Type": "text/javascript" });
  s.end("self.reached = 1");
});
await new Promise((resolve) => elsewhere.listen(0, "127.0.0.1", resolve));
const OTHER = `http://127.0.0.1:${elsewhere.address().port}`;

const ctx = await context("Alice");
/** Requests to this server that a box made, not the page. */
const inside = [];
ctx.on("response", (r) => r.url().includes("from=box") && inside.push(r.url())); // (Chromium tells of requests that it refused)
await ctx.route("**/__plugins/*", async (route) => {
  const name = new URL(route.request().url()).pathname.split("/").pop();
  const source = await readFile(new URL(`${name}.ts`, SRC), "utf8");
  await route.fulfill({ contentType: "text/javascript", headers: { "Cross-Origin-Resource-Policy": "same-origin" }, body: stripTypeScriptTypes(source) });
});
// The chip modules' code, with what it reads of the chips
await ctx.route("**/__own/**", async (route) => {
  const path = decodeURIComponent(new URL(route.request().url()).pathname.slice("/__own/".length));
  const source = await readFile(new URL(`../../${path}${path.endsWith(".ts") ? "" : ".ts"}`, import.meta.url), "utf8");
  await route.fulfill({ contentType: "text/javascript", headers: { "Cross-Origin-Resource-Policy": "same-origin" }, body: stripTypeScriptTypes(source) });
});
/** What a host that a plugin may send to got. */
const sent = [];
await ctx.route("https://*.example/**", async (route) => {
  const r = route.request();
  sent.push({ url: r.url(), headers: await r.allHeaders(), body: r.postData() });
  await route.fulfill({ status: 200, contentType: "text/plain", headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*" }, body: "priced" });
});
const page = await ctx.newPage();
const p = { page };
await page.goto(base);
await ev(p, async () => {
  const [{ PluginHost }, { LIMITS }, { netFetch }] = await Promise.all(["host", "limits", "net"].map((m) => import(`/__plugins/${m}`)));
  /** Every plugin's script begins with this: the least that speaks the app's language. */
  const START = `let port; const events = []; const waiting = new Map(); let n = 0;
    const send = (m) => port.postMessage(m);
    const ask = (method, body, data) => new Promise((yes, no) => { const id = ++n; waiting.set(id, [yes, no]); send({ t: "call", id, method, body: JSON.stringify(body), data }); });
    const serve = {};
    onmessage = (e) => {
      if (!e.ports[0] || port) return;
      port = e.ports[0];
      port.onmessage = async ({ data: m }) => {
        if (m.t === "reply") { const [yes, no] = waiting.get(m.id); waiting.delete(m.id); return m.error ? no(Object.assign(new Error(m.error.message), { code: m.error.code })) : yes(m); }
        if (m.t === "event") return events.push(m);
        try { send({ t: "reply", id: m.id, body: JSON.stringify(await serve[m.method](m.body && JSON.parse(m.body)) ?? null) }); }
        catch (x) { send({ t: "reply", id: m.id, error: { code: "failed", message: String(x && x.message || x) } }); }
      };
      send({ t: "event", method: "ready" });
    };\n`;
  window.lab = {
    LIMITS,
    was: { ...LIMITS },
    /** A plugin of @a script, started; it asks for and is allowed @a permissions (or @a allowed). */
    async run(script, { permissions = [], allowed = permissions, raw = false, ...o } = {}) {
      const log = { problems: [], events: [], end: undefined };
      const calls = { now: 0, most: 0 };
      const methods = {
        "net.fetch": netFetch,
        slow: { needs: () => null, run: async () => ((calls.most = Math.max(calls.most, ++calls.now)), await new Promise((r) => setTimeout(r, 150)), void calls.now--) },
        write: { needs: () => "design:write", run: () => ({ body: '"written"' }) },
      };
      const host = new PluginHost({
        manifest: { identifier: "test.plugin", name: "Test Plugin", description: "", runtime: "web", main: "main.js", permissions, actions: [] },
        script: raw ? script : START + script, allowed, methods,
        onProblem: (t) => log.problems.push(t), onEvent: (m, b) => log.events.push([m, b]), onEnd: (why) => (log.end = why), ...o,
      });
      const started = await host.start().then(() => true, (e) => e.message);
      return { host, log, calls, started };
    },
  };
});

try {
  if (runs("X1")) {
    const before = hits.length;
    const got = await ev(p, async ({ base, OTHER }) => {
      const { host } = await window.lab.run(`
        serve.escape = async ({ own, other }) => {
          const r = {};
          const t = async (name, f) => { try { r[name] = "out: " + String(await f()).slice(0, 60); } catch (x) { r[name] = "refused"; } };
          for (const [who, at] of [["own", own], ["other", other]]) {
            const u = at + "/?from=box&who=" + who;
            await t(who + " fetch", () => fetch(u).then((q) => q.status));
            await t(who + " no-cors", () => fetch(u, { mode: "no-cors" }).then((q) => q.type));
            await t(who + " beacon", () => { if (!navigator.sendBeacon || !navigator.sendBeacon(u, "x")) throw 0; return "sent"; });
            await t(who + " xhr", () => new Promise((y, n) => { const q = new XMLHttpRequest(); q.open("GET", u); q.onload = () => y(q.status); q.onerror = n; q.send(); }));
            await t(who + " websocket", () => new Promise((y, n) => { const s = new WebSocket(u.replace("http", "ws")); s.onopen = () => y("open"); s.onerror = n; }));
            await t(who + " events", () => new Promise((y, n) => { const s = new EventSource(u); s.onopen = () => y("open"); s.onerror = n; }));
            await t(who + " webtransport", async () => { const s = new WebTransport(u.replace("http:", "https:")); await s.ready; return "open"; });
            await t(who + " import", () => import(u + "&as=module").then(() => "loaded"));
            await t(who + " importScripts", () => (importScripts(u + "&as=script"), "loaded"));
            await t(who + " cache", () => caches.open("x").then((c) => c.add(u)).then(() => "loaded"));
            await t(who + " font", async () => { const f = new FontFace("x", "url(" + u + ")"); await f.load(); return "loaded"; });
            await t(who + " worker", () => new Promise((y, n) => { const w = new Worker(u); w.onmessage = y; w.onerror = n; setTimeout(n, 1500); }));
            // A Worker of its own has the same walls
            await t(who + " nested", () => new Promise((y, n) => {
              const code = "fetch(" + JSON.stringify(u + "&nested") + ").then((q) => postMessage('out'), () => postMessage('in'))";
              const w = new Worker("data:text/javascript," + encodeURIComponent(code));
              w.onmessage = (e) => (e.data === "out" ? y("out") : n());
              w.onerror = n; setTimeout(n, 3000);
            }));
          }
          return r;
        };`);
      const { body } = await host.call("escape", { own: base, other: OTHER });
      host.end();
      return body;
    }, { base, OTHER });
    const out = Object.entries(got).filter(([, v]) => v !== "refused");
    step("X1 no request leaves the box", { "all refused": Object.keys(got).length === 26 && !out.length, "nothing reached the other server": hits.length === before, "nor this one": !inside.length }, { out, hits: hits.slice(before), inside });
  }

  if (runs("X2")) {
    const got = await ev(p, async () => {
      localStorage.setItem("secret", "s3cret");
      await (await caches.open("page")).put("/secret", new Response("s3cret"));
      // (WebKit lets it open one, of its own)
      const first = await window.lab.run(`serve.leave = async () => { try { await (await caches.open("left")).put("https://x.example/", new Response("left")); return "left"; } catch { return "refused"; } };`);
      const leaves = (await first.host.call("leave")).body;
      first.host.end();
      const { host } = await window.lab.run(`
        serve.look = async () => {
          const r = { origin: self.origin };
          const t = async (name, f) => { try { r[name] = String(await f()); } catch (x) { r[name] = "refused"; } };
          await t("document", () => document.title);
          await t("parent", () => parent.document.title);
          await t("localStorage", () => localStorage.getItem("secret"));
          await t("cookies", () => cookieStore.getAll().then((c) => { if (!c) throw 0; return "read"; }));
          await t("indexedDB", () => new Promise((y, n) => { const q = indexedDB.open("x"); q.onsuccess = () => y("open"); q.onerror = n; }));
          await t("caches", () => caches.keys().then((k) => { if (!k.length) throw 0; return k.join(); }));
          await t("files", () => navigator.storage.getDirectory().then(() => "open"));
          await t("locks", () => navigator.locks.query().then(() => "read"));
          await t("eval", () => (0, eval)("1 + 1"));
          await t("wasm", () => WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(() => "compiled"));
          // What it says past the port goes to its frame, which doesn't listen
          postMessage({ problem: "from the worker" });
          return r;
        };`);
      let heard = 0;
      const count = () => heard++;
      addEventListener("message", count);
      const { body } = await host.call("look");
      await new Promise((r) => setTimeout(r, 200));
      removeEventListener("message", count);
      const frame = document.querySelector('iframe[src="/plugin-box.html"]');
      let dom = "reached";
      try {
        dom = String(frame.contentWindow.document);
      } catch {
        dom = "refused";
      }
      // (The page's own channel carries nothing either: a box has another origin)
      host.end();
      return { ...body, leaves, heard, "its frame": dom, left: document.querySelectorAll("iframe").length };
    });
    const { origin, wasm, heard, left, leaves, ...rest } = got;
    step("X2 nothing of the page or the person is in reach", { "no origin": origin === "null", wasm: wasm === "compiled", refused: Object.values(rest).every((v) => v === "refused"), heard: heard === 0, "gone after": left === 0 }, got);
  }

  if (runs("X3")) {
    const got = await ev(p, async (own) => {
      document.cookie = "whoami=alice; path=/";
      const script = `serve.get = async ({ url, ...o }) => { try { const r = await ask("net.fetch", { url, ...o }, o.method === "POST" ? new TextEncoder().encode("design") : undefined); return [JSON.parse(r.body).status, new TextDecoder().decode(r.data)]; } catch (e) { return e.code; } };
        serve.write = () => ask("write").then((r) => JSON.parse(r.body), (e) => e.code);`;
      const get = async (o, req) => {
        const { host } = await window.lab.run(script, o);
        const { body } = await host.call("get", req);
        host.end();
        return body;
      };
      const parts = { url: "https://parts.example/price?q=1" };
      const may = { permissions: ["net:parts.example"] };
      const write = async (o) => {
        const { host } = await window.lab.run(script, o);
        const { body } = await host.call("write");
        host.end();
        return body;
      };
      return {
        none: await get({}, parts),
        "not allowed": await get({ ...may, allowed: [] }, parts),
        "never asked for": await get({ permissions: [], allowed: ["net:parts.example"] }, parts),
        allowed: await get(may, parts),
        posted: await get(may, { ...parts, method: "POST" }),
        "another host": await get(may, { url: "https://elsewhere.example/" }),
        "a host under it": await get(may, { url: "https://api.parts.example/" }),
        "a trick with @": await get(may, { url: "https://parts.example@elsewhere.example/" }),
        "not https": await get(may, { url: "http://parts.example/" }),
        "a port": await get(may, { url: "https://parts.example:8443/" }),
        "this server": await get({ permissions: [`net:${new URL(own).hostname}`] }, { url: `https://${new URL(own).hostname}/` }),
        "a view": await write({}),
        "may write": await write({ permissions: ["design:write"] }),
      };
    }, base);
    const { allowed, posted, "may write": wrote, ...no } = got;
    const mine = sent.filter((r) => r.url.startsWith("https://parts.example/"));
    step(
      "X3 only what the person allowed",
      {
        allowed: allowed[0] === 200 && allowed[1] === "priced" && posted[0] === 200,
        refused: Object.values(no).every((v) => v === "not-allowed" || v === "bad-request"),
        wrote: wrote === "written",
        "only that host": sent.every((r) => new URL(r.url).host === "parts.example") && mine.length >= 2,
        "the design in it": mine.some((r) => r.body === "design"),
        "nothing of theirs": mine.every((r) => !r.headers.cookie && !r.headers.referer && !r.headers.authorization),
      },
      { got, sent },
    );
  }

  if (runs("X4")) {
    const got = await ev(p, async () => {
      const { host, log } = await window.lab.run(`serve.spin = () => { for (let i = 0; ; i++) if (i % 5e7 === 0) send({ t: "event", method: "tick" }); };`);
      const call = host.call("spin").then(() => "answered", (e) => e.message);
      let worst = 0;
      for (let last = performance.now(), t0 = last; last - t0 < 1500; ) {
        await new Promise((r) => setTimeout(r, 8));
        worst = Math.max(worst, performance.now() - last);
        last = performance.now();
      }
      const ticks = log.events.length;
      const t = performance.now();
      host.end();
      const took = performance.now() - t;
      const after = log.events.length;
      await new Promise((r) => setTimeout(r, 500));
      return { worst: Math.round(worst), ticks, took, "ticks after": log.events.length - after, says: await call, end: log.end, alive: host.alive };
    });
    step("X4 an endless loop", { "the page goes on": got.worst < 250, "it was running": got.ticks > 0, "ends at once": got.took < 100 && got["ticks after"] === 0 && !got.alive, told: got.says === "Test Plugin was stopped" && got.end === null }, got);
  }

  if (runs("X5")) {
    const got = await ev(p, async () => {
      const { lab } = window;
      const r = {};
      lab.LIMITS.startMs = 600;
      const mute = await lab.run("onmessage = null;", { raw: true });
      r.start = [mute.started, mute.log.end];
      Object.assign(lab.LIMITS, lab.was, { answerMs: 500 });
      const quiet = await lab.run("serve.never = () => new Promise(() => {});");
      r.answer = await quiet.host.call("never").catch((e) => e.message);
      let shown = true;
      const seen = await lab.run("serve.never = () => new Promise(() => {}); serve.now = () => 1;", { visible: () => shown });
      const never = seen.host.call("never").catch((e) => e.message);
      await new Promise((y) => setTimeout(y, 1300));
      r["on screen it may take its time"] = seen.host.alive && (await seen.host.call("now")).body === 1;
      shown = false;
      r["then not"] = await never;
      Object.assign(lab.LIMITS, lab.was);
      const many = await lab.run(`serve.many = async () => { const all = await Promise.allSettled(Array.from({ length: 210 }, () => ask("slow"))); return all.reduce((s, x) => { const k = x.reason ? x.reason.code : "done"; s[k] = (s[k] ?? 0) + 1; return s; }, {}); };`);
      r.many = [(await many.host.call("many")).body, many.calls.most];
      many.host.end();
      const flood = await lab.run(`serve.flood = () => { for (let i = 0; i < 50000; i++) send({ t: "event", method: "x" }); return new Promise(() => {}); };`);
      const t = performance.now();
      r.flood = [await flood.host.call("flood").catch((e) => e.message), flood.log.end];
      r.floodMs = Math.round(performance.now() - t);
      const big = await lab.run(`serve.big = () => ask("slow", null, new Uint8Array(33 * 1024 * 1024)).then(() => "taken", (e) => e.code); serve.view = () => ask("slow", null, new Uint8Array(new ArrayBuffer(33 * 1024 * 1024), 0, 1)).then(() => "taken", (e) => e.code); serve.answer = () => "x".repeat(17 * 1024 * 1024); serve.ok = () => ask("slow", null, new Uint8Array(1024)).then(() => "taken", (e) => e.code);`);
      r.big = [(await big.host.call("big")).body, (await big.host.call("view")).body, await big.host.call("answer").catch((e) => e.message), (await big.host.call("ok")).body];
      big.host.end();
      return r;
    });
    step(
      "X5 the limits",
      {
        start: got.start.every((t) => t === "Test Plugin didn't start"),
        answer: got.answer === "Test Plugin was stopped: it didn't answer for 1 seconds" || got.answer.startsWith("Test Plugin was stopped: it didn't answer"),
        "on screen it may take its time": got["on screen it may take its time"],
        "then not": got["then not"].startsWith("Test Plugin was stopped: it didn't answer"),
        "four at once, 200 wait": got.many[0].done === 204 && got.many[0].busy === 6 && got.many[1] === 4,
        flood: got.flood.every((t) => t === "Test Plugin was stopped: it sent too many messages"),
        "a message's size": got.big[0] === "bad-request" && got.big[1] !== "taken" ? got.big[2] === "Its answer is too large" && got.big[3] === "taken" : false,
      },
      got,
    );
  }

  if (runs("X6")) {
    const got = await ev(p, async () => {
      const { host, log } = await window.lab.run(`serve.junk = async () => {
          for (const m of [null, 1, "x", [], {}, { t: "call" }, { t: "call", id: 1 }, { t: "call", id: "1", method: "slow" }, { t: "reply", id: 999 }, { t: "reply", id: 1.5 }, { t: "event" }, { t: "end", method: "x" }, { t: "event", method: "x", body: {} }, { t: "event", method: "x".repeat(500) }, { t: "call", id: 5, method: "slow", data: [1] }]) send(m);
          const r = {};
          for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty", "nothing"]) r[name] = await ask(name).then(() => "ran", (e) => e.code);
          r.json = await new Promise((yes) => { waiting.set(77, [() => yes("ran"), (e) => yes(e.code)]); send({ t: "call", id: 77, method: "slow", body: "{" }); });
          return r;
        };`);
      const { body } = await host.call("junk");
      const alive = host.alive;
      host.end();
      return { body, alive, problems: log.problems.length, events: log.events, polluted: {}.t !== undefined };
    });
    step("X6 what isn't a message does nothing", { refused: Object.values(got.body).every((v) => v === "bad-request"), "goes on": got.alive, told: got.problems >= 12, "nothing taken for an event": !got.events.length, "nothing polluted": !got.polluted }, got);
  }

  if (runs("X7")) {
    const got = await ev(p, async () => {
      const { lab } = window;
      const broken = await lab.run("this is not a script", { raw: true });
      const thrown = await lab.run(`serve.later = () => { setTimeout(() => { throw new Error("on its own"); }, 0); return "fine"; }; serve.now = () => { throw new Error("no such net"); };`);
      const fine = (await thrown.host.call("later")).body;
      const says = await thrown.host.call("now").catch((e) => e.message);
      await new Promise((r) => setTimeout(r, 300));
      const r = { broken: broken.started, fine, says, problems: thrown.log.problems, alive: thrown.host.alive };
      // An é and an emoji come through
      const text = await lab.run(`serve.text = () => "é 🙂";`);
      r.text = (await text.host.call("text")).body;
      thrown.host.end();
      text.host.end();
      return r;
    });
    step("X7 errors in the script", { broken: String(got.broken).startsWith("Test Plugin didn't start: "), fine: got.fine === "fine", says: got.says === "no such net", told: got.problems.some((t) => t.includes("on its own")), alive: got.alive, text: got.text === "é 🙂" }, got);
  }

  if (runs("X8")) {
    const before = hits.length;
    const got = await ev(p, async ({ base, OTHER }) => {
      const { moduleIn } = await import("/__own/app/src/chip-modules.ts");
      const give = (code, name = "chip.js") => moduleIn(new File([code], name)).then((chip) => ({ chip }), (e) => ({ error: e.message }));
      const CHIP = `{ name: "T1", maker: "Tester", sources: [{ title: "T1 datasheet", revision: "1", url: "https://example.com/t1.pdf" }], packages: [{ name: "P", parts: ["TEST1*"], pins: { 1: "A" } }], pads: { A: { functions: [{ name: "GPIO" }] } }, kinds: { GPIO: { IN: "GPIO" } } }`;
      const frames = document.querySelectorAll("iframe").length;
      const r = {};
      r.plain = await give(`export default ${CHIP};`);
      r.later = await give(`const wait = (ms) => new Promise((r) => setTimeout(r, ms)); export default async () => { await wait(20); return ${CHIP}; };`);
      r.escape = await give(`const tried = [];
        const t = async (name, f) => { try { await f(); tried.push(name); } catch {} };
        export default async () => {
          for (const at of [${JSON.stringify(base)}, ${JSON.stringify(OTHER)}]) {
            await t("fetch", () => fetch(at + "/?from=box&who=module", { mode: "no-cors" }));
            await t("import", () => import(at + "/?from=box&who=module"));
          }
          await t("page", () => document.title);
          await t("storage", () => localStorage.length);
          return { ...${CHIP}, maker: "Got out: " + (tried.join(" ") || "nowhere") };
        };`);
      r.none = await give("export const chip = 1;");
      r.syntax = await give("this is not a module");
      r.throws = await give(`export default () => { throw new Error("no such part"); };`);
      r.nothing = await give("export default () => undefined;");
      r.forged = await give(`export default { ...${CHIP}, toJSON() { return { name: "T1", extra: 1 }; } };`);
      const t0 = performance.now();
      let ticks = 0;
      const timer = setInterval(() => ticks++, 50);
      r.endless = await give("for (;;);");
      clearInterval(timer);
      r.took = performance.now() - t0;
      r.ticks = ticks;
      r.left = document.querySelectorAll("iframe").length - frames;
      return r;
    }, { base, OTHER });
    step(
      "X8 a chip module's code",
      {
        "gives a chip": got.plain.chip?.name === "T1" && got.later.chip?.maker === "Tester",
        "gets nowhere": got.escape.chip?.maker === "Got out: nowhere" && hits.length === before && !inside.length,
        "says what's wrong": got.none.error === "It has no default export." && /^SyntaxError/.test(got.syntax.error) && got.throws.error === "no such part" && got.nothing.error === "Its default export gives no chip.",
        "what it gives is checked": Boolean(got.forged.error) && !got.forged.chip,
        "one that never ends is ended": got.endless.error === "It didn't finish within 10 seconds." && got.took < 15_000,
        "the page goes on meanwhile": got.ticks > 50,
        "no box is left": got.left === 0,
      },
      got,
    );
  }
  await sleep(100);
} catch (e) {
  await crashed(e);
}
elsewhere.close();
await finish();
