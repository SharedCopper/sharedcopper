// SPDX-License-Identifier: AGPL-3.0-or-later
// The 3D view's camera (src/view3d/camera.ts): what is right and up on the screen from each of KiCad's standard views,
// turning over, and a distance from which everything is in view and nothing is far too small; and where a footprint's
// 3D model is fetched from (src/view3d/models.ts).
import { describe, expect, test } from "bun:test";
import { axes, directionOf, distanceTo, fitDistance, flipped, nearestTurn, toCamera, VIEWS, type Box3, type Direction, type Vec3 } from "../../src/view3d/camera";
import { modelSource } from "../../src/view3d/model-source";

const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 3));

describe("camera", () => {
  test("the standard views have the board the way up KiCad's do", () => {
    const seen = (d: Direction) => axes(d);
    near(seen(VIEWS.top).right, [1, 0, 0]);
    near(seen(VIEWS.top).up, [0, 1, 0]);
    near(seen(VIEWS.bottom).right, [-1, 0, 0]);
    near(seen(VIEWS.bottom).up, [0, 1, 0]);
    near(seen(VIEWS.front).back, [0, -1, 0]);
    near(seen(VIEWS.front).up, [0, 0, 1]);
    near(seen(VIEWS.right).back, [1, 0, 0]);
    near(seen(VIEWS.right).right, [0, 1, 0]);
    near(seen(VIEWS.left).back, [-1, 0, 0]);
    near(seen(VIEWS.back).right, [-1, 0, 0]);
  });

  test("a direction survives being made into a vector", () => {
    for (const d of Object.values(VIEWS)) near(toCamera(directionOf(toCamera(d))), toCamera(d));
  });

  test("turned over twice, it is as it was, and top turns into bottom", () => {
    near(toCamera(flipped(VIEWS.top)), toCamera(VIEWS.bottom));
    near(toCamera(flipped(flipped(VIEWS.home))), toCamera(VIEWS.home));
  });

  test("a turn goes the short way", () => {
    expect(nearestTurn(3, -3)).toBeCloseTo(-3 + 2 * Math.PI);
    expect(nearestTurn(0.1, 0.2)).toBeCloseTo(0.2);
    expect(nearestTurn(20, 0)).toBeCloseTo(6 * Math.PI);
  });

  test("everything fits, and fills the view one way", () => {
    const box: Box3 = { min: [-50, -30, -1], max: [50, 30, 15] };
    const half = (17 * Math.PI) / 180;
    for (const aspect of [0.5, 1, 1.8]) {
      for (const d of Object.values(VIEWS)) {
        const distance = fitDistance(box, d, half, aspect, 0.06);
        const { right, up, back } = axes(d);
        const dot = (a: Vec3, b: Vec3) => a.reduce((s, v, i) => s + v * b[i], 0);
        let most = 0;
        for (let c = 0; c < 8; c++) {
          const p = [0, 1, 2].map((i) => (c & (1 << i) ? box.max[i] : box.min[i]) - (box.min[i] + box.max[i]) / 2) as Vec3;
          const away = distance - dot(p, back);
          expect(away).toBeGreaterThan(0);
          most = Math.max(most, Math.abs(dot(p, up)) / (away * Math.tan(half)), Math.abs(dot(p, right)) / (away * Math.tan(half) * aspect));
        }
        expect(most).toBeCloseTo(0.88, 5);
      }
    }
  });

  test("the distance to a box is to its nearest point", () => {
    const box: Box3 = { min: [0, 0, 0], max: [10, 10, 1] };
    expect(distanceTo(box, [5, 5, 4])).toBe(3);
    expect(distanceTo(box, [13, 14, 0.5])).toBe(5);
    expect(distanceTo(box, [5, 5, 0.5])).toBe(0);
  });
});

describe("where a model is", () => {
  const IN = { project: "p1", board: "b1" };
  const ALONE = { project: null, board: "b1" };
  const library = { url: "/api/models3d/Package_SO.3dshapes/SOIC-8%20x.step", library: true, path: "Package_SO.3dshapes/SOIC-8 x.step" };
  test("KiCad's library, by any version's variable, or none", () => {
    for (const v of ["${KICAD10_3DMODEL_DIR}/", "${KICAD6_3DMODEL_DIR}/", "${KISYS3DMOD}/", "$(KISYS3DMOD)/", ""]) expect(modelSource(`${v}Package_SO.3dshapes/SOIC-8 x.step`, ALONE)).toEqual(library);
  });
  test("a library's from KiCad's catalog, in its package", () => {
    const path = "3rd-party/3dmodels/com_example_parts/Parts.3dshapes/a b.step";
    for (const v of ["${KICAD6_3RD_PARTY}/", "${KICAD10_3RD_PARTY}/"])
      expect(modelSource(`${v}3dmodels/com_example_parts/Parts.3dshapes//a b.step`, ALONE)).toEqual({ url: "/api/models3d/3rd-party/3dmodels/com_example_parts/Parts.3dshapes/a%20b.step", library: true, path });
    for (const f of ["symbols/a.step", "3dmodels/a.step", "../3dmodels/p/a.step"]) expect(modelSource(`\${KICAD9_3RD_PARTY}/${f}`, IN)).toHaveProperty("problem");
  });
  test("the project's own files, by its folder or beside the board", () => {
    const own = { url: "/api/projects/p1/models3d?path=lib%2F3d%2Fa.step", library: false, path: "lib/3d/a.step" };
    expect(modelSource("${KIPRJMOD}/lib/3d/a.step", IN)).toEqual(own);
    expect(modelSource("${KIPRJMOD}/./lib\\x/../3d/a.step", IN)).toEqual(own);
    expect(modelSource("lib/3d/a.step", IN)).toEqual(own);
    expect(modelSource("${KIPRJMOD}/lib/3d/a.step", ALONE)).toHaveProperty("problem");
    expect(modelSource("${KIPRJMOD}/../elsewhere/a.step", IN)).toEqual({ problem: "The path points outside the project's folder" });
  });
  test("what can't be here says why", () => {
    expect(modelSource("${MY_MODELS}/a.step", IN)).toEqual({ problem: "The path variable MY_MODELS isn't set here" });
    for (const f of ["C:/models/a.step", "/usr/share/a.step", "~/a.step"]) expect(modelSource(f, IN)).toEqual({ problem: "A path on someone's computer can't be opened here. Embed the file, or add it to the project" });
    expect(modelSource("${KICAD8_3DMODEL_DIR}/a.step", IN)).toHaveProperty("problem");
    expect(modelSource("kicad-embed://a.step", IN)).toHaveProperty("problem");
  });
  test("a file embedded in the board, by what it holds", () => {
    const embedded = { hash: "h+1", footprint: "u1" };
    expect(modelSource("kicad-embed://a b.step", ALONE, embedded)).toEqual({ url: "/api/boards/b1/models3d?footprint=u1&name=a+b.step&v=h%2B1", library: false });
    expect(modelSource("kicad-embed://a.step", { project: "p1", board: null }, embedded)).toHaveProperty("problem");
  });
});
