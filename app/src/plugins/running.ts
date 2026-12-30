// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A plugin that runs: its box, what it can call, its panels, and its layers. It starts with its first action and ends when
// its last panel is closed and its last layer removed. Loaded with the first plugin that runs.

import { DesignAccess, type Designs } from "./design";
import { PluginHost, Refusal, type Method } from "./host";
import type { Kept } from "./keep";
import { Layers } from "./layers";
import { copyText, openFile, saveFile } from "./files";
import { LIMITS } from "./limits";
import { readLayer } from "./marks";
import { netFetch } from "./net";
import { PluginPanel } from "./panel";
import type { Installed } from "./list";
import { readPanel } from "./view";

/** A plugin without a panel or a layer is let go after this long, ms (it may be about to open one). */
const IDLE_MS = 1500;
/** One that has done something else gets this long to open a panel, too, ms. */
const PANEL_MS = 200;

const fields = (body: unknown) => (typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {});
const wanted = (body: unknown, key: string, most: number) => {
  const v = fields(body)[key];
  if (typeof v !== "string" || !v || v.length > most) throw new Refusal("bad-request", `"${key}" must be a text of up to ${most} characters`);
  return v;
};
const free = () => null;
const read = () => "design:read" as const;

/** All plugins' layers on the page. */
let layers: Layers | null = null;
function layersOf(page: Designs) {
  if (!layers) {
    const all = (layers = new Layers((paint) => page.on3d(paint)));
    page.onView(() => all.arrange());
  }
  return layers;
}

/** One that runs. */
export class Running {
  readonly plugin: Installed;
  private readonly panels = new Map<string, PluginPanel>();
  /** The window that is there until its first panel comes. */
  private first: PluginPanel | null;
  private readonly host: Promise<PluginHost>;
  private readonly design: DesignAccess;
  private readonly layers: Layers;
  private readonly owner: { name: string; gone(layer: string): void };
  /** The person is asked something, and their answer goes here. */
  private question: ((yes: boolean) => void) | null = null;
  private started: PluginHost | null = null;
  private action = "";
  private busy = 0;
  /** It has a layer, or found something. */
  private elsewhere = false;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private over = false;

  constructor(
    plugin: Installed,
    kept: Kept,
    private readonly page: Designs,
    /** The person didn't start it, so it has no window until it opens one. */
    quiet: boolean,
    private readonly onEnd: (r: Running) => void,
    private readonly again: (action: string) => void,
  ) {
    this.plugin = plugin;
    const { manifest, allowed } = plugin;
    const mayWrite = [manifest.permissions, allowed].every((all) => all.includes("design:write"));
    this.design = new DesignAccess(page, { key: plugin.key, name: manifest.name }, mayWrite, (changed) => this.goOn(changed));
    this.layers = layersOf(page);
    this.owner = {
      name: manifest.name,
      gone: (layer) => {
        this.started?.event("layer.closed", { layer });
        this.rest();
      },
    };
    this.first = quiet ? null : this.window();
    this.host = this.start(kept);
    this.host.catch((e) => this.end(e instanceof Error ? e.message : String(e)));
  }

  private window(): PluginPanel {
    const panel: PluginPanel = new PluginPanel({
      plugin: { key: this.plugin.key, name: this.plugin.manifest.name },
      onInput: (m) => this.started?.event("panel.input", m),
      onClose: () => {
        if (panel === this.first || this.over) return this.end();
        this.panels.delete(panel.id!);
        this.started?.event("panel.closed", { panel: panel.id });
        this.rest();
      },
      onStop: () => this.end(`${this.plugin.manifest.name} was stopped`),
      onAgain: () => {
        panel.close();
        this.again(this.action);
      },
    });
    return panel;
  }

