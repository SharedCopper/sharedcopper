// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A plugin's package as somebody has it: a zip or a folder with a plugin.json, its script, and whatever else it reads.
// It's checked before anything of it is kept.

import { unzip } from "../unzip";
import { LIMITS } from "./limits";
import { readManifest, type Manifest } from "./manifest";
import { packagesFor, REQUIREMENTS } from "./requirements";

export type Bytes = Uint8Array<ArrayBuffer>;
/** A plugin's files, by their paths in the package. */
export type Files = Map<string, Bytes>;

export interface PluginPackage {
  manifest: Manifest;
  files: Files;
  /** What is in it, in one text: another content has another. */
  version: string;
}

const MB = 1024 * 1024;
const TOO_LARGE = `A plugin can have at most ${LIMITS.packageBytes / MB} MB unpacked`;
/** What systems leave in folders and zips. */
const isJunk = (path: string) => path.split("/").some((s) => s.startsWith(".") || s === "__MACOSX" || s === "Thumbs.db" || s === "desktop.ini");

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((n) => n.toString(16).padStart(2, "0")).join("");
const sha256 = async (data: Bytes) => hex(await crypto.subtle.digest("SHA-256", data));

/** What @a files are, whatever their order. */
export async function versionOf(files: Files): Promise<string> {
  const each = await Promise.all([...files].map(async ([path, data]) => `${await sha256(data)} ${path}\n`));
  return sha256(new TextEncoder().encode(each.sort().join("")));
}

/** The package in @a files (their paths in a folder, or one zip). Throws what is wrong with it. */
export async function readPackage(files: { path: string; data: Bytes }[]): Promise<PluginPackage> {
  let all = files;
  const [zip] = files;
  if (files.length === 1 && /\.zip$/i.test(zip.path)) {
    if (zip.data.length > LIMITS.zipBytes) throw new Error(`A plugin's zip file can have at most ${LIMITS.zipBytes / MB} MB`);
    all = (await unzip(zip.data, LIMITS.packageBytes, TOO_LARGE)).map(({ name, data }) => ({ path: name, data }));
  }
  all = all.filter((f) => !isJunk(f.path));
  // (In KiCad's own packages it's in "plugins", and a zip of a folder has that folder)
  const depth = (path: string) => path.split("/").length;
  const at = all.map((f) => f.path).filter((p) => /(^|\/)plugin\.json$/.test(p)).sort((a, b) => depth(a) - depth(b))[0];
  if (at === undefined) throw new Error("There is no plugin.json in the package");
  const root = at.slice(0, -"plugin.json".length);
  const own: Files = new Map(all.filter((f) => f.path.startsWith(root)).map((f) => [f.path.slice(root.length), f.data]));
  if ([...own.values()].reduce((n, d) => n + d.length, 0) > LIMITS.packageBytes) throw new Error(TOO_LARGE);
  if (own.size > LIMITS.packageFiles) throw new Error(`A plugin can have at most ${LIMITS.packageFiles.toLocaleString("en-US")} files`);
  const m = readManifest(new TextDecoder().decode(own.get("plugin.json")));
  if (!m.ok) throw new Error(m.error);
  const missing = m.manifest.scripts.find((s) => !own.has(s));
  if (missing) throw new Error(`"${missing}", the script that plugin.json names, isn't in the package`);
  // (One that needs what isn't here says so before it's installed)
  if (m.manifest.runtime === "python") packagesFor(new TextDecoder().decode(own.get(REQUIREMENTS)));
  return { manifest: m.manifest, files: own, version: await versionOf(own) };
}
