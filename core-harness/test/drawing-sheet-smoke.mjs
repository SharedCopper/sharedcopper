// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of a drawing sheet as a document (core-harness/src/wks_document.cpp) under Node: every sheet KiCad
// ships reads, writes, and reads again as it was; edits are shared through a server copy, two at once merge by property,
// and every copy saves the same bytes; a file changed outside keeps its items' ids; and what the editor draws has KiCad's
// repeats, variables, and pages.
//
//   node drawing-sheet-smoke.mjs <kicad-web-core.mjs> <folder of .kicad_wks files>

import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const [modulePath, sheetDir] = process.argv.slice(2);
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, "MaximumThreads=8\n");
}
core.init("{}");

const J = JSON.parse;
const checks = [];
const check = (name, ok, extra) => {
  checks.push(!!ok);
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(extra ?? {}).slice(0, 900)}`}`);
};

const NAME = "sheet.kicad_wks";
const fromText = (text) => core.wksLoad(JSON.stringify({ files: { [NAME]: text } }));
const exported = (h) => J(core.wksExport(h)).files[NAME];
const states = (h) => {
  const save = J(core.wksSave(h));
  return JSON.stringify([save.setup, save.items.map((i) => i.state).sort((a, b) => a.order - b.order)]);
};
const decode = (state) => J(Buffer.from(state, "base64").toString("utf8"));
const stateOf = (h, kiid) => {
  const r = J(core.wksStateOf(h, kiid));
  return r && decode(r.state);
};
const page = (extra = {}) => ({ page: { paper: { type: "A4", portrait: false }, title_block: { title: "Widget", rev: "B" } }, pageNumber: "1", pageCount: 3, firstPage: true, fileName: "widget.kicad_sch", ...extra });
const draw = (h, extra) => J(core.wksDraw(h, JSON.stringify(page(extra))));

// ---- Every sheet: read, written, read again
const files = readdirSync(sheetDir, { recursive: true }).map(String).filter((f) => f.endsWith(".kicad_wks"));
check("there are drawing sheets to read", files.length > 5, files);
for (const file of files) {
  const h = fromText(readFileSync(join(sheetDir, file), "utf8"));
  if (!h) {
    check(`${basename(file)}: opens`, false, core.wksError());
    continue;
  }
  const again = fromText(exported(h)), saved = core.wksLoad(core.wksSave(h));
  // (KiCad leaves out an item's line width that is the sheet's own: a line that says it reads back as the default)
  const same = states(again) === states(h) || exported(again) === exported(h);
  const drawn = draw(h), count = J(core.wksItems(h)).length - 1;
  check(`${basename(file)}: ${count} items, written and read again`, same && core.wksSave(saved) === core.wksSave(h) && exported(saved) === exported(h));
  check(`${basename(file)}: drawn`, drawn.ok && drawn.items.length === count && drawn.items.every((i) => i.copies.length > 0), drawn.error ?? drawn.items.filter((i) => !i.copies.length));
  for (const x of [h, again, saved]) core.wksFree(x);
}

check("a file that isn't one is refused, with KiCad's reason", fromText("(kicad_sch (version 20250114))") === 0 && core.wksError().length > 0, core.wksError());
check("one a newer KiCad wrote is refused", fromText('(kicad_wks (version 29991231) (generator "x") (generator_version "99.0") (setup (linewidth 0.1)))') === 0 && /version|newer/i.test(core.wksError()), core.wksError());

// ---- Edits, shared
const START = `(kicad_wks (version 20231118) (generator "pl_editor") (generator_version "9.0")
  (setup (textsize 1.5 1.5) (linewidth 0.15) (textlinewidth 0.15) (left_margin 10) (right_margin 10) (top_margin 10) (bottom_margin 10))
  (rect (name "") (start 0 0 ltcorner) (end 0 0))
  (line (name "") (start 50 2 ltcorner) (end 50 0 ltcorner) (repeat 30) (incrx 50))
  (tbtext "1" (name "") (pos 25 1 ltcorner) (font (size 1.3 1.3)) (repeat 100) (incrx 50))
  (tbtext "Title: \${TITLE}" (name "") (pos 100 10) (font (size 2 2) bold italic (color 200 30 30 0.5)) (maxlen 60))
  (tbtext "\${COMPANY} \${LAB}" (name "") (pos 100 20) (option page1only))
  (tbtext "\${#}/\${##}" (name "") (pos 100 30) (option notonpage1)))`;
