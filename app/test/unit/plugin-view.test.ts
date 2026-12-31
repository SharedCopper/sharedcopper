// SPDX-License-Identifier: AGPL-3.0-or-later
// What a plugin may put in its panel (app/src/plugins/view.ts): only what is known gets through, and no more than a page
// can bear.
import { describe, expect, test } from "bun:test";
import { readPanel } from "../../src/plugins/view";

const panel = (...items: unknown[]) => ({ panel: "p", title: "Panel", seen: 0, items });
const refused = (body: unknown, why: RegExp) => expect(() => readPanel(body)).toThrow(why);
const number = { type: "number", id: "a", label: "A", value: 1 };
const drawing = (...shapes: unknown[]) => ({ type: "drawing", label: "D", width: 10, height: 10, shapes });

describe("a panel", () => {
  test("comes through as it is", () => {
    const items = [
      { type: "text", text: "Hello", tone: "note" },
      { type: "columns", items: [{ type: "group", title: "G", items: [{ ...number, units: [{ label: "mm", scale: 0.001 }], digits: 3 }] }] },
      { type: "results", rows: [{ label: "R", value: null, unit: "V", si: true }] },
      drawing({ rect: [0, 0, 1, 1], fill: "copper" }, { dimension: [0, 0, 1, 0], text: "W" }),
    ];
    expect(readPanel(panel(...items)).items as unknown).toEqual(items);
  });
  test("without what it doesn't have", () => {
    const [v] = readPanel(panel({ ...number, onclick: "alert(1)", style: "position:fixed", srcdoc: "x" })).items;
    expect(Object.keys(v).sort()).toEqual(["id", "label", "type", "value"]);
  });
  test("a number that isn't one is empty or refused", () => {
    expect((readPanel(panel({ ...number, value: null })).items[0] as { value: unknown }).value).toBeNull();
    refused(panel({ ...number, value: NaN }), /items\[0\]\.value must be a number/);
    refused(panel({ ...number, value: "1" }), /must be a number/);
    refused(panel({ ...number, units: [{ label: "mm", scale: 0 }] }), /must be above 0/);
  });
  test("names what is wrong, and where", () => {
    refused(null, /panel must be an object/);
    refused({ ...panel(), title: undefined }, /panel\.title must be a text/);
    refused(panel({ type: "iframe", src: "x" }), /items\[0\] has no type that there is/);
    refused(panel({ type: "constructor" }), /no type that there is/);
    refused(panel({ type: "text", text: "x", tone: "blink" }), /tone must be one of/);
    refused(panel(number, { type: "group", items: [number] }), /"a" is there twice/);
    refused(panel(drawing({ circle: [0, 0, 1], fill: "url(https://a.example)" })), /fill must be one of/);
    refused(panel(drawing({ toString: 1 })), /must have one of/);
  });
  test("a picture is one, and not from elsewhere", () => {
    const png = "data:image/png;base64,iVBORw0KGgo=";
    const items = [
      { ...drawing({ image: png, rect: [0, 0, 1, 1] }), id: "d", natural: true, tip: "Press it" },
      { type: "button", id: "b", label: "Turn", picture: png, small: true },
    ];
    expect(readPanel(panel(...items)).items as unknown).toEqual(items);
    for (const url of ["https://example.com/a.png", "data:image/svg+xml;base64,PHN2Zz4=", 'data:image/png;base64,"onload'])
      refused(panel({ type: "button", id: "b", label: "Turn", picture: url }), /picture must be a PNG, JPEG, or GIF/);
    const large = `data:image/png;base64,${"A".repeat(5e6)}`;
    refused(panel({ type: "button", id: "b", label: "Turn", picture: large }, drawing({ image: large, rect: [0, 0, 1, 1] })), /more than 8 MB of pictures/);
  });
  test("is no larger than a page can bear", () => {
    const text = { type: "text", text: "x" };
    refused(panel(...Array(2001).fill(text)), /more than 2000/);
    refused(panel({ type: "group", items: Array(1500).fill(text) }, { type: "group", items: Array(1500).fill(text) }), /more than 2000 views/);
    refused(panel({ type: "text", text: "x".repeat(200_001) }), /longer than 200000/);
    let deep: unknown = text;
    for (let i = 0; i < 12; i++) deep = { type: "group", items: [deep] };
    refused(panel(deep), /deeper than/);
    const table = { type: "table", label: "T", columns: [{ label: "a" }], rows: Array(300).fill({ cells: Array(50).fill("x") }) };
    refused(panel(table, table), /more than 20000 cells/);
    const series = Array(8).fill({ label: "s", points: Array(5000).fill([0, 0]) });
    refused(panel({ type: "plot", label: "P", x: { label: "x" }, y: { label: "y" }, series }), /more than 20000 points/);
  });
});
