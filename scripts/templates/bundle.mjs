// SPDX-License-Identifier: AGPL-3.0-or-later
// Bundle KiCad's official project templates (a kicad-templates release) for the SharedCopper server
// (server/src/templates.ts): one JSON file per template with its files, the picture its page shows, and an index with
// each template's title, description, and credits, from its page (meta/info.html). And its drawing sheets, which Page
// Settings offers: the files, and in the index what each is for, from its name.
//
//   node bundle.mjs <kicad-templates source dir> <out dir> <version>
// Output: <out>/<version>/{index.json, LICENSE.md, projects/<Template>.json, images/<Template>.png,
//         sheets/<name>.kicad_wks}
//
// The templates are CC-BY-SA 4.0 with an exception for designs that use them (LICENSE.md in the release).
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const [src, outRoot, version] = process.argv.slice(2);
if (!src || !outRoot || !version) throw new Error("usage: bundle.mjs <src> <out> <version>");
const out = join(outRoot, version);
for (const d of ["projects", "images", "sheets"]) mkdirSync(join(out, d), { recursive: true });

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", trade: "™", reg: "®", copy: "©", deg: "°", micro: "µ" };
/** The text of some HTML, on one line. */
const text = (html) =>
  html
    .replace(/<[^>]*>/g, "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&(\w+);/g, (m, name) => ENTITIES[name] ?? m)
    .replace(/\s+/g, " ")
    .trim();

/** The files under @a dir, by path, without what KiCad leaves behind (PROJECT_TEMPLATE::GetFileList()). */
function filesOf(dir, prefix = "") {
  const files = {};
  for (const e of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const path = prefix + e.name;
    if (e.isDirectory()) {
      if (path !== "meta" && e.name !== ".git" && !e.name.endsWith("-backups")) Object.assign(files, filesOf(dir, `${path}/`));
    } else if (!e.name.includes("fp-info-cache") && !e.name.startsWith("~")) {
      files[path] = readFileSync(join(dir, path)).toString("base64");
    }
  }
  return files;
}

const templates = [];
let bytes = 0;
for (const id of readdirSync(join(src, "Projects")).sort()) {
  const dir = join(src, "Projects", id);
  const page = join(dir, "meta", "info.html");
  if (!existsSync(page)) throw new Error(`${id} has no meta/info.html`);
  const html = readFileSync(page, "utf8").replace(/<!--[\s\S]*?-->/g, "");
  const title = text(/<title>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "") || id;
  const lines = html
    .replace(/[\s\S]*<body[^>]*>/i, "")
    .split(/<\/?(?:p|h\d|br|li|ul|ol|div|table|tr)\b[^>]*>/i)
    .map(text)
    .filter(Boolean);
  const credits = lines.filter((l) => /^(\(c\)|©|copyright\b)/i.test(l)).map((l) => l.replace(/^\(c\)/i, "©"));
  // (what it is: the first sentence-long line that isn't a heading)
  const description = lines.find((l) => l.length > 40 && /[.!:]$/.test(l) && !/^(\(c\)|©|note\b)/i.test(l)) ?? "";
  const pictures = [...html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)].map((m) => m[1]).filter((f) => existsSync(join(dir, "meta", f)) && /\.png$/i.test(f));
  const picture = pictures.find((f) => /brd|board/i.test(f)) ?? pictures[0];
  const image = picture ? `${id}.png` : null;
  if (picture) copyFileSync(join(dir, "meta", picture), join(out, "images", image));
  const files = filesOf(dir);
  const pro = Object.keys(files).filter((f) => /^[^/]+\.kicad_pro$/.test(f));
  if (pro.length !== 1) throw new Error(`${id} has ${pro.length} project files, not one`);
  const json = JSON.stringify({ id, version, files });
  bytes += json.length;
  writeFileSync(join(out, "projects", `${id}.json`), json);
  templates.push({ id, title, description, credits, image });
}
// Two with one title are told apart by what differs in their names (TI LaunchPad BoosterPack: 20pin, 40pin)
for (const t of templates) {
  const twins = templates.filter((o) => o.title === t.title);
  if (twins.length > 1) t.suffix = t.id.slice(t.id.lastIndexOf("-") + 1);
}
for (const t of templates) {
  if (t.suffix) t.title += ` (${t.suffix.replace(/(\d)([a-z])/i, "$1-$2")})`;
  delete t.suffix;
}
templates.sort((a, b) => a.title.localeCompare(b.title, "en"));

/** The .kicad_wks files under @a dir. */
const sheetsIn = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sheetsIn(join(dir, e.name)) : /\.kicad_wks$/i.test(e.name) ? [join(dir, e.name)] : []));
const LANGUAGES = { EN: "English", DE: "German", GR: "Greek" };
const OTHERS = {
  gost_landscape: { title: "GOST, landscape", group: null },
  gost_portrait: { title: "GOST, portrait", group: null },
  pagelayout_logo: { title: "Default with the KiCad logo", group: null },
};
const sheets = [];
for (const path of sheetsIn(join(src, "Worksheets"))) {
  const file = basename(path);
  const name = file.replace(/\.kicad_wks$/i, "");
  // (the default one is built in)
  if (name === "pagelayout_default") continue;
  const iso = /^(A\d)(-portrait)?_ISO5457-1999_ISO7200-2004(-compact)?(_ASMEY1435-2014)?_([A-Z]{2})$/.exec(name);
  const known = OTHERS[name] ?? (iso && LANGUAGES[iso[5]] ? { title: isoTitle(iso), group: `ISO 7200, ${LANGUAGES[iso[5]]}`, paper: { type: iso[1], portrait: !!iso[2] } } : null);
  if (!known) throw new Error(`Worksheets/${file}: a new kind of drawing sheet: give it a title here`);
  if (sheets.some((s) => s.file === file)) throw new Error(`two drawing sheets are named ${file}`);
  copyFileSync(path, join(out, "sheets", file));
  sheets.push({ file, ...known });
}
function isoTitle([, size, portrait, compact, revisions]) {
  return [`${size}${portrait ? " portrait" : ""}`, compact && "compact", revisions && "with a revision table"].filter(Boolean).join(", ");
}
sheets.sort((a, b) => (a.group ?? "").localeCompare(b.group ?? "", "en") || a.title.localeCompare(b.title, "en"));

const index = {
  version,
  source: `https://gitlab.com/kicad/libraries/kicad-templates/-/tree/${version}`,
  license: "CC-BY-SA-4.0 with the KiCad libraries exception (see LICENSE.md)",
  templates,
  sheets,
};
writeFileSync(join(out, "index.json"), JSON.stringify(index));
copyFileSync(join(src, "LICENSE.md"), join(out, "LICENSE.md"));
console.log(JSON.stringify({ version, templates: templates.length, sheets: sheets.length, bundleBytes: bytes }));