const S = fromText(START);
const A = core.wksLoad(core.wksSave(S)), B = core.wksLoad(core.wksSave(S));
const apply = (h, ops, capture = false) => J(core.wksApply(h, JSON.stringify(ops), capture));
const converge = (name) => check(`${name}: every copy saves the same`, new Set([S, A, B].map((h) => core.wksSave(h))).size === 1);
/** What the server makes of a client's edit (server/src/session.ts plan()), @a merge: others changed the items since. */
const planned = (ops, merge = false) => ops.map((o) =>
  o.kind === "remove" ? { kind: "remove", kiid: o.kiid }
  : o.kind === "add" ? { kind: "add", kiid: o.kiid, state: o.after }
  : merge && o.complete ? { kind: "props", kiid: o.kiid, state: o.after, props: o.props }
  : { kind: "modify", kiid: o.kiid, state: o.after });
const setTo = (h, ops) => apply(h, ops.flatMap((o) => {
  const has = core.wksStateOf(h, o.kiid) !== "null";
  if (o.kind === "remove") return has ? [{ kind: "remove", kiid: o.kiid }] : [];
  return [{ kind: has ? "modify" : "add", kiid: o.kiid, state: o.after }];
}));
const edit = (h, e) => J(core.wksEdit(h, JSON.stringify({ op: "edit", ...e })));
function share(name, r, merge = false) {
  check(`${name}: ok`, r.ok, r);
  if (!r.ok) return r;
  const s = apply(S, planned(r.ops, merge), true);
  check(`${name}: the server takes it`, s.ok, s);
  if (s.ok) check(`${name}: so does everyone`, [A, B].every((h) => setTo(h, s.ops).ok));
  converge(name);
  return r;
}
const kiids = J(core.wksItems(S)).map((i) => i.kiid);
const [, rect, line, , title] = kiids;

const moved = share("a line moves", edit(A, { set: { [line]: { start: { x: 60 }, stepX: 40 } } }));
check("only what changed is in its op", moved.ops.length === 1 && moved.ops[0].complete && moved.ops[0].props.join() === "start,stepX" && stateOf(S, line).start.y === 2, moved.ops[0]?.props);

// Two people, one item, two properties, at once
const a = edit(A, { set: { [title]: { text: "Name: ${TITLE}" } } }), b = edit(B, { set: { [title]: { start: { x: 80, y: 12, corner: "rb" } } } });
const first = apply(S, planned(a.ops), true), second = apply(S, planned(b.ops, true), true);
for (const h of [A, B]) check("both edits reach everyone", setTo(h, first.ops).ok && setTo(h, second.ops).ok);
converge("two edits of one text at once");
check("neither is lost", stateOf(S, title).text === "Name: ${TITLE}" && stateOf(S, title).start.x === 80, stateOf(S, title));

const setup = share("margins and defaults", edit(A, { set: { "sheet-setup": { left: 20, textWidth: 2 } } }));
check("they are one item's properties", setup.ops[0].kiid === "sheet-setup" && setup.ops[0].props.join() === "left,textWidth", setup.ops);

const made = share("a line, a text, and a rectangle", edit(A, {
  add: [
    { type: "line", start: { x: 10, y: 10, corner: "lt" }, end: { x: 40, y: 10, corner: "lt" } },
    { type: "text", text: "Checked by", start: { x: 40, y: 5 } },
    { type: "rect", start: { x: 40, y: 0 }, end: { x: 0, y: 20 }, lineWidth: 0.3 },
  ],
}));
check("new items go on top, in their order", made.kiids.length === 3 && made.kiids.map((k) => stateOf(S, k).order).join() === "6,7,8", made.kiids.map((k) => stateOf(S, k)));
const gone = share("one goes", edit(B, { remove: [made.kiids[1]] }));
share("and comes back where it was", apply(A, [{ kind: "add", kiid: made.kiids[1], state: gone.ops[0].before }], true));

// ---- What is refused, whole
const before = core.wksSave(A);
const refused = edit(A, { set: { [title]: { height: 300 }, [line]: { stepX: 1 } } });
check("a text height KiCad doesn't take is refused, and says which", !refused.ok && refused.invalid === "/height" && /between 0 and 100 mm/.test(refused.error), refused);
check("so is one no page has", !edit(A, { set: { [title]: { h: "middle" } } }).ok);
check("so is an image that isn't one", !edit(A, { add: [{ type: "bitmap", data: "AAAA" }] }).ok);
check("so is an op on what isn't there", !apply(A, [{ kind: "remove", kiid: rect }, { kind: "remove", kiid: "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f" }]).ok);
check("the settings can't be deleted", !apply(A, [{ kind: "remove", kiid: "sheet-setup" }]).ok);
check("none of it changed anything", core.wksSave(A) === before);

