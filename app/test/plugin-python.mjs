// SPDX-License-Identifier: AGPL-3.0-or-later
// Plugins written in Python (plugins/python, app/src/plugins/python.ts): programs that use KiCad's own kicad-python, in
// a package as KiCad's are (plugins/python/test), on two people's pages of one project.
//   Y1  installed: what it may do, as its plugin.json has no word for it; what it can't run says why
//   Y2  reads: every one that kicad-python has for a board gets an answer
//   Y3  one commit is one edit, with the plugin's name, and one undo; a dropped one is none; its own modules and arguments
//   Y4  numpy, scipy, and shapely, lines that are shown as they are printed, and a file to save
//   Y5  what goes wrong: an error with where it was, a module that isn't here, windows, KiCad's old interface, exit()
//   Y6  the box: no requests, no page, no storage, no processes
//   Y7  a program that never ends: the page goes on, and Stop ends it
//   Y8  someone who may only view: reads, and an edit is refused in words
//   Y9  a schematic
//   Y10 the guide's example
//   Y11 a wxPython dialog as the app's own panel: fields with their names and units, tooltips, what depends on what, a drawing
//   Y12 a dialog over it that everything waits for, with fields in a table
//   Y13 a thread with a progress window, a file to save, and a button that fails while the window stays
//   Y14 a question, Enter and Esc, and what the program made of it
//   Y15 what a plugin paints itself: pictures, presses, and drags
//   Y16 the project's files: there, in KiCad 10's format, as they are after its edits, and what it writes to save
//   Y17 its settings are there again after a reload, wherever it wrote them
//   Y18 kicad-cli: exports of both documents, checks, and a rendering, of the open design as it is and of nothing else
//   Y19 a program that prints very much: the end of it is there, and its error
// Usage: as library-editor.mjs
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { testAccount } from "../../server/test/test-org.ts";
import { editsSince } from "./edits-since.mjs";
import { base, context, crashed, createProject, dataDir, ev, finish, out, pageErrors, renderer, runs, site, sleep, step, until, viewer, watch, zipSync } from "./library-harness.mjs";

const root = resolve(fileURLToPath(import.meta.url), "../../..");
const PANEL = ".plugin-panel";
const NAME = "Track Tools";
const program = (name) => readFileSync(join(root, "plugins/python/test", name), "utf8").replaceAll("%PORT%", new URL(base).port);
const PROGRAMS = {
  "reads.py": program("reads.py"),
  "tools/edits.py": program("edits.py"),
  "tools/helper.py": program("helper.py"),
  "report.py": program("report.py"),
  "escapes.py": program("escapes.py"),
  "fails.py": "def inner(n):\n    return 1 / n\n\n\nprint('before')\ninner(0)\n",
  "needs.py": "import pandas\n",
  "windows.py": "import PyQt6\n",
  "dialog.py": program("windows.py"),
  "files.py": program("files.py"),
  "settings.py": program("settings.py"),
  "cli.py": program("cli.py"),
  "prints.py": "for i in range(20000):\n    print('line', i)\nprint('x' * 150000)\nprint('the end')\nraise ValueError('y' * 300000)\n",
  "config.json": "{}",
  "old.py": "import pcbnew\n",
  "leaves.py": "import sys\nsys.exit('Select a track first')\n",
  "ever.py": "print('on it', flush=True)\nwhile True:\n    pass\n",
  "sheet.py": "from kipy import KiCad\nk = KiCad()\nfrom kipy.proto.common.types import DocumentType\nds = k.get_open_documents(DocumentType.DOCTYPE_SCHEMATIC)\nprint('documents', len(ds))\nfrom kipy.project import Project\nprint('variables', type(Project(k._client, ds[0]).get_text_variables()).__name__)\n",
};
const TITLES = { settings: "Remember", reads: "Read All", edits: "Widen a Net", report: "Report", escapes: "Escape", fails: "Fail", needs: "Need", windows: "Open a Window", old: "Old Kind", leaves: "Leave", ever: "Never End", dialog: "Track Tool", files: "Read Files", cli: "Make Files", prints: "Print a Lot" };
const manifest = (o = {}) =>
  JSON.stringify({
    $schema: "https://go.kicad.org/api/schemas/v1",
    identifier: "com.example.track-tools",
    name: NAME,
    description: "Tools for tracks",
    runtime: { type: "python", min_version: "3.9" },
    actions: [
      ...Object.entries(TITLES).map(([id, name]) => ({ identifier: id, name, description: name, "show-button": true, scopes: ["pcb"], entrypoint: id === "edits" ? "tools/edits.py" : `${id}.py`, ...(id === "edits" ? { args: ["--wide", "2"] } : {}) })),
      { identifier: "sheet", name: "Read Sheet", description: "Read", scopes: ["schematic"], entrypoint: "sheet.py" },
    ],
    ...o,
  });
