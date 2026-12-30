// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A plugin's plugin.json: KiCad's (api/schemas/api.v1.schema.json there), with a runtime of our own, "web", and what
// such a plugin needs under "sharedcopper". Whatever it says is somebody else's text: checked here, and shown as text.

/** What a plugin asks for, and a person allows. `net:<host>`: requests to that one host. */
export type Permission = "design:read" | "design:write" | "files" | "clipboard" | `net:${string}`;

export interface PluginAction {
  identifier: string;
  name: string;
  description: string;
  /** Where it is offered: KiCad's words. Empty: everywhere. */
  scopes: string[];
}

export interface Manifest {
  identifier: string;
  name: string;
  description: string;
  runtime: "web";
  /** Its one script, in the package. */
  main: string;
  permissions: Permission[];
  actions: PluginAction[];
  /** The actions that check the design: they run with the rules checker, too. */
  checks: string[];
  /** The actions for one selected symbol: they are with what the schematic's editor does with it, and not in the menu. */
  symbol: string[];
}

const PLUGIN_ID = /^[a-zA-Z][-_a-zA-Z0-9.]{0,98}[a-zA-Z0-9]$/;
const ACTION_ID = /^[a-zA-Z][-_a-zA-Z0-9.]{0,48}[a-zA-Z0-9]$/;
/** A name with a dot in it, as a public host has; no port, no wildcard, no address. */
const HOST = /^(?=.{4,253}$)([a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?\.)+[a-z][-a-z0-9]{0,61}[a-z0-9]$/;
const PLAIN: Permission[] = ["design:read", "design:write", "files", "clipboard"];
const SCOPES = ["pcb", "schematic", "footprint", "symbol", "project_manager", "footprint_wizard"];

/** Is @a p a permission there is? */
export function isPermission(p: unknown): p is Permission {
  return typeof p === "string" && ((PLAIN as string[]).includes(p) || (p.startsWith("net:") && HOST.test(p.slice(4))));
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** Read @a text; what is wrong with it otherwise, for the person who wrote it. */
export function readManifest(text: string): { ok: true; manifest: Manifest } | { ok: false; error: string } {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `plugin.json isn't valid JSON: ${(e as Error).message}` };
  }
  const wrong = (error: string) => ({ ok: false as const, error: `plugin.json: ${error}` });
  if (!isObject(j)) return wrong("must be a JSON object");
  const text_ = (from: Json, key: string, most: number, at = "") => {
    const v = from[key];
    if (typeof v !== "string" || !v.trim()) throw new Error(`${at}"${key}" must be text, and not empty`);
    if (v.length > most) throw new Error(`${at}"${key}" is longer than ${most} characters`);
    return v.trim();
  };
  try {
    const identifier = text_(j, "identifier", 100);
    if (!PLUGIN_ID.test(identifier)) return wrong(`"${identifier}" isn't a valid identifier: use 2 to 100 letters, digits, ".", "_", and "-", with a letter first and a letter or digit last`);
    if (!isObject(j.runtime) || j.runtime.type !== "web") return wrong(`"runtime.type" must be "web" to run in a browser`);
    const own = isObject(j.sharedcopper) ? j.sharedcopper : {};
    const main = text_(own, "main", 200, 'sharedcopper: ');
    if (!/^[-_a-zA-Z0-9.]+(\/[-_a-zA-Z0-9.]+)*\.js$/.test(main) || main.split("/").includes("..")) return wrong(`"sharedcopper.main" must be the path of a .js file in the package, with only letters, digits, ".", "_", "-", and "/", not "${main}"`);
    const asks = own.permissions ?? [];
    if (!Array.isArray(asks)) return wrong('"sharedcopper.permissions" must be a list');
    const unknown = asks.find((p) => !isPermission(p));
    if (unknown !== undefined) return wrong(`${JSON.stringify(unknown)} isn't a permission`);
    if (!Array.isArray(j.actions)) return wrong('"actions" must be a list');
    const actions = j.actions.map((a: unknown, i): PluginAction => {
      const at = `action ${i + 1}: `;
      if (!isObject(a)) throw new Error(`${at}must be an object`);
      const id = text_(a, "identifier", 50, at);
      if (!ACTION_ID.test(id)) throw new Error(`${at}"${id}" isn't a valid identifier: use 2 to 50 letters, digits, ".", "_", and "-", with a letter first and a letter or digit last`);
      const scopes = a.scopes ?? [];
      if (!Array.isArray(scopes) || scopes.some((s) => !SCOPES.includes(s as string))) throw new Error(`${at}"scopes" must be a list of any of ${SCOPES.join(", ")}`);
      return { identifier: id, name: text_(a, "name", 200, at), description: text_(a, "description", 500, at), scopes: scopes as string[] };
    });
    if (new Set(actions.map((a) => a.identifier)).size < actions.length) return wrong("two actions have the same identifier");
    const some = (key: string) => {
      const ids = own[key] ?? [];
      if (!Array.isArray(ids) || ids.some((c) => !actions.some((a) => a.identifier === c))) throw new Error(`"sharedcopper.${key}" must be a list of identifiers from "actions"`);
      return [...new Set(ids as string[])];
    };
    return {
      ok: true,
      manifest: { identifier, name: text_(j, "name", 200), description: text_(j, "description", 500), runtime: "web", main, permissions: [...new Set(asks as Permission[])], actions, checks: some("checks"), symbol: some("symbol") },
    };
  } catch (e) {
    return wrong((e as Error).message);
  }
}
