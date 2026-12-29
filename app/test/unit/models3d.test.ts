// SPDX-License-Identifier: AGPL-3.0-or-later
// The 3D models dialog's own arithmetic (app/src/models3d/, app/src/collab/values.ts): what its search finds, what it
// searches for first, and angles.

import { describe, expect, test } from "bun:test";
import { turned } from "../../src/collab/values";
import { nameQuery, searchModels } from "../../src/models3d/model-search";
import { sentence } from "../../src/view3d/model-source";

const model = (lib: string, name: string, scope = "official") => ({ lib, name, scope });
const MODELS = [
  model("Package_DIP", "DIP-14_W7.62mm_Socket"),
  model("Package_DIP", "DIP-14_W7.62mm"),
  model("Package_SO", "SOIC-8_3.9x4.9mm_P1.27mm"),
  model("Package_SO", "HSOIC-8-1EP_3.9x4.9mm_P1.27mm"),
  model("3d", "adapter-soic-8.step", "project"),
];
const names = (query: string, most = 10) => searchModels(MODELS, query, most).map((m) => m.name);

describe("the search", () => {
  test("the project's own first, then names that start with it, shorter ones first", () => {
    expect(names("soic-8")).toEqual(["adapter-soic-8.step", "SOIC-8_3.9x4.9mm_P1.27mm", "HSOIC-8-1EP_3.9x4.9mm_P1.27mm"]);
    expect(names("dip-14")).toEqual(["DIP-14_W7.62mm", "DIP-14_W7.62mm_Socket"]);
  });
  test("every word, in the name or the library", () => {
    expect(names("package_dip socket")).toEqual(["DIP-14_W7.62mm_Socket"]);
    expect(names("Package_SO:SOIC-8")[0]).toBe("SOIC-8_3.9x4.9mm_P1.27mm");
    expect(names("dip soic")).toEqual([]);
  });
  test("all of them without a word, no more than asked for", () => {
    expect(names("")).toHaveLength(5);
    expect(names("", 2)).toHaveLength(2);
  });
});

describe("what is searched for first", () => {
  test("as much of the footprint's name as a model's starts with", () => {
    expect(nameQuery(MODELS, "DIP-14_W7.62mm")).toBe("DIP-14_W7.62mm");
    expect(nameQuery(MODELS, "DIP-14_W7.62mm_LongPads")).toBe("DIP-14_W7.62mm");
    expect(nameQuery(MODELS, "SOIC-8_5.3x5.3mm")).toBe("SOIC-8");
  });
  test("nothing for one that has none", () => {
    expect(nameQuery(MODELS, "LQFP-48_7x7mm")).toBe("");
    expect(nameQuery(MODELS, "SO")).toBe("");
  });
});

test("angles stay from -180 to 180", () => {
  expect([0, 90, 180, 270, 360, -90, -180, 450].map(turned)).toEqual([0, 90, 180, -90, 0, -90, 180, 90]);
});

test("a reason ends once", () => {
  expect(["No such file", "Use Update Files…", "Done."].map(sentence)).toEqual(["No such file.", "Use Update Files…", "Done."]);
});
