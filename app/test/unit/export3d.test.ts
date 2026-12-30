// SPDX-License-Identifier: AGPL-3.0-or-later
// Export 3D (app/src/export3d/): its choices as kicad-cli's options, and what it does around KiCad's exporter, with a
// stand-in for the core.

import { describe, expect, test } from "bun:test";
import { zipNames } from "../../src/convert";
import { componentFilter, export3d, readReport, type Core3D, type Export3DJob, type FetchedModel } from "../../src/export3d/make";
import { command3d, DEFAULTS_3D, isEmpty, type Export3DOptions } from "../../src/export3d/options";

const options = (change: Partial<Export3DOptions> = {}): Export3DOptions => ({ ...structuredClone(DEFAULTS_3D), ...change });

describe("the choices as options", () => {
  test("STEP has the board and its parts, a mesh the copper, silkscreen, and mask too", () => {
    expect(command3d(options(), [])).toEqual({ command: "step", options: { "subst-models": true, "min-distance": "0.01mm" }, origin: "center", only: null });
    expect(command3d(options({ format: "glb" }), []).options).toEqual({
      "subst-models": true,
      "min-distance": "0.01mm",
      "include-tracks": true,
      "include-pads": true,
      "include-zones": true,
      "include-silkscreen": true,
      "include-soldermask": true,
      "mesh-deflection": 0.14,
      "mesh-angle": 30,
    });
  });
  test("only STEP knows about parametric curves and compression", () => {
    const change = { compressed: true, optimize: false } as const;
    expect(command3d(options(change), [])).toMatchObject({ command: "stpz", options: { "no-optimize-step": true } });
    expect(command3d(options({ ...change, format: "brep" }), [])).toMatchObject({ command: "brep" });
    expect(command3d(options({ ...change, format: "brep" }), []).options).not.toHaveProperty("no-optimize-step");
  });
  test("origins, and the parts", () => {
    expect(command3d(options({ origin: "custom", x: -1_500_000, y: 25_400_000 }), [])).toMatchObject({ origin: null, options: { "user-origin": "-1.500000x25.400000mm" } });
    expect(command3d(options({ origin: "drill" }), [])).toMatchObject({ origin: null, options: { "drill-origin": true } });
    expect(command3d(options({ parts: "selected" }), ["a"]).only).toEqual(["a"]);
    expect(command3d(options({ parts: "some", filter: " U1, J* " }), []).options).toHaveProperty("component-filter", "U1, J*");
    expect(command3d(options({ parts: "none", dnp: false }), []).options).toMatchObject({ "no-components": true, "no-dnp": true });
  });
  test("VRML and IDF, which have options of their own", () => {
    expect(command3d(options({ format: "vrml", origin: "drill", vrmlUnits: "tenths", dnp: false }), [])).toEqual({ command: "vrml", options: { units: "tenths", "no-dnp": true }, origin: "drill", only: null });
    expect(command3d(options({ format: "vrml", origin: "custom", x: 1_000_000, parts: "selected" }), ["a"])).toEqual({ command: "vrml", options: { units: "mm", "user-origin": "1.000000x0.000000mm" }, origin: null, only: ["a"] });
    expect(command3d(options({ format: "idf", parts: "none", partNumber: " MPN ", modelHeights: false }), ["a"])).toEqual({ command: "idf", options: { units: "mm", origin: "center", "part-number-field": "MPN", "explicit-height": true }, origin: null, only: null });
    // (A custom origin is in the file's units)
    expect(command3d(options({ format: "idf", origin: "custom", x: 25_400_000, y: -2_540_000, idfUnits: "mils", partNumber: "" }), []).options).toEqual({ units: "mils", origin: "user", "user-origin-x": 1000, "user-origin-y": -100, "part-number-field": "Value" });
    expect(isEmpty(options({ format: "idf", body: false, parts: "none" }))).toBe(false);
  });
  test("nothing to export", () => {
    expect(isEmpty(options({ body: false, parts: "none" }))).toBe(true);
    expect(isEmpty(options({ body: false }))).toBe(false);
    expect(isEmpty(options({ body: false, parts: "none", format: "stl" }))).toBe(false);
    // (Inner layers of nothing are nothing)
    expect(isEmpty(options({ body: false, parts: "none", solid: { ...DEFAULTS_3D.solid, inner: true } }))).toBe(true);
  });
});

