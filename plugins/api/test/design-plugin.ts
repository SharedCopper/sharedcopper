// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The plugin of app/test/plugin-design.mjs: each of its actions does something to the design, and its panel then says what came of it.

import { plugin, text, type App, type Panel } from "@sharedcopper/plugin";
import { at, board, BoardLayer, distance, Footprint, is, make, point, Refused, request, schematic, SchematicText, Symbol, Track, Via, Zone, type Board, type Finding, type Layer } from "@sharedcopper/plugin/design";
import { DrcSeverity, InjectDrcErrorResponseSchema, InjectDrcErrorSchema } from "../src/messages/board/board_commands_pb";
import { GetVersionResponseSchema, GetVersionSchema } from "../src/messages/common/commands/base_commands_pb";
import { SaveDocumentSchema } from "../src/messages/common/commands/project_commands_pb";
import { EmptySchema } from "@bufbuild/protobuf/wkt";

let panel: Panel | null = null;
let said = "";
let runs = 0;

/** An action: what @a does gives, or why it was refused, is in the panel. */
const action = (name: string, does: () => Promise<object>) => async (app: App) => {
  panel ??= app.panel("said", "Said", () => [text(said)], { onClose: () => (panel = null) });
  let r: object;
  try {
    r = await does();
  } catch (e) {
    r = { error: (e as Error).message, code: (e as Refused).code };
  }
  said = JSON.stringify({ name, run: ++runs, ...r }, (_, v) => (typeof v === "bigint" ? Number(v) : v));
  panel?.update();
};

const mm = (v: number) => Math.round(v * 1e6);
const track = (n: number, width = 0.25) => make(Track, { start: point(mm(n), mm(300)), end: point(mm(n), mm(310)), width: distance(mm(width)), layer: BoardLayer.BL_F_Cu });
const theBoard = async (): Promise<Board> => {
  const b = await board();
  if (!b) throw new Error("no board");
  return b;
};
const count = async () => (await (await theBoard()).items(Track)).length;
const id = (item: { id?: { value: string } }) => item.id!.value;

/** A field over the board, 20 mm by 10 mm, and a mark on it. */
const heat = (x: number, y: number, to: number) => ({
  scale: { from: 20, to, unit: "°C" },
  shapes: [
    { field: { at: [mm(x), mm(y)] as [number, number], step: [mm(5), mm(5)] as [number, number], columns: 5, values: Array.from({ length: 15 }, (_, i) => (i === 14 ? null : 20 + ((to - 20) * i) / 13)) } },
    { path: [[mm(x), mm(y)], [mm(x + 20), mm(y + 10)]] as [number, number][], width: mm(0.5), tone: "accent" as const },
    { circle: [mm(x + 10), mm(y + 5), mm(2)] as [number, number, number], fill: true, tone: "error" as const },
    { text: "Hot", at: [mm(x + 10), mm(y + 5)] as [number, number] },
  ],
});
let drawn: Layer | null = null;
let changes = 0;
let removed = 0;
let checked = 0;

/** What the last action made. */
let made: string[] = [];
let end: (how: "commit" | "drop") => void = () => {};
let open: Promise<unknown> = Promise.resolve();

