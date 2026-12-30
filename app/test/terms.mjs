// SPDX-License-Identifier: AGPL-3.0-or-later
// The accept page (plans/terms-of-service.md; app/src/pages/legal.ts, server/src/terms.ts): the server with
// TERMS_DIR=docs/legal and a data dir, headless Chromium, a passkey on CDP's virtual authenticator:
//   T1  a signed-in user who hasn't accepted is sent from /settings to /terms?next=/settings; Accept stays off until
//       they agree; "Accept and continue" saves (POST /api/legal/accept answers 204) and goes back to /settings
//   T2  another user adds a passkey on the page, then "Sign with your passkey and accept": signed, and back to next
//
//   node terms.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --legal <docs/legal> --out <dir>
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { testSession, withTestAccount } from "../../server/test/test-org.ts";
import { passed } from "./step-passed.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const port = Number(opt("port", "8783"));
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");
await mkdir(dataDir, { recursive: true });

// (localhost, not 127.0.0.1: a WebAuthn relying party is a domain)
const base = `http://localhost:${port}`;
const server = spawn(
  process.execPath,
  withTestAccount([opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", dataDir]),
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PUBLIC_URL: base, CACHE_PURGE: "none", TERMS_DIR: opt("legal") } },
);
const serverLog = [];
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));
await new Promise((resolve, reject) => {
  const t = setInterval(() => {
    if (serverLog.join("").includes("listening on")) {
      clearInterval(t);
      resolve();
    }
  }, 50);
  server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
});

const result = { steps: [], screenshots: [] };
const browser = await chromium.launch({ headless: true });
result.browser = `chromium ${browser.version()}`;
let failed = 0;
const step = (s) => {
  const ok = passed(s);
  if (!ok) failed++;
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 1500)}`);
};
const logs = [];
const shot = async (page, name) => {
  const file = join(out, `${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  result.screenshots.push(file);
};

/** A context signed in with @a cookie (a Cookie header), its page, and a virtual authenticator on it. */
async function open(cookie) {
  const ctx = await browser.newContext({
    viewport: { width: 1200, height: 900 },
    deviceScaleFactor: 1,
    storageState: {
      cookies: cookie.split(/;\s*/).map((c) => {
        const eq = c.indexOf("=");
        return { name: c.slice(0, eq), value: c.slice(eq + 1), domain: "localhost", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" };
      }),
      origins: [],
    },
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && logs.push(`console: ${m.text()}`));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  return { ctx, page };
}

/** The accept POSTs' statuses on @a page, as they answer. */
const acceptAnswers = (page) => {
  const seen = [];
  page.on("response", (r) => r.url().endsWith("/api/legal/accept") && seen.push(r.status()));
  return seen;
};
const legalOf = (page) => page.evaluate(async () => (await fetch("/api/legal")).json());
const statusText = (page) => page.locator("#accept .form-status").textContent();

try {
  // ---- T1 sent to /terms, agree, Accept and continue, back where they were going
  {
    const { ctx, page } = await open(testSession().cookie);
    const answers = acceptAnswers(page);
    await page.goto(`${base}/settings`);
    await page.locator("#accept").waitFor();
    const sentTo = new URL(page.url());
    const offBefore = await page.locator("#accept-terms").isDisabled();
    const label = await page.locator("#accept-terms").textContent();
    await shot(page, "accept-panel");
    await page.locator("#accept [role=switch]").click();
    const onAfter = await page.locator("#accept-terms").isEnabled();
    await page.locator("#accept-terms").click();
    const back = await page
      .waitForURL(`${base}/settings`, { timeout: 15000 })
      .then(() => true)
      .catch(() => false);
    const status = back ? null : await statusText(page);
    const legal = await legalOf(page);
    step({
      name: "T1 sent to /terms?next=/settings; Accept off until agreed; Accept and continue saves (204) and goes back",
      ok:
        sentTo.pathname === "/terms" &&
        sentTo.searchParams.get("next") === "/settings" &&
        offBefore &&
        onAfter &&
        label === "Accept and continue" &&
        back &&
        answers.join() === "204" &&
        legal.accepted === true,
      sentTo: sentTo.pathname + sentTo.search,
      label,
      answers,
      status,
      accepted: legal.accepted,
    });
    await ctx.close();
  }

  // ---- T2 add a passkey on the page, then sign with it and accept
  {
    const { ctx, page } = await open(testSession("Ada").cookie);
    const answers = acceptAnswers(page);
    await page.goto(`${base}/`);
    await page.locator("#accept").waitFor();
    await page.locator("#add-passkey").click();
    await page.locator("#accept-terms", { hasText: "Sign with your passkey and accept" }).waitFor();
    const added = await statusText(page);
    await page.locator("#accept [role=switch]").click();
    await page.locator("#accept-terms").click();
    const back = await page
      .waitForURL(`${base}/`, { timeout: 15000 })
      .then(() => true)
      .catch(() => false);
    const status = back ? null : await statusText(page);
    const legal = await legalOf(page);
    step({
      name: "T2 a passkey added on the page; Sign with your passkey and accept saves (204) and goes back",
      ok: added === "Passkey added. Your acceptance will be signed with it." && back && answers.join() === "204" && legal.accepted === true,
      added,
      answers,
      status,
      accepted: legal.accepted,
    });
    await ctx.close();
  }
  if (logs.some((l) => l.startsWith("pageerror"))) step({ name: "no page errors", ok: false, logs });
} catch (e) {
  step({ name: "test run", ok: false, error: String(e?.stack ?? e) });
} finally {
  result.logs = logs;
  result.server = serverLog.join("").split("\n").filter((l) => /error|warn/i.test(l)).slice(-40);
  await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2));
  await browser.close();
  server.kill();
}
const count = result.steps.filter((s) => s.ok).length;
console.error(`${count}/${result.steps.length} passed`);
process.exit(failed ? 1 : 0);
