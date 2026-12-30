// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The plugins of a page: which there are (list.ts), their actions in the menu, and those that run (running.ts).

import type { MenuItem } from "../collab/menu";
import type { Designs } from "./design";
import { Kept } from "./keep";
import { PluginList, type Installed, type Listed, type PluginProject } from "./list";
import type { Running } from "./running";

/** In this tab: the keys of the plugins that run while it is in sight. Still there after a reload: the page ended with them. */
const RUNNING = "sharedcopper-plugins-running";

const listed = (p: Installed): p is Listed => "from" in p;

function ranBefore(): string[] {
  try {
    return JSON.parse(sessionStorage.getItem(RUNNING) ?? "[]") as string[];
  } catch {
    return [];
  }
}

export class Plugins {
  /** Those that ran when this page last ended (it stopped answering, or had no memory left), until they're off. */
  private before = ranBefore();
  private readonly running = new Map<string, Running>();

  /** Files that the schematic's simulations are made of have changed. */
  simulationsChanged() {
    for (const r of this.running.values()) r.design.filesChanged();
  }

  readonly list: PluginList;

  /** @a user: who is signed in ("" for nobody): what a plugin keeps is that person's. */
  constructor(
    private readonly user: () => string,
    project: () => PluginProject | null,
    private readonly designs: Designs,
  ) {
    this.list = new PluginList(user, project);
    // One that was turned off, removed, or changed ends
    this.list.onChange(() => {
      for (const r of [...this.running.values()]) if (listed(r.plugin) && !this.list.on.some((p) => p.key === r.plugin.key && p.version === r.plugin.version)) r.end();
    });
    document.addEventListener("visibilitychange", () => this.mark());
    addEventListener("pagehide", () => this.mark(false));
    addEventListener("pageshow", () => this.mark());
  }

  /** What there is for whoever is signed in, and in the project that is open now. */
  async load() {
    await this.list.load();
    const [there, not] = [true, false].map((yes) => this.before.filter((key) => !!this.list.find(key) === yes));
    this.before = not;
    const off = (await Promise.all(there.map((key) => this.list.stopped(key)))).flatMap((p) => (p ? [p.manifest.name] : []));
    // (Opening the page's documents says more than one thing in the same place)
    if (off.length) void this.designs.opened().then(() => this.designs.say(`This tab closed unexpectedly while ${new Intl.ListFormat("en-US").format(off)} ${off.length > 1 ? "were" : "was"} running, so ${off.length > 1 ? "they are" : "it is"} off now. Turn ${off.length > 1 ? "them" : "it"} on again in Plugins`));
  }

  /** (A page that isn't in sight may be ended to save memory, and nothing is wrong then) */
  private mark(here = !document.hidden) {
    try {
      if (here && this.running.size) sessionStorage.setItem(RUNNING, JSON.stringify([...this.running.keys()]));
      else sessionStorage.removeItem(RUNNING);
    } catch {
      // (No storage: nothing is said of it then)
    }
  }

  /** The actions of what there is for a page that shows @a scopes ("pcb", "schematic", ...). */
  menu(scopes: string[]): MenuItem[] {
    return this.list.on.flatMap(({ key, manifest: m }) =>
      m.actions.filter((a) => !m.symbol.includes(a.identifier) && (!a.scopes.length || a.scopes.some((s) => scopes.includes(s)))).map((a) => ({ id: `plugin:${key}:${a.identifier}`, label: a.name })),
    );
  }

  /** The actions for one selected symbol. */
  forSymbol(): { id: string; label: string; run(): void }[] {
    return this.list.on.flatMap((p) => p.manifest.actions.filter((a) => p.manifest.symbol.includes(a.identifier)).map((a) => ({ id: `plugin:${p.key}:${a.identifier}`, label: a.name, run: () => void this.run(p, a.identifier) })));
  }

  /** What was picked in the menu. */
  choose(id: string) {
    const [, key, action] = id.split(":");
    const p = this.list.on.find((o) => o.key === key);
    if (p) void this.run(p, action);
  }

  /** Run those that check a page of @a scope, one after the other: what they find goes beside the rules checker's. */
  async check(scope: "pcb" | "schematic") {
    for (const p of this.list.on) {
      for (const a of p.manifest.actions) {
        if (p.manifest.checks.includes(a.identifier) && (!a.scopes.length || a.scopes.includes(scope))) await this.run(p, a.identifier, false);
      }
    }
  }

  /** @a asked: the person did. */
  async run(plugin: Installed, action: string, asked = true) {
    const code = await import("./running").catch((e) => this.designs.say(`Couldn't load ${plugin.manifest.name}: ${(e as Error).message}`));
    if (!code) return;
    const { key } = plugin;
    let r = this.running.get(key);
    if (r) asked && r.focus();
    else {
      r = new code.Running(
        plugin,
        new Kept(this.user(), key),
        this.designs,
        !asked,
        (ended) => {
          if (this.running.get(key) === ended) this.running.delete(key);
          this.mark();
        },
        (again) => void this.run(plugin, again),
      );
      this.running.set(key, r);
      this.mark();
    }
    await r.run(action, asked);
  }
}
