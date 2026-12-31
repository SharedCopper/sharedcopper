// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, test } from "bun:test";
import { packagesFor, required } from "../../src/plugins/requirements";

const ALWAYS = ["kicad-python", "protobuf", "typing-extensions"];

describe("requirements.txt", () => {
  test("the names, as pip compares them", () => {
    expect(required("# all\r\nKiCad_Python>=0.4,<1\n\nnumpy == 2.0 # fast\nShapely[vectorized]~=2.0\nnumpy\n")).toEqual(["kicad-python", "numpy", "shapely"]);
  });

  test("without pip's options, and what only one desktop system needs", () => {
    expect(required('-r more.txt\n--index-url https://pypi.example/\npywin32; sys_platform == "win32"\npyobjc ; platform_system=="Darwin"\nscipy; python_version >= "3.9"')).toEqual(["scipy"]);
  });

  test("what is here", () => {
    expect(packagesFor("")).toEqual(ALWAYS);
    expect(packagesFor("kicad-python\npynng\nprotobuf\nwxPython>=4.2")).toEqual(ALWAYS);
    expect(packagesFor("scipy")).toEqual([...ALWAYS, "numpy", "scipy"]);
    expect(packagesFor("Pillow\nmatplotlib")).toEqual(expect.arrayContaining(["pillow", "matplotlib", "numpy", "python-dateutil", "six"]));
    expect(packagesFor("numpy\nshapely")).toEqual([...ALWAYS, "numpy", "shapely"]);
  });

  test("what isn't is said", () => {
    expect(() => packagesFor("pandas")).toThrow("This plugin needs the Python package pandas, which isn't available here");
    expect(() => packagesFor("pandas\nrequests\nnumpy")).toThrow("This plugin needs the Python packages pandas and requests, which aren't available here");
    expect(() => packagesFor("PyQt6\nrequests")).toThrow("This plugin opens desktop windows with pyqt6, which can't run in a browser");
  });
});
