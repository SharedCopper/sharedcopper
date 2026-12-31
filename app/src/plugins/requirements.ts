// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The packages that a Python plugin can have (python.ts): what its requirements.txt names, and what is here.

/** In every Python plugin's box. */
const ALWAYS = ["kicad-python", "protobuf", "typing-extensions"];
/** (Our own stand in for them) */
const STANDS_IN = ["pynng", "wxpython"];
/** Those that a plugin's requirements.txt can name besides, and what each needs. */
const MORE: Record<string, string[]> = {
  numpy: [],
  scipy: ["numpy"],
  shapely: ["numpy"],
  pillow: [],
  matplotlib: ["numpy", "pillow", "contourpy", "cycler", "fonttools", "kiwisolver", "packaging", "pyparsing", "six", "python-dateutil", "pytz"],
};
/** They open windows on a desktop. */
const WINDOWS = ["pyqt5", "pyqt6", "pyside2", "pyside6"];
const list = new Intl.ListFormat("en-US");

/** The file in a plugin's folder that names what it needs. */
export const REQUIREMENTS = "requirements.txt";

/** As pip compares them. */
export const plain = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");

/** The packages that a requirements.txt names, without those for one desktop system only. */
export function required(requirements: string): string[] {
  const names = requirements.split(/\r?\n/).flatMap((line) => {
    const [what, marker = ""] = line.replace(/(^|\s)#.*$/, "").split(";");
    if (!what.trim() || what.trim().startsWith("-")) return [];
    // (Such as pywin32; sys_platform == "win32")
    if (/(sys_platform|platform_system|os_name)\s*==/.test(marker)) return [];
    return [plain(/^\s*([-_.a-zA-Z0-9]+)/.exec(what)?.[1] ?? what.trim())];
  });
  return [...new Set(names)];
}

/** The packages for a plugin with @a requirements. Throws what it needs that isn't here, for the person who has the plugin. */
export function packagesFor(requirements: string): string[] {
  const names = required(requirements);
  const missing = names.filter((n) => !ALWAYS.includes(n) && !STANDS_IN.includes(n) && !Object.hasOwn(MORE, n));
  const windows = missing.filter((n) => WINDOWS.includes(n));
  if (windows.length) throw new Error(`This plugin opens desktop windows with ${list.format(windows)}, which can't run in a browser`);
  if (missing.length) throw new Error(`This plugin needs the Python ${missing.length > 1 ? "packages" : "package"} ${list.format(missing)}, which ${missing.length > 1 ? "aren't" : "isn't"} available here`);
  return [...new Set([...ALWAYS, ...names.filter((n) => Object.hasOwn(MORE, n)).flatMap((n) => [...MORE[n], n])])];
}
