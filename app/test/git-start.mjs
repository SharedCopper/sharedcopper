// SPDX-License-Identifier: AGPL-3.0-or-later
// A new repository from a git repository's address (New repository > Git repository), and which project to add when a
// repository or a zip has several: headless browser pages against the document server and a git host of the test's own
// (server/test/mirror-host.ts: git's http-backend, with public repositories and ones that need a token).
//
//   G1 a branch's page as its address: the branch's files, as a project
//   G2 several projects: which one is asked, with their folders; the one chosen is added
//   G3 a private repository: says what it needs; with the token it opens
//   G4 what can't work says so: no such repository or branch, no design in it, a private network, http, a password in it
//   G5 another tool's design: converted in the browser
//   G6 /new?git=...: filled in; another start puts nothing of it into the upload; phone width
//   G7 a dropped zip with several projects asks the same
//
//   node app/test/git-start.mjs ... (as library-editor.mjs)
import { execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

process.env.GIT_FETCH_LOOPBACK = "1";
const { base, context, crashed, ev, finish, out, pageErrors, runs, sleep, step, until, zipSync } = await import("./library-harness.mjs");

const TOKEN = "glpat-only-for-this-test";
const hosted = join(out, "host");
const freePort = () =>
  new Promise((ok) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main", "-c", "core.autocrlf=false", ...args], { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).toString();

/** A repository on the host: @a branches {name: {path: text}}, the first one its default. */
async function repository(kind, name, branches) {
  const work = join(out, "work", kind, name);
  await mkdir(work, { recursive: true });
  git(work, "init", "-q");
  for (const [i, [branch, files]] of Object.entries(branches).entries()) {
    git(work, "checkout", "-q", ...(i ? ["-b", branch] : ["-B", branch]));
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(work, path)), { recursive: true });
      await writeFile(join(work, path), text);
    }
    git(work, "add", ".");
    git(work, "commit", "-q", "-m", `on ${branch}`);
  }
  git(work, "checkout", "-q", Object.keys(branches)[0]);
  await mkdir(dirname(join(hosted, kind, name)), { recursive: true });
  git(out, "clone", "-q", "--bare", work, join(hosted, kind, `${name}.git`));
  return git(work, "rev-parse", "--short=7", "HEAD").trim();
}

const sheet = (id, text) =>
  `(kicad_sch (version 20250114) (generator "eeschema") (generator_version "9.0") (uuid "00000000-0000-4000-8000-0000000000${id}") (paper "A4") (lib_symbols)\n  (text "${text}" (exclude_from_sim no) (at 50 50 0) (effects (font (size 5 5))) (uuid "00000000-0000-4000-8000-0000000001${id}"))\n  (sheet_instances (path "/" (page "1"))) (embedded_fonts no))\n`;
const project = (dir, name, id) => ({ [`${dir}${name}.kicad_pro`]: "{}\n", [`${dir}${name}.kicad_sch`]: sheet(id, `This is ${name}`) });

