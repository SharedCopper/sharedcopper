// SPDX-License-Identifier: AGPL-3.0-or-later
// The account pages (plans/accounts-phase2.md step 6; app/src/pages/, app/src/boards.ts): the server with a data
// dir, PUBLIC_URL (passkeys need it), public repos allowed; headless Chromium contexts, a passkey on CDP's virtual
// authenticator (WebAuthn.addVirtualAuthenticator: ctap2, resident keys, user verification):
//   A1  signed out: the home page lists public repos, says Sign in, has no upload
//   A2  /login: a passkey and no other providers (none configured); invite-only without an invite; no password
//       fields; ?error=invite_required and a dead /join link explain themselves
//   A3  a server admin makes an invite link in Settings (shown once); changes its expiry on the calendar (keyboard);
//       Delete all… deletes the used-up and expired ones, confirmed inline, and leaves the open one
//   A4  passkey sign-up from that link (/join → /login → "Create account with a passkey"): signed in, a handle
//   A5  sign out from the account menu (keyboard), passkey sign-in again
//   A6  Settings: the last passkey can't be removed; add one, remove one (confirmed inline); an API token made
//       (shown once, works as Bearer), revoked (confirmed inline; then refused)
//   A7  an org page: its owner invites the new user by handle as viewer; they accept on their home page; the owner
//       makes them an editor (chips); the org's settings
//   A8  /new?org=test: the upload alone, into the chosen org (chips), lands on the new repo's page
//   A9  repo settings: public (then listed signed out), renamed (the old URL redirects), deleted (confirmed inline)
//   A10 times: local, a tap shows UTC; the pages have no title= tooltips, native selects, radios, checkboxes or
//       password fields
//   A11 folders: one made on the org's page; /new?org=&folder= uploads into it; moved out in repo settings (redirects)
//   A12 agent review: the switch on an org, a folder, a repo and an API token saves
//   A13 an agent's app over OAuth (plans/mcp-agents.md step 8), as Claude Code (its real Client ID Metadata
//       Document, fetched by the server): signed in, authorize shows the consent page; Allow sends a code back to
//       the app, traded with PKCE for a token /api/mcp takes; Settings lists it under Connected apps (review switch,
//       Disconnect confirmed inline; the token refused after). Signed out, authorize goes to /login, a passkey
//       sign-in resumes on the consent page, and Deny tells the app access_denied
//   A14 usage quotas: an admin's limits for the org (PUT /api/orgs/<org>/quota); its Usage card on Settings and on the
//       org's page (a meter per limit, "no limit" without); making a repo private past the limit refused, naming it;
//       the admin's form in the card changes the org's limits (an editor sees no form, nor the server's limits)
//   B1–B12 access that changes while a document is open (access-changes.mjs)
//
//   node accounts.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --board <pcb> --out <dir>
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { TEST_ORG, signedIn, testAccount, withTestAccount } from "../../server/test/test-org.ts";
import { accessChanges } from "./access-changes.mjs";
import { passed } from "./step-passed.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const board = opt("board");
const port = Number(opt("port", "8781"));
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");
await mkdir(dataDir, { recursive: true });

// (localhost, not 127.0.0.1: a WebAuthn relying party is a domain)
const base = `http://localhost:${port}`;
const server = spawn(
  process.execPath,
  withTestAccount([opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", dataDir, "--public-repos", "allow"]),
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PUBLIC_URL: base, CACHE_PURGE: "none" } },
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

/** A browser context (@a cookie: signed in with that Cookie header) and a page, with a virtual authenticator. */
async function open(cookie = null, authenticator = false) {
  const options = { viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 };
  const ctx = await browser.newContext(
    cookie
      ? {
          ...options,
          storageState: {
            cookies: cookie.split(/;\s*/).map((c) => {
              const eq = c.indexOf("=");
              return { name: c.slice(0, eq), value: c.slice(eq + 1), domain: "localhost", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" };
            }),
            origins: [],
          },
        }
      : options,
  );
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && logs.push(`console: ${m.text()}`));
  if (authenticator) {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    });
    return { ctx, page, cdp, authenticatorId };
  }
  return { ctx, page };
}

/** The page's controls that the UI rules exclude: title= tooltips, native selects, radios, checkboxes, passwords. */
const forbidden = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("[title], select, input[type=radio], input[type=checkbox], input[type=password]")].map((e) => e.outerHTML.slice(0, 120)),
  );
