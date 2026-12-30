// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Plugins view: every plugin that a person has or is offered, what each may do, and a switch. It's in a dialog of the
// editors and in the account's settings. Turning on one that nobody here has checked asks first, in its row.

import "./manage.css";
import { formatBytes } from "../bytes";
import type { CatalogPackage } from "../catalog-types";
import { readDrop } from "../collab/import-plan";
import { icon } from "../icons";
import { askInline, h } from "../pages/ui";
import { openViewDialog } from "../view-dialog";
import type { PluginList, Listed } from "./list";
import type { Permission } from "./manifest";
import { readPackage, type Bytes, type PluginPackage } from "./package";
import type { CatalogOrigin } from "./store";

const hosts = (permissions: Permission[]) => permissions.flatMap((p) => (p.startsWith("net:") ? [p.slice(4)] : []));
const both = new Intl.ListFormat("en-US", { type: "conjunction" });

/** What @a permissions let a plugin do, a sentence for each. */
export function mayDo(permissions: Permission[]): string[] {
  const has = (p: Permission) => permissions.includes(p);
  const to = hosts(permissions);
  return [
    ...(has("design:write") ? ["Read and change the project you run it in"] : has("design:read") ? ["Read the project you run it in"] : []),
    ...(to.length ? [`Send data to ${both.format(to)}, and receive data from there`] : []),
    ...(has("files") ? ["Open files you choose, and download files to your computer"] : []),
    ...(has("clipboard") ? ["Copy to your clipboard"] : []),
  ];
}

/** What follows from them, in a sentence each. */
function meaning({ manifest: { permissions } }: Listed): string[] {
  const to = hosts(permissions);
  const sends = [...(permissions.includes("design:read") || permissions.includes("design:write") ? ["your design"] : []), ...(permissions.includes("files") ? ["the files you open with it"] : [])];
  return [
    ...(sends.length && to.length ? [`This means it can send ${both.format(sends)} to ${both.format(to)}.`] : []),
    ...(permissions.includes("design:write") ? ["Its changes to the board and schematic show your name and the plugin's in the history, and you can undo them."] : []),
  ];
}

const SECTIONS: [Listed["from"], string][] = [
  ["project", "From this project"],
  ["own", "Installed by you"],
  ["ours", "Built in"],
];

export class PluginsView {
  readonly el = h("div", { className: "plugins-view" });
  private readonly rows = h("div", { className: "plugins-rows" });
  private readonly status = h("p", { className: "plugins-status", role: "status" });
  /** KiCad's catalog: its plugins that run here, why there are none, or null while they load. "off": this server has none. */
  private catalog: { packages: CatalogPackage[] } | { wrong: string } | "off" | null = null;
  private readonly offers = h("section", { className: "plugins-catalog", "aria-labelledby": "plugins-from-catalog" });
  /** The plugin whose row asks. */
  private asks: string | null = null;
  private readonly stop: () => void;
  /** What the rows show. */
  private shown = "";