const EAGLE = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE eagle SYSTEM "eagle.dtd">
<eagle version="6.5.0"><drawing><settings/><grid distance="0.1" unitdist="inch" unit="inch"/>
<layers>${[[1, "Top"], [16, "Bottom"], [17, "Pads"], [18, "Vias"], [20, "Dimension"], [21, "tPlace"]].map(([n, name]) => `<layer number="${n}" name="${name}" color="4" fill="1" visible="yes" active="yes"/>`).join("")}</layers>
<board><plain>${[[0, 0, 20, 0], [20, 0, 20, 10], [20, 10, 0, 10], [0, 10, 0, 0]].map(([a, b, c, d]) => `<wire x1="${a}" y1="${b}" x2="${c}" y2="${d}" width="0.1" layer="20"/>`).join("")}</plain>
<libraries/><attributes/><variantdefs/><classes><class number="0" name="default" width="0" drill="0"/></classes><designrules name="d"/><autorouter/><elements/>
<signals><signal name="N1"><wire x1="2" y1="2" x2="12" y2="2" width="0.3" layer="1"/></signal></signals></board></drawing></eagle>
`;

let host;
try {
  const port = await freePort();
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await mkdir(hosted, { recursive: true });
  await writeFile(join(out, "app.pub.pem"), publicKey.export({ type: "spki", format: "pem" }));
  await repository("pub", "acme/lamp", {
    main: { "README.md": "# Lamp\n", ...project("", "lamp", "01") },
    next: { ...project("", "lamp", "01"), "lamp.kicad_sch": sheet("01", "This is next") },
  });
  const several = await repository("pub", "acme/several", { main: { "firmware/main.c": "int main;\n", ...project("hardware/sensor/", "sensor", "02"), ...project("hardware/base/", "base", "03"), ...project("hardware/base-backups/", "old", "04") } });
  await repository("pub", "acme/code", { main: { "main.c": "int main;\n" } });
  await repository("gl", "acme/secret", { main: project("pcb/", "secret", "05") });
  await repository("pub", "acme/eagle", { main: { "board.brd": EAGLE } });
  host = spawn(
    process.execPath,
    [join(dirname(fileURLToPath(import.meta.url)), "../../server/test/mirror-host.ts"), "--port", String(port), "--root", hosted, "--token", TOKEN, "--admin", "admin-only-for-this-test", "--app-id", "1", "--public-key", join(out, "app.pub.pem"), "--log", join(out, "host.jsonl")],
    { stdio: ["ignore", "pipe", "inherit"], windowsHide: true },
  );
  await new Promise((ok, fail) => {
    host.stdout.on("data", (d) => String(d).includes("listening") && ok());
    host.on("exit", (code) => fail(new Error(`the git host exited ${code}`)));
  });
  const at = `http://127.0.0.1:${port}`;

  // ---- The page, as a person has it
  const ctx = await context("Alice");
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  /** How long the server may take to download a repository: git is several processes, and the computer may be busy. */
  const DOWNLOAD = 90_000;
  const button = () => page.locator("#submit");
  const told = () => page.locator("#upload-status").textContent();
  const open = async (query = "") => {
    await page.goto(`${base}/new${query}`);
    await page.locator("#start [role=radio]").first().waitFor();
  };
  const fromGit = () => page.getByRole("radio", { name: /Git repository$/ }).click();
  const fill = async (url, { branch = "", token = "" } = {}) => {
    await page.getByLabel("Repository address").fill(url);
    await page.getByLabel(/Branch/).fill(branch);
    await page.getByLabel(/Access token/).fill(token);
  };
  /** Press the button and wait for the repo's page; what its schematic says. */
  const opens = async () => {
    await button().click();
    await page.waitForURL((u) => !u.pathname.startsWith("/new"), { timeout: DOWNLOAD }).catch(() => {});
    const url = new URL(page.url()).pathname;
    if (url.startsWith("/new")) return { url, told: await told() };
    const id = (await (await page.request.get(`${base}/api/projects`)).json()).find((p) => p.url === url)?.id;
    const files = await until(async () => {
      const r = await page.request.get(`${base}/api/projects/${id}/download?format=native`);
      return r.ok() && (await r.body()).length;
    }, 20000);
    const text = await until(() => ev({ page }, async () => (await window.sharedcopper?.project?.items?.())?.map((i) => i.text ?? i.label ?? "").join("|")), 60000);
    return { url, files, text };
  };

  if (runs("G1")) {
    await open();
    await fromGit();
    const idle = await button().isDisabled();
    await fill(`${at}/pub/acme/lamp.git`);
    const label = await button().textContent();
    await page.screenshot({ path: join(out, "git.png") });
    const main = await opens();
    await open();
    await fromGit();
    await fill(`${at}/pub/acme/lamp.git`, { branch: "next" });
    const next = await opens();
    step("G1 the files of a repository, and of its branch", { idle, label: label === "Download and open", main: /lamp/.test(main.url) && !!main.files, next: /lamp/.test(next.url) && next.url !== main.url }, { label, main, next });
  }

  if (runs("G2")) {
    await open();
    await fromGit();
    await fill(`${at}/pub/acme/several.git`);
    await button().click();
    const choices = page.locator("#convert-designs [role=radio]");
    await choices.first().waitFor({ timeout: DOWNLOAD }).catch(() => {});
    const list = await choices.allTextContents();
    const label = await page.locator("#convert-design-label").textContent();
    const says = await told();
    const next = await button().textContent();
    await page.screenshot({ path: join(out, "several.png") });
    await page.getByRole("radio", { name: /sensor/ }).click();
    const got = await opens();
    step(
      "G2 several projects: one is chosen",
      { list: list.length === 2 && /base.*hardware\/base/.test(list[0]) && /sensor.*hardware\/sensor/.test(list[1]), label: label === "2 projects found. Choose one to add.", says: says === `Downloaded main at ${several}. Choose a project, then click Open project.`, next: next === "Open project", got: /sensor/.test(got.url) && !!got.files },
      { list, label, says, next, got },
    );
  }

  if (runs("G3")) {
    await open();
    await fromGit();
    await fill(`${at}/gl/acme/secret.git`);
    await button().click();
    const need = await until(async () => /token/.test(await told()) && (await told()), DOWNLOAD);
    await page.getByLabel(/Access token/).fill("wrong");
    await button().click();
    const wrong = await until(async () => /accepted/.test(await told()) && (await told()), DOWNLOAD);
    await page.screenshot({ path: join(out, "private.png") });
    await page.getByLabel(/Access token/).fill(TOKEN);
    const got = await opens();
    const log = await readFile(join(out, "host.jsonl"), "utf8");
    step(
      "G3 a private repository",
      { need: need === "There's no public repository at this address. If it's private, enter an access token that can read it.", wrong: wrong === "The access token wasn't accepted, or there's no repository at this address.", got: /secret/.test(got.url) && !!got.files, once: /"user":"git"/.test(log) },
      { need, wrong, got },
    );
  }

  if (runs("G4")) {
    await open();
    await fromGit();
    const say = async (url, o) => {
      await fill(url, o);
      const before = await told();
      await button().click();
      await until(async () => !(await button().isDisabled()) && (await told()) !== before && !/^Downloading/.test(await told()), DOWNLOAD);
      return told();
    };
    const texts = {
      "There's no public repository at this address. If it's private, enter an access token that can read it.": await say(`${at}/gl/acme/nothing`),
      "The repository has no branch named nope.": await say(`${at}/pub/acme/lamp`, { branch: "nope" }),
      "This repository has no KiCad project (.kicad_pro), and no design to convert. If it has a board on its own, download the board and choose it under Upload files.": await say(`${at}/pub/acme/code`),
      "10.1.2.3 is on a private network, which this server can't reach.": await say("https://10.1.2.3/acme/lamp"),
      "localhost is on a private network, which this server can't reach.": await say("https://localhost/acme/lamp"),
      "The address must start with https://.": await say("http://example.com/acme/lamp"),
      "Leave your username and password out of the address, and enter an access token instead.": await say("https://me:secret@example.com/acme/lamp"),
      "Enter the repository's web address, such as https://github.com/owner/name.": await say("my lamp"),
    };
    const bad = Object.entries(texts).filter(([want, got]) => want !== got);
    step("G4 what can't work says why", { all: !bad.length }, { bad });
  }

  if (runs("G5")) {
    await open();
    await fromGit();
    await fill(`${at}/pub/acme/eagle.git`);
    await button().click();
    await until(async () => (await button().textContent()) === "Convert and open", DOWNLOAD);
    const says = await told();
    const got = await opens();
    step("G5 another tool's design is converted", { says: /Click Convert and open to convert its design to KiCad\.$/.test(says), got: !got.url.startsWith("/new") }, { says, got });
  }

  if (runs("G6")) {
    await open(`?git=${encodeURIComponent("git@github.com:owner/name.git")}`);
    const ssh = await page.getByLabel("Repository address").inputValue();
    await open(`?git=${encodeURIComponent("https://github.com/owner/name/tree/next/hardware")}`);
    const filled = [await page.getByLabel("Repository address").inputValue(), await page.getByLabel(/Branch/).inputValue(), await button().textContent()];
    // Several projects of a repository don't stay when the start changes
    await fill(`${at}/pub/acme/several`);
    await button().click();
    await page.locator("#convert-designs [role=radio]").first().waitFor({ timeout: DOWNLOAD });
    await page.getByRole("radio", { name: /Upload files$/ }).click();
    const upload = [await button().isDisabled(), await page.locator("#convert-design").isVisible(), /^Drop a KiCad/.test(await page.locator("#drop-text").textContent())];
    await page.setViewportSize({ width: 390, height: 844 });
    await fromGit();
    await sleep(200);
    const wide = await ev({ page }, () => document.documentElement.scrollWidth - innerWidth);
    await page.screenshot({ path: join(out, "phone.png"), fullPage: true });
    await page.setViewportSize({ width: 1400, height: 900 });
    step("G6 an address in the link, and other starts", { ssh: ssh === "https://github.com/owner/name.git", filled: filled.join() === "https://github.com/owner/name,next,Download and open", upload: upload.join() === "true,false,true", wide: wide <= 0 }, { ssh, filled, upload, wide });
  }

  if (runs("G7")) {
    await open();
    const files = { ...project("one/", "one", "06"), ...project("two/", "two", "07") };
    const zip = zipSync(Object.fromEntries(Object.entries(files).map(([p, t]) => [p, new TextEncoder().encode(t)])));
    await page.locator("#files").setInputFiles({ name: "both.zip", mimeType: "application/zip", buffer: Buffer.from(zip) });
    const choices = page.locator("#convert-designs [role=radio]");
    await choices.first().waitFor({ timeout: 10000 }).catch(() => {});
    const list = await choices.allTextContents();
    await page.getByRole("radio", { name: /two/ }).click();
    const got = await opens();
    step("G7 a zip with several projects asks which", { list: list.length === 2, got: /two/.test(got.url) && !!got.files }, { list, got });
  }

  step("no page had an uncaught error", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
} finally {
  host?.kill();
}
await finish();
