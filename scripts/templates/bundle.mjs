// SPDX-License-Identifier: AGPL-3.0-or-later
// Bundle KiCad's official project templates (a kicad-templates release) for the SharedCopper server
// (server/src/templates.ts): one JSON file per template with its files, the picture its page shows, and an index with
// each template's title, description, and credits, from its page (meta/info.html).
//
//   node bundle.mjs <kicad-templates source dir> <out dir> <version>
// Output: <out>/<version>/{index.json, LICENSE.md, projects/<Template>.json, images/<Template>.png}
//
// The templates are CC-BY-SA 4.0 with an exception for designs that use them (LICENSE.md in the release).
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [src, outRoot, version] = process.argv.slice(2);
if (!src || !outRoot || !version) throw new Error("usage: bundle.mjs <src> <out> <version>");
const out = join(outRoot, version);
for (const d of ["projects", "images"]) mkdirSync(join(out, d), { recursive: true });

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

const index = {
  version,
  source: `https://gitlab.com/kicad/libraries/kicad-templates/-/tree/${version}`,
  license: "CC-BY-SA-4.0 with the KiCad libraries exception (see LICENSE.md)",
  templates,
};
writeFileSync(join(out, "index.json"), JSON.stringify(index));
copyFileSync(join(src, "LICENSE.md"), join(out, "LICENSE.md"));
console.log(JSON.stringify({ version, templates: templates.length, bundleBytes: bytes }));
