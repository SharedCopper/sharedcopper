// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Which plugins there are for a person, and which of them are on: those that come with the app, those that they installed in
// this browser, and those that the open project offers. One that nobody here has checked runs only once the person has
// turned it on, having seen what it may do; what they turned on is that very content (`version`), with those permissions.

import { ours } from "virtual:sharedcopper-plugins";
import type { ProjectPlugins } from "../account-types";
import { readManifest, type Manifest, type Permission } from "./manifest";
import { versionOf, type Bytes, type Files, type PluginPackage } from "./package";
import { scriptOf } from "./python";
import { get, getAll, within, write, type CatalogOrigin, type ChoiceRow, type FileRow, type PackageRow } from "./store";

/** A plugin that can run. */
export interface Installed {
  /** What it goes by here: its identifier, after the project's id when it is a project's. */
  key: string;
  manifest: Manifest;
  allowed: Permission[];
  version: string;
  script(): Promise<string>;
  /** A file of its package. */
  file(path: string): Promise<Bytes>;
  /** The paths of all of them. */
  files(): Promise<string[]>;
}

export interface Listed extends Installed {
  from: "ours" | "own" | "project";
  on: boolean;
  /** It was turned off, because the page ended while it ran. */
  stopped: boolean;
  /** (A project's) The person had turned it on, and then somebody changed it. */
  changed: boolean;
  /** (One of the person's own) The package of KiCad's catalog that it came in. */
  catalog?: CatalogOrigin;
}

/** The open project. */
export interface PluginProject {
  id: string;
  /** May the person change it? */
  write: boolean;
}

const missing = (path: string) => new Error(`"${path}" isn't in the plugin's package`);
const utf8 = (data: Bytes) => new TextDecoder().decode(data);
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
/** Does @a allowed have all that @a asks for? */
const covers = (allowed: Permission[], asks: Permission[]) => asks.every((p) => allowed.includes(p));

export class PluginList {
  all: Listed[] = [];
  private readonly heard = new Set<() => void>();
  /** The person's other pages. */
  private readonly channel = new BroadcastChannel("sharedcopper-plugins");
  private loading: Promise<void> | null = null;

  /** @a user: who is signed in ("" for nobody): what they have and turned on is theirs. @a opened: the project; null on a page without. */
  constructor(
    private readonly user: () => string,
    private readonly opened: () => PluginProject | null,
  ) {
    this.channel.onmessage = () => void this.load();
    this.all = this.ours(new Map());
  }

  onChange(heard: () => void) {
    this.heard.add(heard);
    return () => void this.heard.delete(heard);
  }

  get project() {
    return this.opened();
  }

  /** Those that are on. A project's own copy goes before the person's. */
  get on() {
    const on = this.all.filter((p) => p.on);
    const offered = new Set(on.filter((p) => p.from === "project").map((p) => p.manifest.identifier));
    return on.filter((p) => p.from !== "own" || !offered.has(p.manifest.identifier));
  }

  find(key: string) {
    return this.all.find((p) => p.key === key);
  }

  /** What there is now. */
  load(): Promise<void> {
    // (One that was asked for while another is under way starts after it)
    const next = (this.loading ?? Promise.resolve()).then(async () => {
      const user = this.user();
      const { project } = this;
      const [choices, packages, offered] = await Promise.all([
        getAll("choices", within(user)),
        getAll("packages", within(user)),
        project ? this.offered(project.id) : ([] as ProjectPlugins["plugins"]),
      ]);
      const chosen = new Map(choices.map((c) => [c.id[1], c]));
      this.all = [...this.ours(chosen), ...packages.flatMap((p) => this.own(p, chosen)), ...offered.flatMap((p) => this.offer(project!.id, p, chosen))];
      for (const heard of this.heard) heard();
    });
    this.loading = next.catch(() => undefined);
    return next;
  }

