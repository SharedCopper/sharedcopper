// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's catalog of addons (its Plugin and Content Manager's repository): color themes, libraries, and plugins that
// people made, reviewed and listed by the KiCad team (plans/m18-plugins.md, step h).
//
//   GET /api/catalog/themes                       {themes: [{package, version, ...ColorTheme}]}, with their colors
//   GET /api/catalog/libraries                    {packages: [CatalogPackage]}
//   GET /api/catalog/plugins                      {packages: [CatalogPackage]}, only those that can run here
//   GET /api/catalog/packages/<identifier>/<sha>  a package's zip (signed in)
//
// The 3D models of its libraries stay in their packages: whatever shows or renders a board gets them here (CatalogModels).
//
// A page can't read any of it itself: the hosts of the files don't let other sites' pages do that. So this server gets
// the list when somebody first asks for it, and again a day later. A package is what the list says it is, by its
// SHA-256, and stays on disk (<data>/catalog/<sha>.zip) until others need the room.
//
// The list is KiCad's, but the files are on hosts that its authors chose: only HTTPS, no address of a private network
// (a redirect could name one), and no more bytes than a package may have.

import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { BlockList, isIP } from "node:net";
import { join } from "node:path";
import { unzipSync } from "fflate";
import type { CatalogPackage } from "../../app/src/catalog-types.ts";
import { MAX_THEME_BYTES, readTheme, type ColorTheme } from "../../app/src/color-theme.ts";
import { bad, cacheHeaders, isolation, json } from "./http.ts";
import { thirdPartyPath, type ModelLibrary } from "./models.ts";
import { MAX_MODEL_BYTES } from "./projects.ts";

export const KICAD_CATALOG = "https://repository.kicad.org/repository.json";

const MB = 1024 * 1024;
const DAY_MS = 24 * 3600_000;
/** After a failure, the next try waits this long. */
const RETRY_AFTER_MS = 5 * 60_000;
const TIMEOUT_MS = 60_000;
const MAX_LIST_BYTES = 16 * MB;
/** The largest package: the largest library today has 41 MB. */
export const MAX_PACKAGE_BYTES = 64 * MB;
const MAX_KEPT_BYTES = 1024 * MB;
const DOWNLOADS_AT_ONCE = 4;
/** A board asks for its models one by one: their package stays in memory this long. */
const HELD_MS = 30_000;
/** The version of KiCad whose code SharedCopper runs. */
const KICAD = [10, 0];

export type CatalogTheme = ColorTheme & { package: string; url?: string };

/** The catalog's plugins that were tried here and work (plans/m18-plugins.md, "The catalog's plugins"). What the others
 *  need and a browser doesn't have, nothing in the list tells. */
const RUN_HERE = new Set([
  "ch.ethz.atuzlak.splitplane",
  "com.github.SteveMayze.pcb2fritzing",
  "com.github.adamws.kicad-via-patterns",
  "com.github.g200kg.kicad-gerberzipper2",
  "com.github.jOaSbA.via-stitching",
  "com.github.mey-26.kicad-blind-via-stitching",
  "com.github.michaelgaylor.tracklayer",
  "com.github.miniprojectdiy.kicad-auto-silkscreen",
  "com.github.mrcpuddington.kobeestudio",
  "com.github.ozzysv.footprinttexttools",
  "com.github.ozzysv.holefinder",
  "com.github.ozzysv.viafence",
  "com.github.riehlies.kisi",
  "com.github.sijah.center-silk-ref",
  "com.gitlab.egloff-studio.z0-wavelab",
]);

type Kind = "colortheme" | "library" | "plugin";

interface Listed extends CatalogPackage {
  type: Kind;
  download: string;
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const numbers = (v: unknown) => text(v, 40).split(/[.\-+_]/).map((n) => (/^\d+$/.test(n) ? Number(n) : 0));
const order = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  return 0;
};