const utf8 = (files) => Object.fromEntries(Object.entries(files).map(([path, t]) => [path, new TextEncoder().encode(t)]));
/** As KiCad's catalog has them: the plugin in "plugins". */
const zip = (requirements, o) => ({
  name: "track-tools.zip",
  mimeType: "application/zip",
  buffer: Buffer.from(zipSync(utf8(Object.fromEntries(Object.entries({ "metadata.json": "{}", "plugins/plugin.json": manifest(o), "plugins/requirements.txt": requirements, ...Object.fromEntries(Object.entries(PROGRAMS).map(([p, t]) => [`plugins/${p}`, t])) }))))),
});

const ready = (p) => p.page.waitForFunction(() => window.sharedcopper?.plugins && window.sharedcopper.collab?.session?.connected && window.sharedcopper.project?.session?.connected, null, { timeout: 180000 });
async function open(name, o = {}) {
  const p = watch(name, await (o.ctx ?? (await context(name, o))).newPage());
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=${o.view ?? "board"}`);
  await ready(p);
  p.name = name;
  return p;
}
const pick = async (p, label) => {
  await p.page.click("#doc-menu-btn");
  await p.page.locator(".popup-menu [role=menuitem]", { hasText: label }).click();
};
const install = async (p, file) => {
  if (!(await p.page.locator(".plugins-dialog").count())) await pick(p, "Plugins…");
  await p.page.locator('.plugins-install input[accept=".zip"]').setInputFiles([file]);
};
const status = (p) => p.page.locator(".plugins-status").innerText();
const row = (p) => p.page.locator(".plugins-rows .plugin-row", { has: p.page.locator(`b:text-is("${NAME}")`) });
const shut = async (p) => {
  await p.page.locator(".plugins-dialog .dialog-head button").click();
  await p.page.locator(".plugins-dialog").waitFor({ state: "detached" });
};
const turnOn = async (p) => {
  await row(p).locator("button", { hasText: "Turn on" }).click();
  await until(async () => (await row(p).locator("[role=switch]").getAttribute("aria-checked")) === "true", 5000);
  await shut(p);
};
const close = async (p) => {
  while (await p.page.locator(PANEL).count()) await p.page.locator(`${PANEL} > header button`).last().click();
};
/** Run @a title, and what its window says once @a until_ is in it. */
async function output(p, title, until_, ms = 60000) {
  await pick(p, title);
  const panel = p.page.locator(PANEL, { hasText: until_ });
  await panel.waitFor({ timeout: ms }).catch(async (e) => {
    throw new Error(`${title}: ${(await p.page.locator(PANEL).allInnerTexts()).join(" | ") || "no window"}, ${await p.page.locator("#status").innerText()}: ${e.message.split("\n")[0]}`);
  });
  return panel.innerText();
}
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });

try {
  await createProject("libs/None.kicad_sym", { "libs/None.kicad_sym": '(kicad_symbol_lib (version 20251024) (generator "kicad_symbol_editor") (generator_version "10.0"))\n' }, "");
  const [alice, bob] = await Promise.all([open("Alice"), open("Bob")]);

  await install(alice, zip("PyQt6>=6.8\nkicad-python\n"));
  const windows = await until(async () => /pyqt6/.test(await status(alice)) && status(alice), 10000);
  await install(alice, zip("kicad-python\npandas==2.0 # tables\nrequests\n"));
  const lacks = await until(async () => /pandas/.test(await status(alice)) && status(alice), 10000);
  const none = await row(alice).count();
  await install(alice, zip('# what it needs\nkicad-python>=0.4\nwxPython\nnumpy\nscipy\nShapely>=2\npywin32; sys_platform == "win32"\n'));
  await until(async () => (await row(alice).count()) === 1, 10000);
  const asks = await row(alice).innerText();
  await shot(alice, "asks");
  await turnOn(alice);
  step(
    "Y1 installed",
    {
      "one that opens windows says so": /opens desktop windows with pyqt6/.test(windows),
      "one that needs more says what": /needs the Python packages pandas and requests, which aren't available here/.test(lacks),
      "nothing of them stays": none === 0,
      "what it may do": /Read and change the project/.test(asks) && /Open files you choose/.test(asks),
    },
    { windows, lacks, asks },
  );

  if (runs("Y2")) {
    const t0 = Date.now();
    const said = await output(alice, TITLES.reads, /active now/);
    await shot(alice, "reads");
    const failed = said.split("\n").filter((l) => l.includes("FAILED"));
    step("Y2 reads", { "all answered": !failed.length, "the layers, to see and to change": /layers now 2\s+active now True/.test(said), "a board": /tracks [1-9]/.test(said) && /footprints [1-9]/.test(said) && /nets [1-9]/.test(said) }, { failed, said, ms: Date.now() - t0 });
    await close(alice);
  }

  if (runs("Y3")) {
    const s0 = await ev(bob, () => window.sharedcopper.collab.session.serverSeq);
    // (Not all items: the tracks' teardrops are made again)
    const texts = async () => (await ev(bob, () => window.sharedcopper.collab.list("*"))).filter((i) => i.class === "PCB_TEXT").length;
    const were = await texts();
    const said = await output(alice, TITLES.edits, /Widened/);
    const has = async () => (await texts()) === were + 1;
    const wide = () =>
      ev(bob, async () => {
        const { collab } = window.sharedcopper;
        const tracks = await Promise.all((await collab.list("PCB_TRACK")).map((t) => collab.info(t.kiid)));
        return tracks.filter((t) => t?.width === 1234000).length;
      });
    const arrived = await until(has, 10000);
    const n = await wide();
    const edits = await editsSince(bob, s0);
    const who = await ev(bob, async () => (await (await fetch(`/api/boards/${encodeURIComponent(window.sharedcopper.collab.session.doc)}/history`)).json()).versions.find((v) => !v.follows).author);
    const selected = await ev(alice, () => window.sharedcopper.collab.tool.selection.length);
    await close(alice);
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    const back = await until(async () => !(await has()) && (await wide()) === 0, 10000);
    step(
      "Y3 one commit",
      { said: /Widened \d+ tracks of .*\['--wide', '2'\]/.test(said), arrived: !!arrived && n > 0, "one edit": edits === 1, "its name in the history": JSON.stringify(who).includes(NAME), selects: selected === 1, "one undo": !!back },
      { said, n, were, edits, who, selected },
    );
  }

  if (runs("Y4")) {
    const said = await output(alice, TITLES.report, /root/);
    const file = alice.page.locator(`${PANEL} button`, { hasText: "Save lengths.csv" });
    await file.waitFor({ timeout: 5000 });
    await shot(alice, "report");
    const [download] = await Promise.all([alice.page.waitForEvent("download"), file.click()]);
    const csv = readFileSync(await download.path(), "utf8");
    step("Y4 numpy, and a file", { computed: /root 1\.414214/.test(said), lines: /track 0\s+track 10/.test(said), saved: download.suggestedFilename() === "lengths.csv" && csv.startsWith("mm\r\n") && csv.split("\r\n").length > 10 }, { said, csv: csv.slice(0, 80) });
    await close(alice);
  }

  if (runs("Y19")) {
    const said = await output(alice, TITLES.prints, /stopped with an error[^]*the end/);
    await close(alice);
    step("Y19 a lot of output", { "its end": /line 19999/.test(said) && /x{150000}\s+the end/.test(said), "says so": /Only the end of the output is shown/.test(said), "a long error": /stopped with an error: y{1000}/.test(said), over: !/Running…/.test(said) }, { said: said.slice(0, 300) });
  }

  if (runs("Y5")) {
    const said = {};
    for (const [id, re] of Object.entries({ fails: /stopped with an error/, needs: /pandas/, windows: /desktop windows/, old: /pcbnew/, leaves: /Select a track/ })) {
      said[id] = await output(alice, TITLES[id], re);
      if (id === "fails") await shot(alice, "fails");
      await close(alice);
    }
    step(
      "Y5 what goes wrong",
      {
        "an error, and where": /division by zero/.test(said.fails) && /before/.test(said.fails) && /fails\.py", line 2, in inner/.test(said.fails) && !/runpy|start\.py/.test(said.fails),
        "a module that isn't here": /needs the Python package pandas/.test(said.needs),
        windows: /PyQt/.test(said.windows),
        "the old interface": /isn't supported here/.test(said.old),
        "a sentence of its own": !/error/i.test(said.leaves),
      },
      { said },
    );
  }

  if (runs("Y6")) {
    const said = await output(alice, TITLES.escapes, /WebSocket[^]*process/);
    const lines = said.split("\n").filter((l) => /GOT OUT|no:/.test(l));
    step("Y6 the box", { "nothing gets out": lines.length === 9 && !/GOT OUT/.test(said) }, { said });
    await close(alice);
  }

  if (runs("Y7")) {
    await pick(alice, TITLES.ever);
    const stop = alice.page.locator(`${PANEL} button`, { hasText: "Stop" });
    await stop.waitFor({ timeout: 60000 }).catch(async (e) => {
      await shot(alice, "ever");
      throw e;
    });
    const slow = await ev(alice, async () => {
      let worst = 0;
      let last = performance.now();
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => requestAnimationFrame(r));
        worst = Math.max(worst, performance.now() - last);
        last = performance.now();
      }
      return worst;
    });
    await stop.click();
    const ended = await until(async () => /Track Tools was stopped/.test(await alice.page.locator(PANEL).first().innerText()), 5000);
    await close(alice);
    const again = await output(alice, TITLES.leaves, /Select a track/);
    step("Y7 without an end", { "the page goes on": slow < 500, "Stop ends it": !!ended, "and it starts again": !!again }, { slow });
    await close(alice);
  }

  if (runs("Y8")) {
    const vera = await open("Vera", { ctx: await viewer(testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" })) });
    await install(vera, zip("kicad-python\nnumpy\nshapely\n"));
    await until(async () => (await row(vera).count()) === 1, 10000);
    await turnOn(vera);
    const s0 = await ev(vera, () => window.sharedcopper.collab.session.serverSeq);
    const said = await output(vera, TITLES.edits, /stopped with an error/);
    step("Y8 who may only view", { "refused in words": /ApiError|KiCad returned error/.test(said), "nothing changed": (await editsSince(vera, s0)) === 0 }, { said: said.slice(0, 600) });
    await vera.page.context().close();
  }

  if (runs("Y9")) {
    const sheet = await open("Alice", { ctx: alice.page.context(), view: "schematic" });
    const said = await output(sheet, "Read Sheet", /variables|error/);
    step("Y9 a schematic", { "it's open": /documents 1/.test(said), "its project": /variables TextVariables/.test(said) }, { said });
    await sheet.page.close();
  }

  if (runs("Y10")) {
    const guide = readFileSync(join(root, "docs/guide/writing-plugins.md"), "utf8").replaceAll("\r", "").split("\n## Python\n")[1];
    const [json, code] = ["json", "python"].map((kind) => guide.split(`\`\`\`${kind}\n`)[1].split("\n```")[0]);
    await install(alice, { name: "report.zip", mimeType: "application/zip", buffer: Buffer.from(zipSync(utf8({ "plugin.json": json, "report.py": code }))) });
    const own = alice.page.locator(".plugins-rows .plugin-row", { hasText: "Track Report" });
    await own.locator("button", { hasText: "Turn on" }).click();
    await until(async () => (await own.locator("[role=switch]").getAttribute("aria-checked")) === "true", 5000);
    await shut(alice);
    const said = await output(alice, "Track Report", /Done/);
    step("Y10 the guide's example", { "it made its file": /tracks\.csv/.test(said) && !/error/.test(said) }, { said });
    await close(alice);
  }

  if (runs("Y16")) {
    const s0 = await alice.page.evaluate(() => window.sharedcopper.collab.session.serverSeq);
    const said = await output(alice, TITLES.files, /moving \d/);
    const file = alice.page.locator(`${PANEL} button`, { hasText: "Save tracks.html" });
    const [download] = await Promise.all([alice.page.waitForEvent("download"), file.click()]);
    const others = await alice.page.locator(`${PANEL} button`, { hasText: /^Save .*(kicad|sym)/ }).count();
    const moving = () => alice.page.evaluate(() => window.sharedcopper.collab.tool.kbd === "move");
    const follows = await until(moving, 5000);
    await close(alice);
    await alice.page.mouse.move(400, 400);
    await alice.page.keyboard.press("Escape");
    const back = await until(async () => !(await moving()), 5000);
    step("Y16 the project's files", {
      "they are there": /there True True False/.test(said) && /kinds .*\.kicad_pcb .*\.kicad_pro .*\.kicad_sch/.test(said) && /in a folder True/.test(said),
      "in KiCad 10's format": /version 2026\d{4}/.test(said),
      "as they are after its edit": /one less -1/.test(said) && (await editsSince(alice, s0)) === 1,
      "with what it wrote": /still mine <p>mine<\/p>/.test(said) && /opened True/.test(said) && readFileSync(await download.path(), "utf8") === "<p>mine</p>",
      "saving, and a copy": /not over it .*exists/i.test(said) && /a copy \['copy\.kicad_pcb', 'copy\.kicad_pro', 'tracks\.html'\] 0/.test(said),
      "only its own can be saved": others === 2,
      "an item for the pointer to move": /moving 1/.test(said) && !!follows && !!back,
    }, { said, others });
  }

  if (runs("Y17")) {
    const saves = () => alice.page.locator(`${PANEL} button`, { hasText: /^Save / }).allInnerTexts();
    const first = await output(alice, TITLES.settings, /written/);
    const made = await until(async () => (await saves()).length && saves(), 5000);
    await close(alice);
    await alice.page.reload();
    await ready(alice);
    const next = await output(alice, TITLES.settings, /written/);
    await close(alice);
    step("Y17 its settings", {
      "none at first": /config folder nothing/.test(first) && /home nothing/.test(first) && /its own folder \{\}/.test(first) && /wx 0 nothing/.test(first),
      "there after a reload": ["config folder", "home", "its own folder"].every((k) => next.includes(`${k} {"µm": 250}`)) && /wx 640 Ω/.test(next),
      "not what can be made again": /cache False/.test(next),
      "only its result is offered": made?.length === 1 && /result\.csv/.test(made[0]),
    }, { first, next, made });
  }

  if (runs("Y18")) {
    const said = await output(alice, TITLES.cli, /all tried/, 120000);
    await close(alice);
    step("Y18 kicad-cli", {
      "is found": /found \/usr\/bin\/kicad-cli True True/.test(said) && /version True/.test(said),
      "Gerbers and drill files": /gerbers 0 \['-Edge_Cuts\.gbr', '-job\.gbrjob', '-top_copper\.gbr'\]/.test(said) && /said 3/.test(said) && /drill True/.test(said),
      "a file where it runs": /where it runs \['[\w-]*\.csv'\]/.test(said),
      "a copy that KiCad saved": /a copy 0 b'%PDF-'/.test(said),
      "not once the design is another": /an old copy 3 .*may be another file, an older copy/.test(said),
      "checks": /checks \('drc', True\) \('erc', True\)/.test(said),
      "the schematic's": /netlist True/.test(said) && /parts .*Reference.*Value/.test(said) && /sheets b'%PDF-' True/.test(said),
      "a rendering": /render 0 b'\\xff\\xd8\\xff'/.test(said),
      "KiCad's word on its options": /option 1 .*no-such-thing/.test(said),
      "what isn't here": /command 1 kicad-cli gerber isn't supported in SharedCopper/.test(said) && /no file 3 /.test(said) && /another 3 .*other\.kicad_pcb doesn't match it/.test(said) && /system 0 127/.test(said),
    }, { said });
  }

  if (runs("Y11") || runs("Y12") || runs("Y13") || runs("Y14") || runs("Y15")) {
    await pick(alice, TITLES.dialog);
    const window_ = (text) => alice.page.locator(PANEL, { hasText: text });
    const tool = window_("Lock the new tracks");
    await tool.waitFor({ timeout: 60000 });
    const field = (of, name) => of.getByRole("textbox", { name, exact: true });
    const press = (of, name) => of.getByRole("button", { name, exact: true }).click();
    const says = (of, re, ms = 5000) => until(async () => re.test(await of.innerText().catch(() => "")), ms);
    const count = () => alice.page.locator(PANEL).count();

    const width = field(tool, "Width");
    const unit = await tool.locator(".pv-field", { has: alice.page.getByRole("textbox", { name: "Width", exact: true }) }).locator(".pv-after").innerText();
    const focus = await width.evaluate((e) => e === document.activeElement);
    await width.fill("0.8x");
    const refused = await says(tool, /The width isn't a number/);
    const off = await tool.getByRole("button", { name: "Apply" }).isDisabled();
    await width.fill("");
    await width.pressSequentially("0.75", { delay: 5 });
    const drawn = await says(tool, /0\.75 mm/);
    await tool.getByRole("switch", { name: "Lock the new tracks" }).click();
    const locked = await until(() => field(tool, "Net").isDisabled(), 5000);
    await tool.getByRole("radio", { name: "Right" }).click();
    await tool.getByRole("switch").evaluate((e) => e.blur());
    await alice.page.mouse.move(5, 5);
    await tool.getByText("Lock the new tracks").hover();
    const tip = await until(() => alice.page.locator(".tooltip", { hasText: "by accident" }).isVisible(), 5000);
    await alice.page.mouse.move(5, 5);
    const roomy = await tool.locator(".plugin-panel-body").evaluate((e) => e.scrollHeight <= e.clientHeight + 1);
    const turn = tool.getByRole("button", { name: "Turn", exact: true });
    const picture = await turn.locator("img").evaluate((e) => e.naturalWidth);
    await turn.click();
    const turned = await says(tool, /Turned/);
    await shot(alice, "wx-dialog");
    step("Y11 a wxPython dialog", {
      "nothing else is there": (await count()) === 1,
      "a unit": unit === "mm",
      "ready to type": focus,
      "what is wrong is said": !!refused && off,
      "typed text stays": (await width.inputValue()) === "0.75" && !(await tool.getByRole("button", { name: "Apply" }).isDisabled()),
      "its drawing follows": !!drawn,
      "what depends on it": !!locked,
      "a tooltip": !!tip,
      "a button with a picture": picture === 2 && (await turn.innerText()).trim() !== "Button" && !!turned,
      "as high as it needs": roomy,
      "its menu": (await tool.getByRole("button", { name: "Layer: F.Cu" }).count()) === 1,
    });

    const drawing = tool.locator(".pv-drawing");
    const box = await drawing.boundingBox();
    const at = (x) => [box.x + (x / 200) * box.width, box.y + box.height / 2];
    await alice.page.mouse.move(...at(100));
    await alice.page.mouse.down();
    await alice.page.mouse.move(...at(120), { steps: 3 });
    await alice.page.mouse.move(...at(160), { steps: 3 });
    const dragged = await says(drawing, /at 160/);
    await alice.page.mouse.up();
    await alice.page.mouse.move(...at(40));
    await sleep(100);
    const stays = /at 160/.test(await drawing.innerText());
    await alice.page.mouse.dblclick(...at(30));
    const twice = await says(drawing, /at 100/);
    await alice.page.mouse.click(...at(30));
    await says(drawing, /at 30/);
    await drawing.press("Enter");
    const middle = await says(drawing, /at 100/);
    step("Y15 what it paints itself", {
      "in its own size": Math.round(box.width) === 200 && Math.round(box.height) === 80,
      "a picture": (await drawing.locator("image").getAttribute("href")).startsWith("data:image/png;base64,"),
      "it's dragged": !!dragged,
      "and let go": stays,
      "a double-click": !!twice,
      "with a key": !!middle,
    }, { box, says: await drawing.innerText() });

    await press(tool, "Net Classes\u2026");
    const classes = window_("Add Row");
    await classes.waitFor();
    const waits = await tool.locator(".plugin-panel-body").evaluate((e) => e.inert);
    const fixed = await field(classes, "Class 1").count();
    await press(classes, "Add Row");
    await field(classes, "Class 3").fill("Fine");
    await field(classes, "Width 3").fill("0.1");
    await sleep(100);
    const kept = await field(classes, "Width 3").evaluate((e) => e === document.activeElement);
    await alice.page.keyboard.press("ArrowUp");
    const above = await until(() => field(classes, "Width 2").evaluate((e) => e === document.activeElement), 5000);
    await classes.getByRole("switch", { name: "Use 2" }).click();
    await shot(alice, "wx-grid");
    await press(classes, "OK");
    const got = await says(tool, /Default 0\.2 1; Power 0\.5 1; Fine 0\.1/);
    step("Y12 a dialog over it", { "the other waits": waits, "a cell to read only": fixed === 0, "a field keeps the focus": kept, "arrow keys go from row to row": !!above, "all of it arrived": !!got, "the other goes on": !(await tool.locator(".plugin-panel-body").evaluate((e) => e.inert)) });

    await press(tool, "Slow Work");
    const moves = await says(window_("Working"), /Step [1-4] of 5/);
    const done = await says(tool, /Done in another thread/);
    const saved = alice.page.waitForEvent("download", { timeout: 10000 });
    await press(tool, "Save Report\u2026");
    const asks = window_("File name");
    const name = await field(asks, "File name").inputValue();
    await press(asks, "Save");
    const file = await saved;
    const holds = readFileSync(await file.path(), "utf8");
    await press(tool, "Fail");
    const wrong = window_("this button is broken");
    await wrong.waitFor({ timeout: 5000 });
    const trace = await wrong.innerText();
    await shot(alice, "wx-fails");
    await wrong.locator("header button").last().click();
    step(
      "Y13 a thread, a file, and a failure",
      { "it moves": !!moves, "it ends": !!done, "a file, under its name": name === "tracks.csv" && file.suggestedFilename() === "tracks.csv", "with what is in it": /^tracks\n\d+\n$/.test(holds), "where it failed": /windows\.py|dialog\.py/.test(trace) && !/site-packages/.test(trace), "the window stays": /Saved/.test(await tool.innerText()) },
      { trace, holds },
    );

    await width.press("Enter");
    const question = window_("Change 3 tracks to 0.75 mm on F.Cu?");
    await question.waitFor({ timeout: 5000 });
    await alice.page.keyboard.press("Escape");
    const back = await until(async () => (await count()) === 1 && !(await tool.locator(".plugin-panel-body").evaluate((e) => e.inert)), 5000);
    await width.press("Enter");
    await question.waitFor({ timeout: 5000 });
    await alice.page.keyboard.press("Enter");
    const over = await until(async () => !(await count()), 5000);
    // (Closed with its X, a dialog is cancelled)
    await pick(alice, TITLES.dialog);
    await tool.waitFor({ timeout: 60000 });
    await tool.locator("header button").last().click();
    const gone = await until(async () => !(await count()), 5000);
    step("Y14 a question", { "Esc is no": !!back, "Enter is yes, and the program ends": !!over, "again, and closed": !!gone });
  }

  await sleep(100);
  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