  private ours(chosen: Map<string, ChoiceRow>): Listed[] {
    return ours.map((p) => {
      const m = readManifest(p.manifest);
      if (!m.ok) throw new Error(m.error);
      const { identifier: key, permissions } = m.manifest;
      const choice = chosen.get(key);
      return {
        key,
        manifest: m.manifest,
        allowed: permissions,
        version: "",
        from: "ours",
        on: choice?.on ?? true,
        stopped: !!choice?.stopped,
        changed: false,
        script: p.script,
        file: async (path) => {
          if (!Object.hasOwn(p.files, path)) throw missing(path);
          const r = await fetch(p.files[path]);
          if (!r.ok) throw new Error(`Couldn't load ${path} (HTTP ${r.status})`);
          return new Uint8Array(await r.arrayBuffer());
        },
        files: async () => Object.keys(p.files),
      };
    });
  }

  private own({ id: [user, key], manifest, version, catalog }: PackageRow, chosen: Map<string, ChoiceRow>): Listed[] {
    const m = readManifest(manifest);
    if (!m.ok) return [];
    const file = async (path: string) => {
      const row = await get("files", [user, key, path]);
      if (!row) throw missing(path);
      return row.data;
    };
    return [{ key, manifest: m.manifest, version, from: "own", catalog, ...this.choice(chosen.get(key), m.manifest, version), script: () => scriptOf(m.manifest, file), file, files: async () => (await getAll("files", within(user, key))).map((r) => r.id[2]) }];
  }

  private offer(project: string, p: ProjectPlugins["plugins"][number], chosen: Map<string, ChoiceRow>): Listed[] {
    const m = readManifest(p.manifest);
    // (One that can't run here, such as KiCad's own kinds, isn't offered)
    if (!m.ok || !m.manifest.scripts.every((s) => p.files.includes(s))) return [];
    const key = `${project}/${m.manifest.identifier}`;
    let files: Promise<Files> | null = null;
    const file = async (path: string) => {
      const data = (await (files ??= this.fetchAll(project, p).catch((e) => ((files = null), Promise.reject(e))))).get(path);
      if (!data) throw missing(path);
      return data;
    };
    return [{ key, manifest: m.manifest, version: p.version, from: "project", ...this.choice(chosen.get(key), m.manifest, p.version), script: () => scriptOf(m.manifest, file), file, files: async () => p.files }];
  }

  private choice(choice: ChoiceRow | undefined, manifest: Manifest, version: string) {
    const same = choice?.version === version;
    const on = !!choice?.on && same && covers(choice.allowed, manifest.permissions);
    return { on, allowed: on ? choice.allowed : [], stopped: !!choice?.stopped && same, changed: !!choice?.on && !same };
  }