// ---- An image
/** A 2 by 3 pixel PNG. */
const PNG = (() => {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(8);
    out.writeUInt32BE(data.length, 0);
    out.writeUInt32BE(crc32(body), 4);
    return Buffer.concat([out.subarray(0, 4), body, out.subarray(4)]);
  };
  const head = Buffer.from([0, 0, 0, 2, 0, 0, 0, 3, 8, 2, 0, 0, 0]);
  const rows = Buffer.concat([1, 2, 3].map((v) => Buffer.from([0, 80 * v, 0, 0, 0, 80 * v, 0])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]).toString("base64");
})();
const pictured = edit(A, { add: [{ type: "bitmap", data: PNG, start: { x: 50, y: 50 } }] });
if (!pictured.ok) check("an image", false, pictured);
else {
  share("an image", pictured);
  const seen = draw(A, { only: [pictured.kiids[0]] });
  const image = seen.items[0];
  check("its size and file come with the drawing, once", image.image.width === 2 && image.image.height === 3 && seen.images[image.image.key]?.type === "image/png" && !("data" in image.state), image);
  check("not again when the page has it", Object.keys(draw(A, { only: [pictured.kiids[0]], known: [image.image.key] }).images).length === 0);
  const [, , w, tall] = image.copies[0].box;
  check("its box is its size at its resolution", Math.abs(w - (2 / image.image.ppi) * 25.4) < 0.01 && Math.abs(tall - (3 / image.image.ppi) * 25.4) < 0.01, image.copies[0]);
}

// ---- What is drawn
const at = (r, kiid) => r.items.find((i) => i.kiid === kiid);
const preview = draw(S), raw = draw(S, { edit: true });
check("repeats stop at the page's edge", at(preview, line).copies.length === 6, at(preview, line).copies.length);
check("a border's margins are the sheet's", at(preview, rect).copies[0].x === 20 && Math.abs(at(preview, rect).copies[0].box[2] - (297 - 30)) < 0.2, at(preview, rect).copies[0]);
check("variables are the page's, or as they are written", at(preview, title).copies[0].paths[0].d !== at(raw, title).copies[0].paths[0].d);
check("a text's own color", at(preview, title).copies[0].paths[0].color === "rgba(200, 30, 30, 0.5)", at(preview, title).copies[0].paths[0].color);
check("a text that must fit is no wider", at(draw(S, { page: { paper: { type: "A4", portrait: false }, title_block: { title: "A very long title that goes on and on and on" } } }), title).copies[0].box[2] < 62);
check("each page has its own items", at(preview, kiids[5]).shown && !at(preview, kiids[6]).shown && !at(draw(S, { firstPage: false }), kiids[5]).shown);
check("the project's text variables are known", at(draw(S, { vars: { LAB: "Bench 4" } }), kiids[5]).copies[0].paths[0].d !== at(preview, kiids[5]).copies[0].paths[0].d);
const ghost = draw(S, { set: { [line]: { start: { y: 30 } } }, add: [{ type: "text", text: "new" }], only: [line] });
check("a preview changes nothing", at(ghost, line).copies[0].y === 40 && ghost.items.some((i) => i.kiid === "new-0") && stateOf(S, line).start.y === 2, ghost.items.map((i) => i.kiid));

// ---- KiCad's clipboard
const copied = J(core.wksEdit(A, JSON.stringify({ op: "copy", kiids: [title, line] })));
const read = J(core.wksEdit(B, JSON.stringify({ op: "read", text: copied.text })));
check("copied items read back, as KiCad writes them", /^\(kicad_wks/.test(copied.text) && read.items?.length === 2 && read.items.some((i) => i.text === "Name: ${TITLE}" && i.bold && i.italic), copied.text);
share("pasted", edit(B, { add: read.items }));
check("text that isn't a drawing sheet's isn't pasted", !J(core.wksEdit(B, JSON.stringify({ op: "read", text: "hello" }))).ok);

// ---- The file changed outside
const outside = exported(S).replace("Checked by", "Approved by").replace(/\n\)\s*$/, '\n\t(tbtext "Stamp" (name "") (pos 5 5))\n)\n');
const like = core.wksLoadLike(S, JSON.stringify({ files: { [NAME]: outside } }));
const was = new Map(J(core.wksSave(S)).items.map((i) => [i.kiid, i.state])), now = J(core.wksSave(like)).items;
check("its items keep their ids", like > 0 && now.length === was.size + 1 && now.filter((i) => was.has(i.kiid)).length === was.size, core.wksError());
check("only what changed did", now.filter((i) => was.has(i.kiid) && JSON.stringify(was.get(i.kiid)) !== JSON.stringify(i.state)).length === 1);
check("and it is written as it was read", exported(like) === exported(fromText(outside)));

const choices = J(core.wksChoices());
check("page sizes, variables, and KiCad's defaults to choose from", choices.papers.some((p) => p.type === "A4") && choices.vars.includes("TITLE") && choices.defaults.textWidth === 1.5 && choices.defaults.left === 10, choices.defaults);

console.error(`${checks.filter(Boolean).length} of ${checks.length} checks passed`);
process.exit(checks.every(Boolean) ? 0 : 1);