/** The packages in KiCad's list @a raw, each in its newest version that this KiCad takes. What isn't as it should be is left out. */
export function readPackages(raw: unknown): Listed[] {
  const all = (raw as { packages?: unknown })?.packages;
  if (!Array.isArray(all)) throw new Error("the catalog's list has no packages");
  return all.flatMap((p: Record<string, any>) => {
    const identifier = text(p?.identifier, 200);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(identifier) || !["colortheme", "library", "plugin"].includes(p.type) || !Array.isArray(p.versions)) return [];
    const [v] = p.versions
      .filter(
        (v: Record<string, unknown>) =>
          (v?.status === "stable" || v?.status === "testing") &&
          /^[0-9a-f]{64}$/.test(String(v.download_sha256)) &&
          typeof v.download_url === "string" &&
          order(numbers(v.kicad_version), KICAD) <= 0 &&
          (!v.kicad_version_max || order(numbers(v.kicad_version_max).slice(0, 2), KICAD) >= 0),
      )
      .sort((a: Record<string, unknown>, b: Record<string, unknown>) => Number(b.version_epoch ?? 0) - Number(a.version_epoch ?? 0) || order(numbers(b.version), numbers(a.version)));
    if (!v) return [];
    const pages = Object.entries((p.resources ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string" && /^https:\/\/[^\s]+$/.test(e[1]));
    const url = (pages.find(([k]) => /home|web|site/i.test(k)) ?? pages.find(([k]) => /git/i.test(k)) ?? pages[0])?.[1];
    return [
      {
        type: p.type as Kind,
        identifier,
        name: text(p.name, 120) || identifier,
        description: text(p.description, 500),
        author: text(p.author?.name, 120),
        license: text(p.license, 60),
        ...(url ? { url } : {}),
        version: text(v.version, 40),
        sha256: v.download_sha256,
        bytes: Number(v.download_size) || 0,
        download: v.download_url,
      },
    ];
  });
}

const PRIVATE = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) PRIVATE.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 127], ["64:ff9b::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) PRIVATE.addSubnet(net, bits, "ipv6");
/** Whether @a address is one that only a private network has. */
export const isPrivate = (address: string) => {
  const v4 = /^::ffff:([\d.]+)$/i.exec(address)?.[1];
  return v4 ? PRIVATE.check(v4, "ipv4") : PRIVATE.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
};

export class Catalog {
  private readonly url: URL;
  private readonly dir: string;
  private readonly log: (text: string) => void;
  private list: { at: number; packages: Listed[] } | null = null;
  private listing: Promise<Listed[]> | null = null;
  private downUntil = 0;
  private themesOf: { packages: Listed[]; until: number; themes: Promise<CatalogTheme[]> } | null = null;
  private readonly getting = new Map<string, Promise<Buffer>>();
  private held: { sha256: string; data: Promise<Buffer>; timer: NodeJS.Timeout } | null = null;
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  /** The catalog at @a url (KICAD_CATALOG), with what it had in @a dir. */
  constructor(url: string, dir: string, log: (text: string) => void = console.log) {
    this.url = new URL(url);
    this.dir = dir;
    this.log = log;
  }

  /** The bytes at @a from, at most @a max. */
  private async get(from: string, max: number): Promise<Buffer> {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    let url = new URL(from);
    for (let hops = 0; hops < 6; hops++) {
      // (The catalog's own host is this server's setting)
      if (url.origin !== this.url.origin) {
        if (url.protocol !== "https:" || url.username || url.password) throw new Error(`${url.origin} isn't an https address`);
        const host = url.hostname.replace(/^\[|\]$/g, "");
        const at = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
        if (at.some((a) => isPrivate(a.address))) throw new Error(`${url.hostname} is on a private network`);
      }
      const r = await fetch(url, { redirect: "manual", signal, headers: { "user-agent": "SharedCopper" } });
      const to = r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
      if (to) {
        await r.body?.cancel();
        url = new URL(to, url);
        continue;
      }
      if (!r.ok || !r.body) throw new Error(`${url.hostname} answered ${r.status}`);
      const parts: Uint8Array[] = [];
      let n = 0;
      for await (const part of r.body) {
        n += part.length;
        if (n > max) throw new Error(`${url.hostname} sent more than ${max / MB} MB`);
        parts.push(part);
      }
      return Buffer.concat(parts);
    }
    throw new Error(`${from} redirects too often`);
  }

  private async getExact(from: string, sha256: string, max: number): Promise<Buffer> {
    const data = await this.get(from, max);
    const is = createHash("sha256").update(data).digest("hex");
    if (is !== sha256) throw new Error(`${from} isn't the file the catalog lists (SHA-256 ${is}, not ${sha256})`);
    return data;
  }

  /** Every package. The list of the day; the last one there was, when a newer one can't be had. */
  private async packages(): Promise<Listed[]> {
    const fresh = this.list && Date.now() - this.list.at < DAY_MS;
    if (fresh || (this.list && Date.now() < this.downUntil)) return this.list!.packages;
    if (Date.now() < this.downUntil) throw bad(502, "KiCad's catalog can't be reached. Try again in a few minutes.");
    this.listing ??= this.readList().finally(() => (this.listing = null));
    // (An old list is better than a wait)
    if (this.list) {
      void this.listing.catch(() => {});
      return this.list.packages;
    }
    return this.listing;
  }

  private async readList(): Promise<Listed[]> {
    const kept = join(this.dir, "packages.json");
    try {
      const repository = JSON.parse((await this.get(this.url.href, MB)).toString("utf8")) as { packages?: { url?: string; sha256?: string } };
      const { url, sha256 } = repository.packages ?? {};
      if (!url || !sha256) throw new Error("the catalog doesn't say where its list is");
      const data = await this.getExact(new URL(url, this.url).href, sha256, MAX_LIST_BYTES);
      this.list = { at: Date.now(), packages: readPackages(JSON.parse(data.toString("utf8"))) };
      await this.keep(kept, data);
    } catch (e) {
      this.log(`catalog: ${(e as Error).message}`);
      this.downUntil = Date.now() + RETRY_AFTER_MS;
      // (After a restart: what the last run kept)
      const had = this.list ? null : await readFile(kept, "utf8").catch(() => null);
      if (had) this.list = { at: 0, packages: readPackages(JSON.parse(had)) };
      if (!this.list) throw bad(502, "KiCad's catalog can't be reached. Try again in a few minutes.");
    }
    return this.list.packages;
  }

  private async keep(file: string, data: Uint8Array) {
    await mkdir(this.dir, { recursive: true });
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.part`;
    await writeFile(tmp, data);
    await rename(tmp, file);
  }

  /** Remove the packages that were used the longest ago, when all of them have more than MAX_KEPT_BYTES. */
  private async prune() {
    const names = (await readdir(this.dir)).filter((n) => /^[0-9a-f]{64}\.zip$/.test(n));
    const all = await Promise.all(names.map(async (n) => ({ n, s: await stat(join(this.dir, n)) })));
    let bytes = all.reduce((sum, { s }) => sum + s.size, 0);
    for (const { n, s } of all.sort((a, b) => a.s.mtimeMs - b.s.mtimeMs)) {
      if (bytes <= MAX_KEPT_BYTES) break;
      await rm(join(this.dir, n), { force: true });
      bytes -= s.size;
    }
  }

  private async turn<T>(run: () => Promise<T>): Promise<T> {
    if (this.running >= DOWNLOADS_AT_ONCE) await new Promise<void>((ok) => this.waiting.push(ok));
    else this.running++;
    try {
      return await run();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }

  private zip(p: Listed): Promise<Buffer> {
    let data = this.getting.get(p.sha256);
    if (!data) {
      data = this.readZip(p).finally(() => this.getting.delete(p.sha256));
      this.getting.set(p.sha256, data);
    }
    return data;
  }

  private async readZip(p: Listed): Promise<Buffer> {
    const file = join(this.dir, `${p.sha256}.zip`);
    const had = await readFile(file).catch(() => null);
    if (had) {
      await utimes(file, new Date(), new Date()).catch(() => {});
      return had;
    }
    const data = await this.turn(() => this.getExact(p.download, p.sha256, MAX_PACKAGE_BYTES));
    await this.keep(file, data);
    await this.prune();
    return data;
  }

  /** Every color theme, with its colors. One whose file can't be had is left out, and tried again later. */
  async themes(): Promise<CatalogTheme[]> {
    const packages = await this.packages();
    if (this.themesOf?.packages !== packages || Date.now() > this.themesOf.until) {
      const now = { packages, until: Infinity, themes: Promise.resolve<CatalogTheme[]>([]) };
      now.themes = Promise.all(
        packages
          .filter((p) => p.type === "colortheme")
          .map(async (p) => {
            try {
              const files = unzipSync(await this.zip(p), { filter: (f) => /^colors\/[^/]+\.json$/.test(f.name) && f.originalSize <= MAX_THEME_BYTES });
              return Object.entries(files).map(([name, data]) => ({
                ...readTheme(new TextDecoder().decode(data), name, p),
                package: p.name,
                ...(p.url ? { url: p.url } : {}),
              }));
            } catch (e) {
              this.log(`catalog: ${p.identifier}: ${(e as Error).message}`);
              now.until = Date.now() + RETRY_AFTER_MS;
              return [];
            }
          }),
      ).then((all) => all.flat().sort((a, b) => a.name.localeCompare(b.name, "en")));
      this.themesOf = now;
    }
    return this.themesOf.themes;
  }

  /** Every package of @a type (of the plugins, the ones that run here). */
  async of(type: Kind): Promise<CatalogPackage[]> {
    return (await this.packages())
      .filter((p) => p.type === type && p.bytes <= MAX_PACKAGE_BYTES && (type !== "plugin" || RUN_HERE.has(p.identifier)))
      .map(({ type: _, download: __, ...p }) => p)
      .sort((a, b) => a.name.localeCompare(b.name, "en"));
  }

  /** The 3D model @a file of the library that KiCad keeps in a folder named @a folder. Null when there is none. */
  async model(folder: string, file: string): Promise<Uint8Array | null> {
    const p = (await this.packages()).find((p) => p.type === "library" && p.identifier.replaceAll(".", "_") === folder);
    if (!p || p.bytes > MAX_PACKAGE_BYTES) return null;
    if (this.held?.sha256 !== p.sha256) {
      clearTimeout(this.held?.timer);
      const held = { sha256: p.sha256, data: this.zip(p), timer: setTimeout(() => this.held === held && (this.held = null), HELD_MS).unref() };
      held.data.catch(() => this.held === held && (this.held = null));
      this.held = held;
    } else this.held.timer.refresh();
    const name = `3dmodels/${file}`;
    return unzipSync(await this.held.data, { filter: (f) => f.name === name && f.originalSize <= MAX_MODEL_BYTES })[name] ?? null;
  }

  /** The zip of the package @a identifier, whose content is @a sha256. */
  async package(identifier: string, sha256: string): Promise<Buffer> {
    const p = (await this.packages()).find((p) => p.identifier === identifier && p.sha256 === sha256);
    if (!p) throw bad(404, "This version of the package isn't in KiCad's catalog anymore. Reload the page for the latest list.");
    try {
      return await this.zip(p);
    } catch (e) {
      this.log(`catalog: ${identifier}: ${(e as Error).message}`);
      throw bad(502, `Couldn't download ${p.name} from its author's site. Try again later.`);
    }
  }
}

/** KiCad's library of 3D models, with the ones in the packages of its catalog. */
export class CatalogModels implements ModelLibrary {
  readonly name: string;
  readonly id: string;
  private readonly library: ModelLibrary;
  private readonly catalog: Catalog;

  constructor(library: ModelLibrary, catalog: Catalog) {
    this.name = library.name;
    this.id = library.id;
    this.library = library;
    this.catalog = catalog;
  }

  get(path: string) {
    const packaged = thirdPartyPath(path);
    return packaged ? this.catalog.model(packaged.folder, packaged.file) : this.library.get(path);
  }

  list() {
    return this.library.list();
  }
}

/** The same for everyone, and no older than the list may be. */
const FOR_A_WHILE = { "Cache-Control": "public, max-age=600" };

/** GET /api/catalog/...: @a parts after "catalog". */
export async function catalogRoute(catalog: Catalog, req: IncomingMessage, res: ServerResponse, parts: string[], signedIn: () => Promise<boolean>) {
  if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
  const [what, identifier, sha256] = parts;
  if (what === "themes" && parts.length === 1) return json(res, 200, { themes: await catalog.themes() }, FOR_A_WHILE);
  if (what === "libraries" && parts.length === 1) return json(res, 200, { packages: await catalog.of("library") }, FOR_A_WHILE);
  if (what === "plugins" && parts.length === 1) return json(res, 200, { packages: await catalog.of("plugin") }, FOR_A_WHILE);
  if (what === "packages" && parts.length === 3) {
    if (!(await signedIn())) throw bad(401, "Sign in to add packages from KiCad's catalog.");
    const data = await catalog.package(identifier, sha256);
    res.writeHead(200, { ...isolation, ...cacheHeaders("private"), "Content-Type": "application/zip", "Content-Length": data.length });
    return void res.end(data);
  }
  return json(res, 404, { error: "unknown endpoint" });
}