  constructor(private readonly list: PluginList) {
    const picker = (folder: boolean) => {
      const input = h("input", { type: "file", hidden: true, accept: folder ? null : ".zip", webkitdirectory: folder, "aria-label": folder ? "Choose a plugin folder" : "Choose a plugin zip file" });
      input.addEventListener("change", () => {
        const files = [...(input.files ?? [])].map((file) => ({ file, path: file.webkitRelativePath || file.name }));
        input.value = "";
        if (files.length) void this.installFiles(files);
      });
      const text = folder ? "Choose folder…" : "Choose zip file…";
      return [h("button", { type: "button", text, onclick: () => input.click() }), input];
    };
    const install = h(
      "section",
      { className: "plugins-install", "aria-label": "Install a plugin" },
      h("div", {}, h("b", { text: "Install a plugin" }), h("p", { text: "Drop a plugin zip file or folder here, or choose one. It stays in this browser, for you only." })),
      h("div", { className: "plugins-install-buttons" }, ...picker(false), ...picker(true)),
    );
    this.el.append(this.rows, this.offers, install, this.status);
    this.el.addEventListener("dragover", (e) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      install.classList.add("is-over");
    });
    this.el.addEventListener("dragleave", (e) => !this.el.contains(e.relatedTarget as Node | null) && install.classList.remove("is-over"));
    this.el.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      install.classList.remove("is-over");
      if (e.dataTransfer) void readDrop(e.dataTransfer).then((files) => {
        if (files.length) void this.installFiles(files.map(({ file, path }) => ({ file, path: path || file.name })));
      });
    });
    this.stop = list.onChange(() => this.render());
    this.render();
    void this.loadCatalog();
  }

  private async loadCatalog() {
    this.catalog = null;
    this.render();
    try {
      const r = await fetch("/api/catalog/plugins").catch(() => {
        throw new Error("The server can't be reached.");
      });
      const body = (await r.json().catch(() => ({}))) as { packages?: CatalogPackage[]; error?: string };
      if (r.status === 404) this.catalog = "off";
      else if (!body.packages) throw new Error(body.error ?? "KiCad's catalog can't be reached. Try again in a few minutes.");
      else this.catalog = { packages: body.packages };
    } catch (e) {
      this.catalog = { wrong: (e as Error).message };
    }
    this.render();
  }

  /** The catalog's plugins that the person doesn't have. */
  private renderCatalog() {
    const { catalog } = this;
    const title = h("h4", { id: "plugins-from-catalog", text: "In KiCad's catalog" });
    const had = new Set(this.list.all.flatMap((p) => (p.catalog ? [p.catalog.identifier] : [])));
    const packages = catalog && catalog !== "off" && "packages" in catalog ? catalog.packages.filter((p) => !had.has(p.identifier)) : [];
    this.offers.hidden = catalog === "off" || (!!catalog && "packages" in catalog && !packages.length);
    if (!catalog) this.offers.replaceChildren(title, h("p", { className: "plugins-note", text: "Loading…" }));
    else if (catalog !== "off" && "wrong" in catalog)
      this.offers.replaceChildren(title, h("p", { className: "plugins-note" }, h("span", { text: `${catalog.wrong} ` }), h("button", { type: "button", className: "plugin-link", text: "Try again", onclick: () => void this.loadCatalog() })));
    else
      this.offers.replaceChildren(
        title,
        h("p", { className: "plugins-note", text: "Plugins from KiCad's catalog that have been tested in SharedCopper and work." }),
        h("ul", {}, ...packages.map((p) => this.offer(p))),
      );
  }

  private offer(p: CatalogPackage) {
    const about = [p.author, p.license, p.version, p.bytes ? formatBytes(p.bytes) : ""].filter(Boolean).join(" · ");
    const install = h("button", { type: "button", className: "plugin-install", text: "Install", "aria-label": `Install ${p.name}`, "data-control": "install" });
    install.addEventListener("click", () => void this.fromCatalog(p, install));
    return h(
      "li",
      { className: "plugin-row", "data-package": p.identifier },
      h(
        "div",
        { className: "plugin-row-top" },
        h("span", { className: "plugin-row-icon", "aria-hidden": "true" }, icon("plugin")),
        h(
          "div",
          { className: "plugin-row-text" },
          h("b", { text: p.name }),
          h("p", { text: p.description }),
          h("p", {}, h("span", { text: about }), p.url ? " · " : null, p.url ? h("a", { href: p.url, target: "_blank", rel: "noopener noreferrer", text: "Homepage" }) : null),
        ),
        install,
      ),
    );
  }

  private async fromCatalog(p: CatalogPackage, button: HTMLButtonElement) {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    this.say(`Downloading ${p.name}…`);
    try {
      const r = await fetch(`/api/catalog/packages/${encodeURIComponent(p.identifier)}/${p.sha256}`).catch(() => {
        throw new Error("The server can't be reached. Check your connection and try again.");
      });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `Couldn't download ${p.name}. Try again later.`);
      const data = new Uint8Array(await r.arrayBuffer());
      await this.install([{ path: `${p.identifier}.zip`, data }], { identifier: p.identifier, sha256: p.sha256 });
    } catch (e) {
      this.say((e as Error).message, true);
    } finally {
      button.disabled = false;
      button.removeAttribute("aria-busy");
    }
  }

  /** The view is gone. */
  end() {
    this.stop();
  }

  private say(text: string, wrong = false) {
    this.status.textContent = text;
    this.status.classList.toggle("is-wrong", wrong);
  }

  /** Do @a what a person asked for, and say what came of it. */
  private async does(what: () => Promise<string>) {
    this.say("");
    try {
      this.say(await what());
    } catch (e) {
      this.say((e as Error).message, true);
      this.render();
    }
  }

  private async installFiles(files: { file: File; path: string }[]) {
    await this.install(await Promise.all(files.map(async ({ file, path }) => ({ path, data: new Uint8Array(await file.arrayBuffer()) }))));
  }

  private install(files: { path: string; data: Bytes }[], catalog?: CatalogOrigin) {
    return this.does(async () => {
      let pkg: PluginPackage;
      try {
        pkg = await readPackage(files);
      } catch (e) {
        throw new Error(`Couldn't install: ${(e as Error).message}`);
      }
      const { name, identifier } = pkg.manifest;
      const had = this.list.all.find((p) => p.from === "own" && p.key === identifier);
      const p = await this.list.install(pkg, catalog);
      if (p.on) return `${name} updated.`;
      this.ask(p);
      return had?.on ? `${name} updated, and turned off because it asks for more than before. Review that to turn it on again.` : `${name} ${had ? "updated" : "installed"}. Review what it can do to turn it on.`;
    });
  }

  private ask(p: Listed | null) {
    this.asks = p?.key ?? null;
    this.render();
    if (p) this.el.querySelector<HTMLElement>(".plugin-ask button")?.focus();
  }

  private render() {
    // (A list that was read again and is the same leaves the rows alone: one of them may be asking something)
    const shows = JSON.stringify([this.asks, this.list.project, this.list.all.map((p) => [p.key, p.from, p.version, p.on, p.stopped, p.changed, p.catalog?.sha256]), this.catalog]);
    if (shows === this.shown) return;
    this.shown = shows;
    this.renderCatalog();
    // (The focus stays on the control that it was on)
    const at = document.activeElement as HTMLElement | null;
    const [key, control] = [at?.closest<HTMLElement>(".plugin-row")?.dataset.key, at?.dataset.control];
    this.rows.replaceChildren(
      ...SECTIONS.flatMap(([from, title]) => {
        const all = this.list.all.filter((p) => p.from === from);
        if (!all.length) return [];
        const id = `plugins-from-${from}`;
        return [h("section", { "aria-labelledby": id }, h("h4", { id, text: title }), h("ul", {}, ...all.map((p) => this.row(p))))];
      }),
    );
    if (key && control) [...this.rows.querySelectorAll<HTMLElement>(".plugin-row")].find((r) => r.dataset.key === key)?.querySelector<HTMLElement>(`[data-control="${control}"]`)?.focus();
  }

  private row(p: Listed) {
    const { name, description, permissions } = p.manifest;
    const asks = this.asks === p.key && !p.on;
    const can = mayDo(permissions);
    const sw = h("button", { type: "button", role: "switch", className: "plugin-switch", "aria-checked": String(p.on), "aria-label": name, "data-control": "switch" }, h("span", { "aria-hidden": "true" }));
    sw.addEventListener("click", () => {
      if (p.on) return void this.does(async () => (await this.list.turn(p, false), `${name} turned off.`));
      // (What comes with the app is checked)
      if (p.from === "ours") return void this.turnOn(p);
      this.ask(asks ? null : p);
    });
    const note = p.stopped && !p.on ? "Turned off because the tab closed unexpectedly while it was running." : p.changed ? "Updated in this project since you turned it on. Review it to turn it on again." : "";
    return h(
      "li",
      { className: `plugin-row${p.on ? " is-on" : ""}`, "data-key": p.key },
      h(
        "div",
        { className: "plugin-row-top" },
        h("span", { className: "plugin-row-icon", "aria-hidden": "true" }, icon("plugin")),
        h("div", { className: "plugin-row-text" }, h("b", { text: name }), h("p", { text: description }), note ? h("p", { className: "plugin-row-note", text: note }) : null, asks ? null : h("p", { className: "plugin-row-may", text: can.length ? `It can: ${can.map(low).join("; ")}.` : "It can't access your designs, files, or account, or the network." })),
        sw,
      ),
      asks ? this.question(p, can) : null,
      this.actions(p),
    );
  }

  private question(p: Listed, can: string[]) {
    const { name } = p.manifest;
    return h(
      "div",
      { className: "plugin-ask", role: "group", "aria-label": `Turn on ${name}?` },
      h("p", { text: can.length ? `${name} will be able to:` : `${name} asks for no permissions. It can't access your designs, files, or account, or the network.` }),
      can.length ? h("ul", {}, ...can.map((text) => h("li", { text }))) : null,
      ...meaning(p).map((text) => h("p", { text })),
      h("p", { className: "plugin-ask-warning" }, icon("warning"), h("span", { text: `SharedCopper hasn't reviewed this plugin. Turn it on only if you trust ${p.from === "project" ? "it and the people who edit this project" : "where you got it"}.` })),
      h(
        "div",
        { className: "plugin-ask-buttons" },
        h("button", { type: "button", text: "Cancel", onclick: () => this.ask(null) }),
        h("button", { type: "button", className: "is-primary", text: "Turn on", onclick: () => void this.turnOn(p) }),
      ),
    );
  }

  private turnOn(p: Listed) {
    this.asks = null;
    return this.does(async () => {
      await this.list.turn(p, true);
      return `${p.manifest.name} turned on.`;
    });
  }

  private actions(p: Listed) {
    const { name, identifier } = p.manifest;
    const buttons: HTMLElement[] = [];
    const button = (control: string, text: string, prompt: string, confirm: string, run: () => Promise<string>) => {
      const b = h("button", { type: "button", className: "plugin-link", text, "data-control": control });
      b.addEventListener("click", () =>
        askInline(b, b, {
          prompt,
          confirm,
          run: async () => {
            const done = await run();
            this.say(done);
          },
        }),
      );
      buttons.push(b);
    };
    const { project } = this.list;
    if (p.from === "own" && project?.write) {
      const there = this.list.all.find((o) => o.from === "project" && o.manifest.identifier === identifier);
      if (there?.version !== p.version)
        button(
          "offer",
          there ? "Update in this project…" : "Add to this project…",
          there ? `Update ${name} in this project for everyone? Those who use it will need to turn it on again.` : `Add ${name} to this project? Everyone in the project will see it in Plugins, and turns it on for themselves.`,
          there ? "Update" : "Add",
          async () => (await this.list.offerToProject(p), `${name} ${there ? "updated in" : "added to"} this project.`),
        );
    }
    const newer = this.catalog && this.catalog !== "off" && "packages" in this.catalog && this.catalog.packages.find((c) => c.identifier === p.catalog?.identifier && c.sha256 !== p.catalog.sha256);
    if (newer) {
      const b = h("button", { type: "button", className: "plugin-link", text: `Update to ${newer.version}`, "data-control": "update" });
      b.addEventListener("click", () => void this.fromCatalog(newer, b));
      buttons.push(b);
    }
    if (p.from === "own") button("remove", "Remove…", `Remove ${name} and its saved data from this browser?`, "Remove", async () => (await this.list.remove(p), `${name} removed.`));
    if (p.from === "project" && project?.write)
      button("take", "Remove from this project…", `Remove ${name} from this project for everyone?`, "Remove", async () => (await this.list.takeFromProject(p), `${name} removed from this project.`));
    return buttons.length ? h("div", { className: "plugin-row-actions" }, ...buttons) : null;
  }
}

const low = (s: string) => s[0].toLowerCase() + s.slice(1);

/** The view in a dialog, in the editors. */
export function openPluginsDialog(list: PluginList) {
  openViewDialog("Plugins", "plugins-dialog", new PluginsView(list));
  // (Somebody may have added one to the project since)
  void list.load();
}
