// SPDX-License-Identifier: AGPL-3.0-or-later
// Export Image on a library's page (app/src/library/part-image.ts) with the document server (data dir) and a headless page:
// the symbol or footprint shown as a file, or on the clipboard. The project is KiCad's complex_hierarchy demo, which has a
// footprint library, with a symbol library of the test's added.
//   S1  a symbol as SVG and PNG: the unit shown, at the same shape, its name safe for a file; the PNG on white
//   S2  Copy Image: the same picture on the clipboard
//   F1  a footprint as SVG at its real size in mm, with its layers, and as PNG
//
//   node part-image.mjs (the arguments of library-editor.mjs) [--only <regex>]
import { copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { action, allowClipboard, context, crashed, createProject, engine, ev, finish, openLibrary, out, pageErrors, pick, runs, site, status, step, until } from "./library-harness.mjs";

const LIBRARY = "libs/Parts.kicad_sym";
const FOOTPRINTS = "complex_hierarchy.pretty";
const effects = "(effects (font (size 1.27 1.27)))";
const pin = (number, name, y) => `(pin passive line (at -7.62 ${y} 0) (length 2.54) (name "${name}" ${effects}) (number "${number}" ${effects}))`;
const unit = (n, half) => `(symbol "Gate{slash}2_${n}_1" (rectangle (start -5.08 ${half}) (end 5.08 -${half}) (stroke (width 0.254) (type default)) (fill (type background))) ${pin(n, "A", 0)})`;
const property = (name, value, hide) => `(property "${name}" "${value}" (at 0 0 0) (effects (font (size 1.27 1.27))${hide ? " (hide yes)" : ""}))`;
const HERE = `(kicad_symbol_lib (version 20241209) (generator "kicad_symbol_editor") (generator_version "9.0")
  (symbol "Gate{slash}2" (exclude_from_sim no) (in_bom yes) (on_board yes)
    ${property("Reference", "U")} ${property("Value", "Gate")} ${["Footprint", "Datasheet", "Description"].map((f) => property(f, "", true)).join(" ")}
    ${unit(1, 2.54)} ${unit(2, 20.32)})
)\n`;
const TABLE = `(sym_lib_table (version 7)\n  (lib (name "Parts") (type "KiCad") (uri "\${KIPRJMOD}/${LIBRARY}") (options "") (descr ""))\n)\n`;

/** Export Image's entry @a id, and the file the browser saved: its name and bytes. */
async function exported(p, id) {
  await action(p, "Export Image…");
  const [download] = await Promise.all([p.page.waitForEvent("download"), p.page.click(`.popup-menu [data-id="${id}"]`)]);
  const name = download.suggestedFilename();
  await copyFile(await download.path(), join(out, name));
  return { name, bytes: await readFile(join(out, name)) };
}
/** What a PNG shows: its size, the color of its corner, and how much of it isn't that color. */
const look = (p, base64) =>
  ev(
    p,
    async (b64) => {
      const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d");
      ctx.drawImage(bmp, 0, 0);
      const d = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
      let drawn = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2]) drawn++;
      return { width: bmp.width, height: bmp.height, corner: [...d.slice(0, 4)].join(), drawn: drawn / (d.length / 4) };
    },
    base64,
  );
/** An SVG's size in mm. */
const sizeOf = (svg) => ["width", "height"].map((k) => Number(svg.match(new RegExp(`<svg[^>]*\\s${k}="([\\d.]+)mm"`))?.[1]));
const alike = ({ width, height }, [w, h]) => Math.max(width, height) === 1600 && Math.abs(width / height - w / h) < 0.02;

try {
  await createProject(LIBRARY, { [LIBRARY]: HERE, "sym-lib-table": TABLE }, "sharedcopper.symlibdoc.v1");
  site.libraryUrl = `${site.projectUrl}/-/symbols/${LIBRARY}`;
  const ctx = await context("Alice");
  if (engine === "chromium") await allowClipboard(ctx);
  const alice = await openLibrary("Alice", { ctx });
  await pick(alice, "Gate/2");

  if (runs("S1")) {
    const first = await exported(alice, "svg");
    await alice.page.getByRole("radiogroup", { name: "Unit" }).getByRole("radio").nth(1).click();
    await until(() => ev(alice, () => window.sharedcopperLibrary.editor.d.kind.drawing === "2/1"), 8000);
    const svg = await exported(alice, "svg");
    const said = await status(alice);
    const png = await exported(alice, "png");
    const sizes = [sizeOf(first.bytes.toString()), sizeOf(svg.bytes.toString())];
    const seen = await look(alice, png.bytes.toString("base64"));
    await action(alice, "Export Image…");
    await alice.page.screenshot({ path: join(out, "symbol.png") });
    await alice.page.keyboard.press("Escape");
    step("S1 the unit shown, as SVG and PNG", {
      "a file's name": /^Gate_2 .+\.svg$/.test(first.name) && svg.name !== first.name && png.name === svg.name.replace(/svg$/, "png"),
      "the unit shown": sizes[1][1] > sizes[0][1] + 25, "the same shape": alike(seen, sizes[1]), "on white": seen.corner === "255,255,255,255",
      drawn: seen.drawn > 0.05, said: said === "Saved Gate/2 as SVG.",
    }, { names: [first.name, svg.name, png.name], sizes, seen, said });
  }

  // (Only Chromium lets a test read the clipboard)
  if (runs("S2") && engine === "chromium") {
    await action(alice, "Export Image…");
    await alice.page.click('.popup-menu [data-id="copy"]');
    await until(async () => /^(Copied|Couldn't)/.test(await status(alice)), 10000);
    const said = await status(alice);
    const base64 = await ev(alice, async () => {
      const [item] = await navigator.clipboard.read();
      const bytes = new Uint8Array(await (await item.getType("image/png")).arrayBuffer());
      let s = "";
      for (const b of bytes) s += String.fromCharCode(b);
      return btoa(s);
    });
    const seen = await look(alice, base64);
    step("S2 the picture on the clipboard", { said: said === "Copied an image of Gate/2.", picture: Math.max(seen.width, seen.height) === 1600 && seen.drawn > 0.05 }, { said, seen });
  }

  if (runs("F1")) {
    const p = await openLibrary("Alice", { ctx, url: `${site.projectUrl}/-/footprints/${FOOTPRINTS}` });
    const name = await ev(p, () => window.sharedcopperLibrary.editor.rows[0].name);
    await pick(p, name);
    const svg = await exported(p, "svg");
    const png = await exported(p, "png");
    const text = svg.bytes.toString();
    const [w, h] = sizeOf(text);
    const box = await ev(p, async (n) => (await window.sharedcopperLibrary.client.request("sharedcopper.libdoc.v1.Picture", { name: n, unit: 1, bodyStyle: 1 })).picture.bbox, name);
    const margin = Math.max(box[2], box[3]) * 0.1;
    const seen = await look(p, png.bytes.toString("base64"));
    await p.page.screenshot({ path: join(out, "footprint.png") });
    step("F1 a footprint at its real size", {
      size: Math.abs(w - (box[2] + margin) / 1e6) < 0.01 && Math.abs(h - (box[3] + margin) / 1e6) < 0.01, layers: (text.match(/<path /g) ?? []).length >= 3,
      "the same shape": alike(seen, [w, h]), "on white": seen.corner === "255,255,255,255", drawn: seen.drawn > 0.02,
    }, { name, size: [w, h], box, seen });
  }
  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