  private async start(kept: Kept) {
    const { manifest, allowed } = this.plugin;
    const script = await this.plugin.script();
    if (this.over) throw new Error(`${manifest.name} was closed`);
    const methods: Record<string, Method> = {
      "net.fetch": netFetch,
      "panel.show": { needs: free, run: (body) => this.show(body) },
      "panel.close": {
        needs: free,
        run: (body) => {
          const id = wanted(body, "panel", 200);
          this.panels.get(id)?.close();
          this.panels.delete(id);
          this.rest();
        },
      },
      "keep.get": { needs: free, run: async (body) => ({ body: (await kept.get(wanted(body, "key", 200))) ?? "null" }) },
      "keep.set": {
        needs: free,
        run: async (body) => {
          const value = fields(body).value ?? null;
          await kept.set(wanted(body, "key", 200), value === null ? null : JSON.stringify(value));
        },
      },
      "design.watch": { needs: read, run: () => this.design.watch((document) => this.started?.event("design.changed", { document })) },
      "layer.show": {
        needs: read,
        run: (body) => {
          let layer;
          try {
            layer = readLayer(body);
          } catch (e) {
            console.warn(`${manifest.name}: ${(e as Error).message}`);
            throw new Refusal("bad-request", (e as Error).message);
          }
          this.layers.show(this.owner, layer, this.design.document(layer.document));
          this.elsewhere = true;
          this.rest();
        },
      },
      "layer.close": {
        needs: read,
        run: (body) => {
          this.layers.close(this.owner, wanted(body, "layer", 200));
          this.rest();
        },
      },
      "findings.show": { needs: read, run: (body) => this.design.found(body).then(() => void (this.elsewhere = true)) },
      "design.request": { needs: read, run: async (_, data, signal) => ({ data: await this.design.request(data, signal) }) },
      "design.circuit": { needs: read, run: async (body) => ({ body: JSON.stringify(await this.design.circuit(body)) }) },
      "file.open": { needs: () => "files", run: openFile },
      "file.save": { needs: () => "files", run: saveFile },
      "clipboard.write": { needs: () => "clipboard", run: copyText },
      "package.read": { needs: free, run: async (body) => ({ data: await this.plugin.file(wanted(body, "path", 500)) }) },
    };
    const host = new PluginHost({
      manifest,
      script,
      allowed,
      methods,
      onProblem: (text) => console.warn(`${manifest.name}: ${text}`),
      onEnd: (why) => this.end(why ?? undefined),
      onQuiet: (quiet) => [this.first, ...this.panels.values()].forEach((p) => p?.busy(quiet)),
      visible: () => !document.hidden && (this.panels.size > 0 || !!this.question),
    });
    this.started = host;
    await host.start();
    return host;
  }

  /** Run one of its actions. @a asked: the person did, and sees what comes of it. */
  async run(action: string, asked: boolean) {
    if (asked) this.action = action;
    this.design.begin(asked);
    this.busy++;
    try {
      const host = await this.host;
      await host.call("action.run", { action });
    } catch (e) {
      // (What ended it was said by end())
      if (this.over) return;
      const why = `${this.plugin.manifest.name}: ${(e as Error).message}`;
      if (this.first) this.end(why);
      else if (asked) console.warn(why);
      else this.page.say(why);
    } finally {
      this.busy--;
      this.rest();
    }
  }

  /** It has changed very much: may it go on? */
  private goOn(changed: number): Promise<boolean> {
    // (One that has no window open gets one for the question)
    const panel = this.first ?? [...this.panels.values()].at(-1) ?? (this.first = this.window());
    return new Promise((resolve) => {
      this.question = (yes) => {
        this.question = null;
        resolve(yes);
        if (!yes) this.end(`${this.plugin.manifest.name} was stopped`);
      };
      panel.ask(`${this.plugin.manifest.name} has changed ${changed.toLocaleString()} items. Let it continue?`, (yes) => this.question?.(yes));
    });
  }

  private show(body: unknown) {
    let p;
    try {
      p = readPanel(body);
    } catch (e) {
      console.warn(`${this.plugin.manifest.name}: ${(e as Error).message}`);
      throw new Refusal("bad-request", (e as Error).message);
    }
    let panel = this.panels.get(p.panel);
    if (!panel) {
      if (this.panels.size >= LIMITS.panels) throw new Refusal("bad-request", `A plugin can have ${LIMITS.panels} panels open`);
      panel = this.first ?? this.window();
      this.first = null;
      this.panels.set(p.panel, panel);
      clearTimeout(this.idle);
    }
    panel.show(p);
  }

  /** Bring its windows to the front. */
  focus() {
    for (const p of [this.first, ...this.panels.values()]) p?.focus();
  }

  /** End it when nothing is left of it to see or to do. What it did may be on the canvas or in a list: then the window that
   *  waits for its first panel goes soon. */
  private rest() {
    clearTimeout(this.idle);
    if (this.over || this.panels.size) return;
    const waits = this.first && this.elsewhere;
    if (!waits && this.layers.has(this.owner)) return;
    this.idle = setTimeout(
      () => {
        if (this.busy || this.panels.size) return;
        if (!waits) return this.end();
        this.first?.close();
        this.first = null;
        this.rest();
      },
      waits ? PANEL_MS : IDLE_MS,
    );
  }

  /** @a why: it failed, and what to say about it. */
  end(why?: string) {
    if (this.over) return;
    this.over = true;
    clearTimeout(this.idle);
    this.question?.(false);
    this.started?.end();
    this.layers.close(this.owner);
    void this.design.end();
    if (why && !this.first && !this.panels.size) this.page.say(why);
    for (const p of [this.first, ...this.panels.values()]) {
      if (why) p?.ended(why);
      else p?.close();
    }
    this.onEnd(this);
  }
}