  private async offered(project: string): Promise<ProjectPlugins["plugins"]> {
    try {
      const r = await fetch(`/api/projects/${encodeURIComponent(project)}/plugins`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return ((await r.json()) as ProjectPlugins).plugins;
    } catch (e) {
      console.warn(`The project's plugins: ${(e as Error).message}`);
      return [];
    }
  }

  /** A project's plugin whole, and the very one that was turned on. */
  private async fetchAll(project: string, p: ProjectPlugins["plugins"][number]): Promise<Files> {
    const files: Files = new Map(
      await Promise.all(
        p.files.map(async (path): Promise<[string, Bytes]> => {
          const r = await fetch(`/api/projects/${encodeURIComponent(project)}/${encodePath(p.folder + path)}`);
          if (!r.ok) throw new Error(`Couldn't load ${path} (HTTP ${r.status})`);
          return [path, new Uint8Array(await r.arrayBuffer())];
        }),
      ),
    );
    if ((await versionOf(files)) !== p.version) {
      void this.load();
      throw new Error("It was just updated in this project. Open Plugins to review it and turn it on again");
    }
    return files;
  }

  // ---- What a person does

  /** Turn @a p on (with all that it asks for) or off. */
  async turn(p: Listed, on: boolean) {
    await this.choose(p, { on });
  }

  /** The page ended while it ran: it's off until the person turns it on again. */
  async stopped(key: string) {
    const p = this.find(key);
    if (p?.on) await this.choose(p, { on: false, stopped: true });
    return p;
  }

  private async choose(p: Listed, { on, stopped }: Pick<ChoiceRow, "on" | "stopped">) {
    const row: ChoiceRow = { id: [this.user(), p.key], on, version: p.version, allowed: on ? p.manifest.permissions : [], ...(stopped ? { stopped } : {}) };
    await write(["choices"], (at) => void at("choices").put(row));
    await this.changed();
  }

  /** Keep @a pkg in this browser, in place of the one there is. It stays on when it asks for nothing more. @a catalog: where
   *  it's from, when it's from KiCad's catalog. */
  async install(pkg: PluginPackage, catalog?: CatalogOrigin): Promise<Listed> {
    const { identifier: id } = pkg.manifest;
    const ours = this.all.find((p) => p.from === "ours" && p.key === id);
    if (ours) throw new Error(`Couldn't install: the identifier "${id}" belongs to ${ours.manifest.name}, which comes with SharedCopper`);
    const user = this.user();
    const was = this.all.find((p) => p.from === "own" && p.key === id);
    const stays = !!was?.on && covers(was.allowed, pkg.manifest.permissions);
    await write(["packages", "files", "choices"], (at) => {
      at("files").delete(within(user, id));
      for (const [path, data] of pkg.files) at("files").put({ id: [user, id, path], data } satisfies FileRow);
      at("packages").put({ id: [user, id], manifest: utf8(pkg.files.get("plugin.json")!), version: pkg.version, ...(catalog ? { catalog } : {}) } satisfies PackageRow);
      at("choices").put({ id: [user, id], on: stays, version: pkg.version, allowed: stays ? pkg.manifest.permissions : [] } satisfies ChoiceRow);
    });
    await this.changed();
    return this.find(id)!;
  }

  /** Take @a p out of this browser, with what it kept. */
  async remove(p: Listed) {
    const user = this.user();
    await write(["packages", "files", "choices", "kept"], (at) => {
      at("packages").delete([user, p.key]);
      at("choices").delete([user, p.key]);
      for (const store of ["files", "kept"] as const) at(store).delete(within(user, p.key));
    });
    await this.changed();
  }

  /** Offer the person's plugin @a p to everyone in the project, in place of the one with its identifier there. */
  async offerToProject(p: Listed) {
    const project = this.project!;
    const rows = await getAll("files", within(this.user(), p.key));
    const there = (await this.offered(project.id)).filter((o) => o.folder === folderOf(p) || identifierIn(o) === p.manifest.identifier);
    const files = new Map(rows.map((r) => [folderOf(p) + r.id[2], r.data]));
    await this.changeProject(project.id, files, there.flatMap((o) => o.files.map((f) => o.folder + f)).filter((f) => !files.has(f)));
  }

  /** The project offers @a p no longer. */
  async takeFromProject(p: Listed) {
    const project = this.project!;
    const there = (await this.offered(project.id)).filter((o) => identifierIn(o) === p.manifest.identifier);
    await this.changeProject(project.id, new Map(), there.flatMap((o) => o.files.map((f) => o.folder + f)));
  }

  private async changeProject(project: string, files: Files, remove: string[]) {
    const form = new FormData();
    for (const [path, data] of files) form.append("files", new Blob([data]), path.split("/").at(-1));
    form.append("paths", JSON.stringify([...files.keys()]));
    form.append("exact", "1");
    form.append("remove", JSON.stringify(remove));
    const r = await fetch(`/api/projects/${encodeURIComponent(project)}/files`, { method: "POST", body: form });
    if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
    await this.changed();
  }

  /** Here and on the person's other pages. */
  private async changed() {
    this.channel.postMessage("changed");
    await this.load();
  }
}

const folderOf = (p: Listed) => `plugins/${p.manifest.identifier}/`;
function identifierIn(o: ProjectPlugins["plugins"][number]) {
  const m = readManifest(o.manifest);
  return m.ok ? m.manifest.identifier : null;
}