test("a filter by name, as KiCad reads it", () => {
  const some = componentFilter("U1, J* R1?");
  expect(["U1", "J12", "R15"].every(some)).toBe(true);
  expect(["U12", "u1", "R1", "R155", "XJ1"].some(some)).toBe(false);
  expect(componentFilter("  ")("anything")).toBe(true);
});

test("what KiCad reported, for people", () => {
  const models = [
    { reference: "R1", model: "a.wrl" },
    { reference: "R2", model: "a.wrl" },
    { reference: "U1", model: "b.step" },
  ];
  const warning = (text: string) => ({ severity: "warning", text });
  const r = readReport(
    [
      { severity: "debug", text: "Meshing model" },
      warning("Could not add 3D model for R1.\nFile not found: /models3d/a.wrl\n"),
      warning("Could not add 3D model for R2.\nFile not found: /models3d/a.wrl\n"),
      warning("Could not add 3D model for U1.\nOpenCASCADE error: bad /models3d/b.step\n"),
      { severity: "error", text: "\n** Error writing STEP file. **\n" },
    ],
    models,
    new Map([["a.wrl", "Not here"]]),
    ["/models3d/"],
  );
  expect(r).toEqual({ missing: [{ file: "a.wrl", why: "Not here", references: ["R1", "R2"] }], notes: ["U1: OpenCASCADE error: bad b.step"], errors: ["Error writing STEP file."] });
});