const meOf = (page) => page.evaluate(async () => (await fetch("/api/me")).json());
const apiAs = (cookie, path, init = {}) => fetch(`${base}${path}`, { ...init, headers: { cookie, ...(init.headers ?? {}) } });
const testCookie = signedIn({}).storageState.cookies.filter((c) => c.domain === "localhost").map((c) => `${c.name}=${c.value}`).join("; ");

try {
  // A public repo of Test's, so the signed-out pages have something to list
  {
    const form = new FormData();
    const { readFile } = await import("node:fs/promises");
    form.set("pcb", new Blob([await readFile(board)]), "public-demo.kicad_pcb");
    form.set("org", TEST_ORG);
    form.set("title", "Public demo");
    const up = await fetch(`${base}/api/boards`, { method: "POST", body: form });
    const { url } = await up.json();
    const r = await fetch(`${base}/api/repos${url}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ visibility: "public" }) });
    step({ name: "setup: a public repo", ok: up.status === 201 && r.status === 200, upload: up.status, patch: r.status, url });
  }

  // ---- A1 signed out: the home page
  {
    const { ctx, page } = await open();
    await page.goto(`${base}/`);
    await page.waitForSelector(".repo-list");
    const s = await page.evaluate(() => ({
      title: document.getElementById("repos-title").textContent,
      repos: [...document.querySelectorAll(".repo-name")].map((a) => a.textContent),
      signIn: document.querySelector(".sign-in-link")?.textContent ?? null,
      upload: !document.getElementById("upload-card").hidden,
      signInCard: !document.getElementById("sign-in-card").hidden,
    }));
    step({ name: "A1 signed out home: public repos, Sign in, no upload", ok: s.title === "Public repositories" && s.repos.length === 1 && s.signIn === "Sign in" && !s.upload && s.signInCard, ...s });
    await shot(page, "home-signed-out");
    await ctx.close();
  }

  // ---- A2 the sign-in page
  {
    const { ctx, page } = await open();
    await page.goto(`${base}/login`);
    await page.waitForSelector("#passkey-sign-in");
    const s = await page.evaluate(() => ({
      providers: [...document.querySelectorAll(".provider")].map((b) => b.textContent),
      newHere: [...document.querySelectorAll(".card h2")].map((h) => h.textContent),
      text: document.querySelector("main").innerText,
    }));
    const bad = await forbidden(page);
    step({
      name: "A2 /login: passkey only, invite-only, no password fields",
      ok: s.providers.join("|") === "Sign in with a passkey" && s.newHere.includes("New here?") && /invite-only/.test(s.text) && !bad.length,
      ...s,
      bad,
    });
    await shot(page, "login");
    await page.goto(`${base}/login?error=invite_required`);
    const notice = await page.textContent(".notice.error");
    await page.goto(`${base}/join/not-a-real-code`);
    await page.waitForSelector(".notice.error");
    const dead = { url: new URL(page.url()).pathname + new URL(page.url()).search, notice: await page.textContent(".notice.error") };
    step({ name: "A2 ?error=invite_required and a dead /join link explain themselves", ok: /need a sign-up invite/.test(notice) && dead.url === "/login?error=invite_invalid" && /doesn't work anymore/.test(dead.notice), notice, dead });
    await shot(page, "login-invite-invalid");
    await ctx.close();
  }

  // ---- A3 a server admin makes an invite link
  const root = testAccount(dataDir, { login: "root", name: "Root Admin", admin: true });
  let inviteUrl = "";
  {
    const { ctx, page } = await open(root.cookie);
    await page.goto(`${base}/settings`);
    await page.fill("#invite-note", "Pat");
    await page.click("#make-invite");
    await page.waitForSelector("#new-invite input.secret");
    inviteUrl = await page.inputValue("#new-invite input.secret");
    const rows = await page.locator("#invites .row").count();
    step({ name: "A3 an admin's invite link, shown once", ok: inviteUrl.startsWith(`${base}/join/`) && rows === 1, inviteUrl: inviteUrl.replace(/\/join\/.*/, "/join/…"), rows });
    await shot(page, "settings-admin-invite");

    // Its expiry: three weeks after the day it has, by keyboard
    const invites = () => page.evaluate(async () => (await fetch("/api/invites")).json());
    const [before] = await invites();
    await page.click("#invites [data-expiry]");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await shot(page, "settings-invite-expiry");
    await page.click(".expiry-editor button.primary");
    await page.waitForSelector(".expiry-editor", { state: "detached" });
    const [after] = await invites();
    const want = await page.evaluate((ms) => {
      const d = new Date(ms);
      return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 22).getTime() - 1;
    }, before.expiresAt);
    step({ name: "A3 the invite's expiry changed on the calendar", ok: after.id === before.id && after.expiresAt === want, before: before.expiresAt, after: after.expiresAt, want });

    // Delete all…: one used up, one expired (no page can make these: straight in the database), one open
    const { DatabaseSync } = await import("node:sqlite");
    const { readdir } = await import("node:fs/promises");
    for (const note of ["Used", "Late"]) await page.evaluate((note) => fetch("/api/invites", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ note }) }), note);
    const file = (await readdir(dataDir)).find((f) => /\.(db|sqlite)$/.test(f));
    const db = new DatabaseSync(join(dataDir, file));
    db.exec("PRAGMA busy_timeout = 5000");
    db.prepare("UPDATE signup_invites SET uses_left = 0 WHERE note = 'Used'").run();
    db.prepare("UPDATE signup_invites SET expires_at = ? WHERE note = 'Late'").run(Date.now() - 1000);
    db.close();
    await page.reload();
    await page.click("#delete-invites");
    const items = await page.locator(".list-foot [role=menuitem]").allTextContents();
    const pills = await page.locator("#invites .status-pill").allTextContents();
    await shot(page, "settings-invites-delete-menu");
    await page.click('.list-foot [data-group="inactive"]');
    const prompt = await page.textContent(".list-foot .confirm-text");
    await shot(page, "settings-invites-delete-confirm");
    await page.click(".list-foot .danger-btn");
    await page.waitForSelector("#invites .row >> nth=1", { state: "detached" });
    const left = await invites();
    step({
      name: "A3 Delete all…: used up or expired, the open one left",
      ok:
        items.join("|") === "Used up (1)|Expired (1)|Used up or expired (2)|Every invite (3)" &&
        [...pills].sort().join("|") === "1 left|Expired|Used up" &&
        prompt === "Delete 2 used-up or expired invites?" &&
        left.length === 1 &&
        left[0].id === before.id,
      items,
      pills,
      prompt,
      left: left.length,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click("#invites [data-expiry]");
    const overflow = await page.evaluate(() => document.querySelector(".calendar").getBoundingClientRect().right > innerWidth);
    step({ name: "A3 the calendar fits a phone", ok: !overflow });
    await shot(page, "settings-invite-expiry-phone");
    await ctx.close();
  }

  // ---- A4 passkey sign-up from the invite
  const pat = await open(null, true);
  let patHandle = "";
  {
    const { page } = pat;
    await page.goto(inviteUrl);
    await page.waitForSelector("#passkey-sign-up");
    const at = new URL(page.url()).pathname;
    await page.fill("#signup-name", "Pat Keys");
    await shot(page, "login-invited");
    await Promise.all([page.waitForURL(`${base}/`, { timeout: 30000 }), page.click("#passkey-sign-up")]);
    await page.waitForSelector("#account-button");
    const me = await meOf(page);
    patHandle = me.user?.handle ?? "";
    step({ name: "A4 passkey sign-up from an invite", ok: at === "/login" && me.user?.name === "Pat Keys" && patHandle === "pat-keys", at, user: me.user });
    await shot(page, "home-new-user");
  }

  // ---- A5 sign out from the menu (keyboard), passkey sign-in
  {
    const { page } = pat;
    await page.focus("#account-button");
    await page.keyboard.press("Enter");
    const firstFocused = await page.evaluate(() => document.activeElement?.textContent);
    await page.keyboard.press("End");
    const last = await page.evaluate(() => document.activeElement?.textContent);
    await shot(page, "account-menu");
    await Promise.all([page.waitForURL(`${base}/`), page.keyboard.press("Enter")]);
    await page.waitForSelector(".sign-in-link");
    const signedOut = (await meOf(page)).user === null;
    await page.goto(`${base}/login`);
    await Promise.all([page.waitForURL(`${base}/`, { timeout: 30000 }), page.click("#passkey-sign-in")]);
    const back = (await meOf(page)).user?.name;
    step({ name: "A5 sign out from the menu, passkey sign-in", ok: firstFocused === "Your page" && last === "Sign out" && signedOut && back === "Pat Keys", firstFocused, last, signedOut, back });
  }

  // ---- A6 settings: passkeys and API tokens
  {
    const { page } = pat;
    await page.goto(`${base}/settings`);
    await page.waitForSelector("#passkeys .row");
    const lastDisabled = await page.locator('#passkeys .row button:has-text("Remove")').first().isDisabled();
    // A second device: the first authenticator already holds this account's credential (WebAuthn excludes it)
    await pat.cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: pat.authenticatorId });
    await pat.cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    });
    await page.click("#add-passkey");
    await page.waitForFunction(() => document.querySelectorAll("#passkeys .row").length === 2);
    await page.click('#passkeys .row button:has-text("Remove")');
    await page.click('button:has-text("Remove passkey")');
    await page.waitForFunction(() => document.querySelectorAll("#passkeys .row").length === 1);
    step({ name: "A6 the last passkey stays; add one, remove one (inline confirm)", ok: lastDisabled, lastDisabled });

    await page.fill("#token-name", "laptop git");
    await page.click("#make-token");
    await page.waitForSelector("#new-token input.secret");
    const token = await page.inputValue("#new-token input.secret");
    const works = (await fetch(`${base}/api/repos`, { headers: { authorization: `Bearer ${token}` } })).status;
    await shot(page, "settings-token");
    await page.click('#tokens button:has-text("Revoke")');
    await page.click('button:has-text("Revoke token")');
    await page.waitForSelector('#tokens li:has-text("No tokens yet.")');
    const after = (await fetch(`${base}/api/repos`, { headers: { authorization: `Bearer ${token}` } })).status;
    step({ name: "A6 an API token: shown once, works, revoked", ok: token.startsWith("scp_") && works === 200 && after === 401, works, after });
    await shot(page, "settings");
  }

  // ---- A7 an org: invite by handle, accept, change the role
  {
    const owner = await open(testCookie);
    await owner.page.goto(`${base}/${TEST_ORG}`);
    await owner.page.waitForSelector("#members");
    await owner.page.fill("#invite-handle", patHandle);
    await owner.page.click('[role=radiogroup][aria-label="Role"] button:has-text("Viewer")');
    await owner.page.click("#invite");
    await owner.page.waitForSelector(`#invitations .row:has-text("Pat Keys")`);
    await shot(owner.page, "org-owner");

    const { page } = pat;
    await page.goto(`${base}/`);
    await page.waitForSelector(".invitation");
    const invitation = await page.textContent(".invitation");
    await shot(page, "home-invitation");
    await Promise.all([page.waitForURL(`${base}/${TEST_ORG}`), page.click('.invitation button:has-text("Accept")')]);
    await page.waitForSelector("#members");
    const asViewer = await page.textContent(`#members [data-member="${patHandle}"]`);

    await owner.page.reload();
    await owner.page.click(`#members [data-member="${patHandle}"] button[role=radio]:has-text("Editor")`);
    await owner.page.waitForSelector(".form-status:has-text('now an editor')");
    const role = (await (await apiAs(testCookie, `/api/orgs/${TEST_ORG}`)).json()).members.find((m) => m.handle === patHandle)?.role;
    step({ name: "A7 invite by handle, accept at home, role changed", ok: /invited you to join/.test(invitation) && /Viewer/.test(asViewer) && role === "editor", invitation, asViewer, role });
    await shot(owner.page, "org-members");
    await owner.ctx.close();
  }

  // ---- A8 /new: into the chosen org
  let repoPath = "";
  {
    const { page } = pat;
    await page.goto(`${base}/new?org=${TEST_ORG}`);
    await page.waitForSelector(`#into [data-org="${TEST_ORG}"][aria-checked="true"]`);
    const s = await page.evaluate(() => ({
      title: document.getElementById("repos-title").textContent,
      chips: [...document.querySelectorAll("#into button")].map((b) => b.textContent),
      lists: !document.getElementById("repos-card").hidden || !document.getElementById("boards-card").hidden,
    }));
    await shot(page, "new-repo");
    await page.setInputFiles("#files", [board]);
    await page.fill("#title", "Pat's board");
    await Promise.all([page.waitForURL((u) => u.pathname.startsWith(`/${TEST_ORG}/`), { timeout: 120000 }), page.click("#submit")]);
    repoPath = new URL(page.url()).pathname;
    step({ name: "A8 /new?org=: the upload alone, into the chosen org", ok: s.title === "New repository" && s.chips.includes(`${patHandle} (you)`) && s.chips.includes(TEST_ORG) && !s.lists, ...s, repoPath });
  }

  // ---- A9 repo settings: public, renamed, deleted (Test, the org's owner)
  {
    const { ctx, page } = await open(testCookie);
    await page.goto(`${base}${repoPath}/-/settings`);
    await page.waitForSelector('[aria-label="Visibility"]');
    await page.click('[aria-label="Visibility"] button:has-text("Public")');
    await page.waitForSelector(".form-status:has-text('Public: anyone')");
    const listed = (await (await fetch(`${base}/api/repos`, { headers: { cookie: "" } })).json()).repos.map((r) => r.url);
    await shot(page, "repo-settings");
    await page.fill("#repo-slug", "renamed-board");
    await Promise.all([page.waitForURL(`${base}/${TEST_ORG}/renamed-board/-/settings`), page.click("#rename")]);
    const old = await fetch(`${base}${repoPath}`, { redirect: "manual" });
    await page.waitForSelector("#delete-repo");
    await page.click("#delete-repo");
    await shot(page, "repo-delete-confirm");
    await Promise.all([page.waitForURL(`${base}/${TEST_ORG}`), page.click('button:has-text("Delete renamed-board")')]);
    const gone = (await fetch(`${base}/api/repos/${TEST_ORG}/renamed-board`)).status;
    const bad = await forbidden(page);
    step({
      name: "A9 repo settings: public (listed signed out), renamed (old URL redirects), deleted",
      ok: listed.includes(repoPath) && old.status === 301 && old.headers.get("location") === `/${TEST_ORG}/renamed-board` && gone === 404 && !bad.length,
      listed,
      old: [old.status, old.headers.get("location")],
      gone,
      bad,
    });
    await ctx.close();
  }

  // ---- A11 folders (plans/orgs-and-folders.md): made on the org's page, a repo uploaded into one, moved out
  {
    const { ctx, page } = await open(testCookie);
    await page.goto(`${base}/${TEST_ORG}`);
    await page.waitForSelector("#new-folder");
    await page.fill("#folder-name", "Customer Work");
    const slug = await page.inputValue("#folder-slug");
    await Promise.all([page.waitForURL(`${base}/${TEST_ORG}/customer-work`), page.click('#new-folder button[type="submit"]')]);
    await page.waitForSelector("h1:has-text('Customer Work')");
    await shot(page, "folder");
    const newHref = await page.getAttribute('#page a.btn:has-text("New repository")', "href");
    await page.goto(`${base}${newHref}`);
    await page.waitForSelector(`#into [data-org="${TEST_ORG}/customer-work"][aria-checked="true"]`);
    await page.setInputFiles("#files", [board]);
    await page.fill("#title", "Folder board");
    await Promise.all([page.waitForURL((u) => u.pathname.startsWith(`/${TEST_ORG}/customer-work/`), { timeout: 120000 }), page.click("#submit")]);
    const inFolder = new URL(page.url()).pathname;
    const repoSlug = inFolder.split("/")[3];
    await page.goto(`${base}/${TEST_ORG}/customer-work`);
    await page.waitForSelector(`[data-repo="${TEST_ORG}/customer-work/${repoSlug}"]`);
    await page.goto(`${base}/${TEST_ORG}/customer-work/${repoSlug}/-/settings`);
    await page.waitForSelector("#repo-folder");
    const folderValue = await page.inputValue("#repo-folder");
    // (Renamed in the folder first: the setup's repo has its name at the top level)
    await page.fill("#repo-slug", "folder-board");
    await Promise.all([page.waitForURL(`${base}/${TEST_ORG}/customer-work/folder-board/-/settings`), page.click("#rename")]);
    await page.waitForSelector("#repo-folder");
    await page.fill("#repo-folder", "");
    await Promise.all([page.waitForURL(`${base}/${TEST_ORG}/folder-board/-/settings`), page.click("#move-folder")]);
    const old = await fetch(`${base}/${TEST_ORG}/customer-work/${repoSlug}`, { redirect: "manual" });
    const bad = await forbidden(page);
    step({
      name: "A11 folders: made on the org's page, a repo uploaded into one (/new?folder=), renamed and moved out (the old URL redirects)",
      ok: slug === "customer-work" && newHref === `/new?org=${TEST_ORG}&folder=customer-work` && folderValue === "customer-work" && old.status === 301 && old.headers.get("location") === `/${TEST_ORG}/folder-board` && !bad.length,
      slug,
      newHref,
      inFolder,
      folderValue,
      old: [old.status, old.headers.get("location")],
      bad,
    });
    await ctx.close();
  }

  // ---- A12 agent review (plans/mcp-agents.md step 5a): the switch on the org's page, a folder's, a repo's settings,
  // and each API token; the repo's settings say where else it's on
  {
    const { ctx, page } = await open(testCookie);
    const sw = (scope, name = "Agents' and plugins' edits wait for review") => page.locator(scope).getByRole("switch", { name }).first();
    const flip = async (scope, name) => {
      await sw(scope, name).click();
      await page.locator(`${scope} .agent-review`).first().getByText("Saved.").waitFor();
      // (the switch's slide, before a screenshot)
      await page.waitForTimeout(300);
      return sw(scope, name).getAttribute("aria-checked");
    };
    const get = async (path) => (await fetch(`${base}${path}`)).json();
    await page.goto(`${base}/${TEST_ORG}`);
    const orgChecked = await flip("#settings");
    const orgOn = (await get(`/api/orgs/${TEST_ORG}`)).org.agentReview;
    await shot(page, "agent-review-org", "#settings");
    await page.goto(`${base}/${TEST_ORG}/customer-work`);
    await flip("#page");
    const folderOn = (await get(`/api/folders/${TEST_ORG}/customer-work`)).folder.settings.agentReview;
    await flip("#page");
    await page.goto(`${base}/${TEST_ORG}/folder-board/-/settings`);
    const inherited = await page.locator(".agent-review").first().textContent();
    await flip("#page");
    const repoOn = (await get(`/api/repos/${TEST_ORG}/folder-board`)).settings.agentReview;
    await shot(page, "agent-review-repo", ".agent-review");
    await flip("#page");
    await page.goto(`${base}/${TEST_ORG}`);
    await flip("#settings");
    const orgOff = (await get(`/api/orgs/${TEST_ORG}`)).org.agentReview;
    await page.goto(`${base}/settings`);
    await page.waitForSelector("#tokens .row");
    const tokenChecked = await flip("#tokens", "Edits using this token wait for review");
    const tokens = await get("/api/me/tokens");
    await shot(page, "agent-review-token", "#tokens");
    const bad = await forbidden(page);
    step({
      name: "A12 agent review: the org's, a folder's, a repo's (saying the org's is on), a token's switches save",
      ok: orgChecked === "true" && tokenChecked === "true" && orgOn === "review" && folderOn === "review" && /Already on for the test organization/.test(inherited ?? "") && repoOn === "review" && orgOff === "live" && Object.values(tokens).some((t) => t.agentReview === "review") && !bad.length,
      orgOn,
      folderOn,
      inherited,
      repoOn,
      orgOff,
      tokens,
      bad,
    });
    await ctx.close();
  }

  // ---- A13 an agent's app over OAuth, as Claude Code
  {
    const CLIENT = "https://claude.ai/oauth/claude-code-client-metadata";
    const CALLBACK = "http://localhost:39876/callback";
    const authorize = () => {
      const verifier = randomBytes(32).toString("base64url");
      const q = new URLSearchParams({
        response_type: "code",
        client_id: CLIENT,
        redirect_uri: CALLBACK,
        state: "a13",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        resource: `${base}/api/mcp`,
      });
      return { url: `${base}/api/auth/oauth2/authorize?${q}`, verifier };
    };
    /** Where the app's callback was sent (nothing listens there: the route answers for it). */
    const callback = async (page) => {
      let hit = null;
      await page.route(`${CALLBACK}**`, (route) => {
        hit = new URL(route.request().url());
        return route.fulfill({ status: 200, contentType: "text/plain", body: "the app's callback" });
      });
      return () => hit;
    };
    const mcp = (token) =>
      fetch(`${base}/api/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "a13", version: "1" } } }),
      });

    // Signed in: the consent page, Allow, the code traded for a token /api/mcp takes
    const { ctx, page } = await open(testCookie);
    const hit = await callback(page);
    const first = authorize();
    await page.goto(first.url);
    await page.waitForURL(/\/oauth\/consent\?/);
    // (What the page says instead, when it can't show the app)
    const heading = await page
      .locator("h1")
      .textContent({ timeout: 10000 })
      .catch(async () => `no heading: ${await page.locator("#page").innerText()}`);
    await shot(page, "oauth-consent");
    await page.getByRole("button", { name: "Allow" }).click();
    await page.waitForURL(/localhost:39876\/callback/);
    const code = hit()?.searchParams.get("code");
    const tokenRes = await fetch(`${base}/api/auth/oauth2/token`, {
      method: "POST",
      // (As the app sends it: no cookie, so no Origin needed)
      headers: { "content-type": "application/x-www-form-urlencoded", cookie: "" },
      body: new URLSearchParams({ grant_type: "authorization_code", code: code ?? "", redirect_uri: CALLBACK, client_id: CLIENT, code_verifier: first.verifier, resource: `${base}/api/mcp` }),
    });
    const tokenBody = await tokenRes.json();
    const token = tokenBody.access_token;
    const before = (await mcp(token)).status;

    // Settings: Connected apps lists it; its review switch; Disconnect (confirmed inline), then the token is refused
    await page.goto(`${base}/settings`);
    const row = page.locator("#apps .row").filter({ hasText: "Claude Code" });
    await row.waitFor();
    await row.getByRole("switch", { name: "Edits from this app wait for review" }).click();
    await row.getByText("Saved.").waitFor();
    await page.waitForTimeout(300);
    await shot(page, "oauth-connected-apps");
    const listed = await (await fetch(`${base}/api/me/apps`, { headers: { cookie: testCookie } })).json();
    await row.getByRole("button", { name: "Disconnect Claude Code" }).click();
    await page.getByRole("button", { name: "Disconnect app", exact: true }).click();
    await page.locator("#apps").getByText("No apps connected yet.").waitFor();
    const after = (await mcp(token)).status;
    const bad = await forbidden(page);
    await ctx.close();

    // Signed out: /login says why, a passkey sign-in resumes on the consent page, Deny tells the app
    const p = pat.page;
    await p.evaluate(() => fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    const patHit = await callback(p);
    await p.goto(authorize().url);
    await p.waitForURL(/\/login\?/);
    const notice = await p.locator(".notice").first().textContent();
    await shot(p, "oauth-login");
    await p.getByRole("button", { name: "Sign in with a passkey" }).click();
    await p.waitForURL(/\/oauth\/consent\?/);
    await p.getByRole("button", { name: "Deny" }).click();
    await p.waitForURL(/localhost:39876\/callback/);
    const denied = patHit()?.searchParams.get("error");
    await p.unroute(`${CALLBACK}**`);
    step({
      name: "A13 an app over OAuth: consent, Allow, its token at /api/mcp, Connected apps (review, Disconnect); sign-in resumes, Deny",
      ok:
        heading === "Connect Claude Code?" &&
        !!code &&
        before === 200 &&
        listed.length === 1 &&
        listed[0].clientId === CLIENT &&
        listed[0].settings.agentReview === "review" &&
        after === 401 &&
        /An app wants to connect/.test(notice ?? "") &&
        denied === "access_denied" &&
        !bad.length,
      heading,
      code: !!code,
      token: tokenRes.status,
      tokenError: tokenRes.ok ? undefined : tokenBody,
      before,
      listed,
      after,
      notice,
      denied,
      bad,
    });
  }

  // ---- A14 usage quotas (plans/usage-quotas.md): the server runs with QUOTAS=off; a server admin gives the org limits
  {
    const set = (limits) => apiAs(root.cookie, `/api/orgs/${TEST_ORG}/quota`, { method: "PUT", body: JSON.stringify({ limits }), headers: { "content-type": "application/json" } });
    const before = await (await fetch(`${base}/api/orgs/${TEST_ORG}/usage`)).json();
    // (Test is the server's first account, so an admin too: an editor of the org isn't)
    const editor = testAccount(dataDir, { login: "quota-editor", name: "Quota Editor", role: "editor" });
    const notAdmin = (await apiAs(editor.cookie, `/api/orgs/${TEST_ORG}/quota`, { method: "PUT", body: JSON.stringify({ limits: null }), headers: { "content-type": "application/json" } })).status;
    const editorUsage = await apiAs(editor.cookie, `/api/orgs/${TEST_ORG}/usage`);
    const editorSees = editorUsage.status;
    const editorBody = await editorUsage.json();
    const put = await set({ privateRepos: before.privateRepos, storageBytes: 500e6, jobMinutes: 120 });
    const { ctx, page } = await open(testCookie);
    const rowsOf = () =>
      page.locator("#usage .quota").evaluateAll((els) =>
        els.map((e) => ({ kind: e.dataset.quota, state: e.dataset.state ?? null, amount: e.querySelector(".quota-amount").textContent, meter: e.querySelector("[role=meter]")?.getAttribute("aria-valuetext") ?? null })),
      );
    await page.goto(`${base}/settings`);
    await page.locator("#usage .quota").first().waitFor();
    const onSettings = await rowsOf();
    await shot(page, "usage-settings");
    // (No job minutes at all: every job in the background, and the card says so)
    await set({ privateRepos: before.privateRepos, storageBytes: 500e6, jobMinutes: 0 });
    await page.goto(`${base}/${TEST_ORG}#usage`);
    await page.locator("#usage .quota").first().waitFor();
    const onOrg = await rowsOf();
    const inBackground = await page.locator('#usage [data-quota="jobMinutes"] .quota-note.full').textContent();
    await shot(page, "usage-org");
    // A public repo made private: past the limit, refused with the quota's message; nothing changed
    const org = await (await fetch(`${base}/api/orgs/${TEST_ORG}`)).json();
    const open_ = org.repos.find((r) => r.visibility === "public");
    const refused = open_ ? await fetch(`${base}/api/repos${open_.url}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ visibility: "private" }) }) : null;
    const refusal = refused ? { status: refused.status, error: (await refused.json()).error } : null;
    const after = await (await fetch(`${base}/api/orgs/${TEST_ORG}/usage`)).json();
    // The admin's form in the card: private repos to 5 more, storage back to the server's (none: QUOTAS=off)
    await page.goto(`${base}/${TEST_ORG}#usage`);
    const form = page.locator("#quota-limits");
    await form.waitFor();
    const modes = await form.locator("[role=radiogroup] [aria-checked=true]").evaluateAll((els) => els.map((e) => e.dataset.value));
    await form.locator('input[data-limit="privateRepos"]').fill(String(before.privateRepos + 5));
    await form.locator('[role=radiogroup][data-limit="storageBytes"] [data-value="server"]').click();
    await form.locator("#save-limits").click();
    await form.getByRole("status").filter({ hasText: "Saved." }).waitFor();
    const formed = await rowsOf();
    await shot(page, "usage-limits-form");
    const saved = await (await fetch(`${base}/api/orgs/${TEST_ORG}/usage`)).json();
    const reset = await set(null);
    const kinds = (rows) => rows.map((r) => r.kind).join();
    step({
      name: "A14 usage: an admin's limits; the Usage card on Settings and the org's page; past the private-repo limit refused",
      ok:
        notAdmin === 403 &&
        editorSees === 200 &&
        editorBody.base === undefined &&
        editorBody.override === undefined &&
        put.status === 200 &&
        reset.status === 200 &&
        kinds(onSettings) === "privateRepos,storageBytes,jobMinutes,openDocs" &&
        kinds(onOrg) === kinds(onSettings) &&
        onOrg[2].state === "full" &&
        /in the background/.test(inBackground) &&
        onSettings[0].state === "full" &&
        onSettings[0].meter === `${before.privateRepos} of ${before.privateRepos}` &&
        / of 500 MB$/.test(onSettings[1].amount) &&
        /^[\d.]+ of 120 minutes$/.test(onSettings[2].amount) &&
        /^\d+ · no limit$/.test(onSettings[3].amount) &&
        onSettings[3].meter === null &&
        refusal?.status === 403 &&
        new RegExp(`^"${TEST_ORG}" has \\d+ private repos? \\(limit \\d+\\): make one public or delete one first \\(usage: /${TEST_ORG}#usage\\)$`).test(refusal.error) &&
        after.privateRepos === before.privateRepos &&
        modes.join() === "own,own,own,server" &&
        JSON.stringify(saved.override) === JSON.stringify({ privateRepos: before.privateRepos + 5, jobMinutes: 0 }) &&
        formed[0].amount === `${before.privateRepos} of ${before.privateRepos + 5}` &&
        / · no limit$/.test(formed[1].amount),
      modes,
      formed,
      saved: saved.override,
      notAdmin,
      editorSees,
      onSettings,
      onOrg,
      refusal,
    });
    await ctx.close();
  }

  // ---- A10 times and the UI rules on each page
  {
    const { page } = pat;
    await page.goto(`${base}/${TEST_ORG}`);
    // (The Usage card loads after the page, its reset time a button too: once it's in, the first one stays first)
    await page.locator("#usage .quota").first().waitFor();
    const t = page.locator("button.time").first();
    const local = await t.textContent();
    await t.click();
    const utc = await t.textContent();
    const bad = {};
    for (const path of ["/", "/login", "/settings", `/${TEST_ORG}`, "/new"]) {
      await page.goto(`${base}${path}`);
      await page.waitForLoadState("networkidle");
      const found = await forbidden(page);
      if (found.length) bad[path] = found;
    }
    step({ name: "A10 times: local, a tap shows UTC; no title=, selects, radios, checkboxes or passwords", ok: !/Z$/.test(local) && /^\d{4}-\d\d-\d\d \d\d:\d\dZ$/.test(utc) && !Object.keys(bad).length, local, utc, bad });
    // A phone
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${base}/settings`);
    await shot(page, "settings-phone");
    await page.goto(`${base}/${TEST_ORG}`);
    await shot(page, "org-phone");
  }
  await pat.ctx.close();

  // ---- B1–B12 access that changes while a document is open
  await accessChanges({ base, port, board, dataDir, root, step, open, shot, testCookie });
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