plugin({
  read: action("read", async () => {
    const [b, s] = [await board(), await schematic()];
    const { version } = await request(GetVersionSchema, {}, GetVersionResponseSchema);
    const footprints = (await b?.items(Footprint)) ?? [];
    const sheets = await s?.sheets();
    return {
      major: version?.major,
      board: b?.document.identifier.value,
      footprints: footprints.length,
      tracks: b && (await b.items(Track)).length,
      mixed: b && (await b.items(Track, Via, Zone)).filter((i) => is(i, Track)).length,
      nets: (await b?.nets())?.length,
      onNet: b && (await b.netItems("GND")).length,
      sheets: sheets?.length,
      symbols: s && (await s.items(Symbol)).length,
      schematicNets: (await s?.nets())?.length,
      nothing: (await b?.find(["00000000-0000-4000-8000-000000000001"]))?.length,
    };
  }),
  select: action("select", async () => {
    const b = await theBoard();
    const two = (await b.items(Footprint)).slice(0, 2);
    await b.select(two);
    return { wanted: two.map(id), got: (await b.selection()).map((i) => id(i as { id?: { value: string } })) };
  }),
  selection: action("selection", async () => ({ got: (await (await theBoard()).selection()).map((i) => id(i as { id?: { value: string } })) })),
  /** One edit of several requests: two tracks are left of three, one of them with another width. */
  edit: action("edit", async () => {
    const b = await theBoard();
    const before = await count();
    let within = 0;
    await b.edit("Three tracks", async () => {
      const [x, y, z] = await b.create([track(1), track(2), track(3)]);
      await b.update([{ ...x, width: distance(mm(0.5)) }]);
      await b.remove([z]);
      made = [id(x), id(y)];
      within = await count();
    });
    const now = await b.find(made);
    return { made, before, within, after: await count(), width: now.flatMap((t) => (is(t, Track) ? [t.width?.valueNm] : [])) };
  }),
  fails: action("fails", async () => {
    const b = await theBoard();
    const before = await count();
    const why = await b
      .edit("Fails", async () => {
        await b.create([track(1)]);
        throw new Error("changed its mind");
      })
      .catch((e: Error) => e.message);
    return { why, before, after: await count() };
  }),
  /** An edit that is open until "commit" or "drop": the tracks of the last one get another width, and there is one more. */
  begin: action("begin", async () => {
    const b = await theBoard();
    const ends = new Promise<"commit" | "drop">((resolve) => (end = resolve));
    let ready = () => {};
    const written = new Promise<void>((resolve) => (ready = resolve));
    open = b.edit("Waits", async () => {
      const tracks = (await b.find(made)).filter((i) => is(i, Track));
      await b.update(tracks.map((t) => ({ ...t, width: distance(mm(0.8)) })));
      await b.create([track(5)]);
      ready();
      if ((await ends) === "drop") throw new Error("dropped");
    });
    open.catch(() => {});
    await written;
    return { within: await count() };
  }),
  commit: action("commit", async () => {
    end("commit");
    await open;
    return { after: await count() };
  }),
  /** Three edits, one by one. */
  loose: action("loose", async () => {
    const b = await theBoard();
    const before = await count();
    made = [];
    for (const n of [6, 7, 8]) made.push(...(await b.create([track(n)])).map(id));
    const [first] = await b.find(made.slice(0, 1));
    if (is(first, Track)) await b.update([{ ...first, width: distance(mm(0.6)) }]);
    return { made, before, after: await count() };
  }),
  one: action("one", async () => {
    made = (await (await theBoard()).create([track(9)])).map(id);
    return { made };
  }),
  many: action("many", async () => {
    const b = await theBoard();
    let n = 0;
    for (let i = 0; i < 4; i++) n += (await b.create(Array.from({ length: 2600 }, (_, k) => track(20 + i * 30 + k / 100, 0.01)))).length;
    return { n };
  }),
  refused: action("refused", async () => {
    const why = async (what: Promise<unknown>) => what.then(() => "done", (e: Refused) => `${e.code}: ${e.message}`);
    const b = await theBoard();
    const bad = track(1);
    return {
      save: await why(request(SaveDocumentSchema, { document: b.document }, EmptySchema)),
      layer: await why(b.create([{ ...bad, layer: 9999 as BoardLayer }])),
    };
  }),
  /** A layer in the middle of the first part, which says at the end of its scale how often the board was changed. */
  layer: async () => {
    const b = await theBoard();
    const [f] = await b.items(Footprint);
    const [x, y] = at(f.position).map((v) => v / 1e6);
    changes = removed = 0;
    const draw = () => heat(x - 10, y - 5, 100 + changes);
    drawn = await b.layer("heat", "Temperature", draw(), () => removed++);
    const stop = b.onChange(() => {
      changes++;
      void drawn!.update(draw());
      if (removed) stop();
    });
  },
  told: action("told", async () => ({ changes, removed })),
  sheet: async () => {
    const s = (await schematic())!;
    await s.layer("notes", "Notes", { shapes: [{ path: [[mm(50), mm(50)], [mm(90), mm(90)]], width: mm(2), tone: "good" }] });
  },
  crowd: action("crowd", async () => {
    const b = await theBoard();
    const line = (n: number) => ({ shapes: [{ path: Array.from({ length: n }, (_, i) => [mm(i / 1000), mm(i % 7)] as [number, number]) }] });
    const gone: string[] = [];
    for (const id of ["a", "b", "c"]) await b.layer(id, id.toUpperCase(), line(40_000), () => gone.push(id));
    const why = async (what: Promise<unknown>) => what.then(() => "done", (e: Refused) => `${e.code}: ${e.message}`);
    const much = await why(b.layer("d", "D", line(100_001)));
    const bad = await why(b.layer("d", "D", { shapes: [{ text: "x", at: [0, 0], value: 3 }] }));
    return { gone, much, bad };
  }),
  /** As a check: two things about the first parts, or one, the second time. */
  check: async () => {
    const b = await theBoard();
    const [f, g] = await b.items(Footprint);
    const all: Finding[] = [
      { severity: "error", title: "Too hot", detail: "91 °C; at most 85 °C", items: [id(f)] },
      { severity: "warning", title: "Close to the edge", at: at(g.position), items: [id(g)] },
    ];
    await b.report(checked++ % 2 ? all.slice(0, 1) : all);
  },
  checkSheet: async () => {
    const s = (await schematic())!;
    const [symbol] = await s.items(Symbol);
    await s.report([{ severity: "warning", title: "No datasheet", items: [id(symbol)] }]);
  },
  inject: action("inject", async () => {
    const b = await theBoard();
    const { marker } = await request(InjectDrcErrorSchema, { board: b.document, severity: DrcSeverity.DRS_ERROR, message: "From KiCad's API", position: point(mm(10), mm(10)) }, InjectDrcErrorResponseSchema);
    return { marker: marker?.value };
  }),
  text: action("text", async () => {
    const s = (await schematic())!;
    const [t] = await s.create([make(SchematicText, { text: { position: point(mm(25.4), mm(25.4)), text: "From a plugin", attributes: { size: point(mm(1.27), mm(1.27)) } } })]);
    return { id: id(t) };
  }),
});