describe("the models", () => {
  const LIB = "${KICAD10_3DMODEL_DIR}/A.3dshapes/";
  function core(models: string[]) {
    const files = new Map<string, string>();
    const asked: { command: string; options: Record<string, unknown> }[] = [];
    const hidden: string[] = [];
    const listed = models.map((model, i) => ({ footprint: `f${i}`, reference: `U${i}`, model, path: "" }));
    const c: Core3D = {
      FS: { mkdirTree: () => undefined, writeFile: (path, data) => void files.set(path, typeof data === "string" ? data : new TextDecoder().decode(data)) },
      setEnv: () => undefined,
      init: () => undefined,
      loadBoardNamed: () => 1,
      freeBoard: () => undefined,
      pcbModels: () => JSON.stringify({ ok: true, projectDir: "/work/1/", center: [1_000_000, 2_000_000], drillOrigin: [3_000_000, 0], gridOrigin: [0, 0], models: listed }),
      pcbHideModels: (_board, footprints) => void hidden.push(...(JSON.parse(footprints) as string[])),
      pcbExportJob: (_board, command, o) => {
        asked.push({ command, options: JSON.parse(o) as Record<string, unknown> });
        const names = command === "idf" ? ["board.emn", "board.emp"] : [`board.${command.replace("3d", "")}`];
        return JSON.stringify({ ok: true, files: names.map((name) => ({ name, data: btoa("made") })), report: [] });
      },
    };
    return { c, files, asked, hidden };
  }
  const job = (change: Partial<Export3DOptions> = {}, selected: string[] = []): Export3DJob => ({
    ...command3d(options(change), selected),
    pcb: new Uint8Array(),
    pro: null,
    name: "My board",
    place: { project: "p", board: "b" },
  });
  const server =
    (has: Record<string, string>, asked: string[]) =>
    async (url: string): Promise<FetchedModel> => {
      asked.push(url);
      return has[url] ? { name: has[url], data: new TextEncoder().encode(url) } : { problem: "Not here" };
    };

  test("a library's STEP file stands for the VRML one", async () => {
    const { c, files, asked } = core([`${LIB}One.wrl`, `${LIB}One.wrl`, `${LIB}Two.step`]);
    const urls: string[] = [];
    const got = await export3d(c, job(), server({ "/api/models3d/A.3dshapes/One.wrl": "One.step", "/api/models3d/A.3dshapes/Two.step": "Two.step" }, urls), () => undefined);
    expect(got).toMatchObject({ name: "My board.step", missing: [], notes: [] });
    expect(new TextDecoder().decode(got.data)).toBe("made");
    expect(urls).toHaveLength(2);
    expect([...files.keys()].sort()).toEqual(["/models3d/A.3dshapes/One.step", "/models3d/A.3dshapes/One.wrl", "/models3d/A.3dshapes/Two.step"]);
    expect(files.get("/models3d/A.3dshapes/One.wrl")).toStartWith("#VRML");
    expect(asked[0].options).toHaveProperty("user-origin", "1.000000x2.000000mm");
  });

  test("a project's VRML model: the STEP file beside it for exact shapes, itself in a mesh", async () => {
    const at = (name: string) => `/api/projects/p/models3d?path=${encodeURIComponent(`3d/${name}`)}`;
    const urls: string[] = [];
    const solid = core(["${KIPRJMOD}/3d/a.wrl"]);
    await export3d(solid.c, job(), server({ [at("a.wrl")]: "a.wrl", [at("a.stp")]: "a.stp" }, urls), () => undefined);
    expect(urls).toEqual([at("a.step"), at("a.stp")]);
    expect([...solid.files.keys()].sort()).toEqual(["/work/1/3d/a.stp", "/work/1/3d/a.wrl"]);
    const mesh = core(["${KIPRJMOD}/3d/a.wrl"]);
    await export3d(mesh.c, job({ format: "glb" }), server({ [at("a.wrl")]: "a.wrl" }, []), () => undefined);
    expect([...mesh.files.keys()]).toEqual(["/work/1/3d/a.wrl"]);
    // (A 3D PDF is a mesh too, and isn't named as a plot of the board is)
    const pdf = core(["${KIPRJMOD}/3d/a.wrl"]);
    expect(await export3d(pdf.c, job({ format: "3dpdf" }), server({ [at("a.wrl")]: "a.wrl" }, []), () => undefined)).toMatchObject({ name: "My board-3D.pdf", missing: [] });
  });

  test("VRML: the parts that aren't asked for lose their models, a STEP file stands where the VRML one is named, and what's missing is said", async () => {
    const { c, files, asked, hidden } = core([`${LIB}One.wrl`, `${LIB}Two.wrl`, `${LIB}Three.wrl`]);
    const got = await export3d(c, job({ format: "vrml", parts: "selected", origin: "drill" }, ["f0", "f1"]), server({ "/api/models3d/A.3dshapes/One.wrl": "One.step" }, []), () => undefined);
    expect(got).toMatchObject({ name: "My board.vrml", missing: [{ file: `${LIB}Two.wrl`, why: "Not here", references: ["U1"] }] });
    expect(hidden).toEqual(["f2"]);
    expect([...files]).toEqual([["/models3d/A.3dshapes/One.wrl", "/api/models3d/A.3dshapes/One.wrl"]]);
    expect(asked).toEqual([{ command: "vrml", options: { units: "mm", "user-origin": "3.000000x0.000000mm" } }]);
  });

  test("IDF: both files in a zip, and no models without a use for them", async () => {
    const { c, files } = core([`${LIB}One.wrl`]);
    const got = await export3d(c, job({ format: "idf", modelHeights: false }), server({}, []), () => undefined);
    expect(got).toMatchObject({ name: "My board-IDF.zip", missing: [] });
    expect(files.size).toBe(0);
    expect(await zipNames(new Blob([got.data as Uint8Array<ArrayBuffer>]))).toEqual(["board.emn", "board.emp"]);
  });

  test("only the parts asked for", async () => {
    const urls: string[] = [];
    const { c, asked } = core([`${LIB}a.step`, `${LIB}b.step`]);
    await export3d(c, job({ parts: "selected" }, ["f1"]), server({}, urls), () => undefined);
    expect(urls).toEqual(["/api/models3d/A.3dshapes/b.step"]);
    expect(asked[0].options).toHaveProperty("component-filter", "U1");
    await export3d(c, job({ parts: "selected" }, ["gone"]), server({}, urls), () => undefined);
    expect(asked[1].options).toHaveProperty("no-components", true);
    expect(urls).toHaveLength(1);
  });
});
