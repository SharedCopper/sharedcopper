// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The plugins of a page: which there are, their actions in the menu, and those that run (running.ts).

import { ours } from "virtual:sharedcopper-plugins";
import type { MenuItem } from "../collab/menu";
import type { Designs } from "./design";
import { Kept } from "./keep";
import { readManifest, type Manifest, type Permission } from "./manifest";
import type { Running } from "./running";

/** A plugin that the person has. */
export interface Installed {
  manifest: Manifest;
  allowed: Permission[];
  script(): Promise<string>;
  /** A file of its package. */
  file(path: string): Promise<Uint8Array<ArrayBuffer>>;
}

export class Plugins {
  private readonly running = new Map<string, Running>();
  /** Those that come with the app. */
  readonly ours: Installed[];

  /** @a user: who is signed in ("" for nobody): what a plugin keeps is that person's. */
  constructor(
    private readonly user: () => string,
    private readonly designs: Designs,
  ) {
    this.ours = ours.map((p) => {
      const m = readManifest(p.manifest);
      if (!m.ok) throw new Error(m.error);
      return {
        manifest: m.manifest,
        allowed: m.manifest.permissions,
        script: p.script,
        file: async (path) => {
          if (!Object.hasOwn(p.files, path)) throw new Error(`There is no ${path} in the package`);
          const r = await fetch(p.files[path]);
          if (!r.ok) throw new Error(`${path} didn't load (${r.status})`);
          return new Uint8Array(await r.arrayBuffer());
        },
      };
    });
  }

  /** The actions of what there is for a page of @a scope ("pcb", "schematic", ...). */
  menu(scope: string): MenuItem[] {
    return this.ours.flatMap(({ manifest: m }) =>
      m.actions.filter((a) => !a.scopes.length || a.scopes.includes(scope)).map((a) => ({ id: `plugin:${m.identifier}:${a.identifier}`, label: a.name })),
    );
  }

  /** What was picked in the menu. */
  choose(id: string) {
    const [, plugin, action] = id.split(":");
    const p = this.ours.find((o) => o.manifest.identifier === plugin);
    if (p) void this.run(p, action);
  }

  /** Run those that check a page of @a scope, one after the other: what they find goes beside the rules checker's. */
  async check(scope: "pcb" | "schematic") {
    for (const p of this.ours) {
      for (const a of p.manifest.actions) {
        if (p.manifest.checks.includes(a.identifier) && (!a.scopes.length || a.scopes.includes(scope))) await this.run(p, a.identifier, false);
      }
    }
  }

  /** @a asked: the person did. */
  async run(plugin: Installed, action: string, asked = true) {
    const code = await import("./running").catch((e) => this.designs.say(`${plugin.manifest.name} didn't load: ${(e as Error).message}`));
    if (!code) return;
    const id = plugin.manifest.identifier;
    let r = this.running.get(id);
    if (r) asked && r.focus();
    else {
      r = new code.Running(
        plugin,
        new Kept(this.user(), id),
        this.designs,
        !asked,
        (ended) => this.running.get(id) === ended && this.running.delete(id),
        (again) => void this.run(plugin, again),
      );
      this.running.set(id, r);
    }
    await r.run(action, asked);
  }
}
