// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A plugin that runs: its box, what it can call, and its panels. It starts with its first action and ends when its last
// panel is closed. Loaded with the first plugin that runs.

import { PluginHost, Refusal, type Method } from "./host";
import type { Kept } from "./keep";
import { LIMITS } from "./limits";
import { netFetch } from "./net";
import { PluginPanel } from "./panel";
import type { Installed } from "./plugins";
import { readPanel } from "./view";

/** A plugin without a panel is let go after this long, ms (it may be about to open one). */
const IDLE_MS = 1500;

const fields = (body: unknown) => (typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {});
const wanted = (body: unknown, key: string, most: number) => {
  const v = fields(body)[key];
  if (typeof v !== "string" || !v || v.length > most) throw new Refusal("bad-request", `"${key}" must be a text of up to ${most} characters`);
  return v;
};
const free = () => null;

/** One that runs. */
export class Running {
  readonly plugin: Installed;
  private readonly panels = new Map<string, PluginPanel>();
  /** The window that is there until its first panel comes. */
  private first: PluginPanel | null;
  private readonly host: Promise<PluginHost>;
  private started: PluginHost | null = null;
  private action = "";
  private busy = 0;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private over = false;

  constructor(
    plugin: Installed,
    kept: Kept,
    private readonly onEnd: (r: Running) => void,
    private readonly again: (action: string) => void,
  ) {
    this.plugin = plugin;
    this.first = this.window();
    this.host = this.start(kept);
    this.host.catch((e) => this.end(e instanceof Error ? e.message : String(e)));
  }

  private window(): PluginPanel {
    const panel: PluginPanel = new PluginPanel({
      plugin: this.plugin.manifest,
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
      visible: () => !document.hidden && this.panels.size > 0,
    });
    this.started = host;
    await host.start();
    return host;
  }

  /** Run one of its actions. */
  async run(action: string) {
    this.action = action;
    this.busy++;
    try {
      const host = await this.host;
      await host.call("action.run", { action });
    } catch (e) {
      // (What ended it was said by end())
      if (this.over) return;
      const why = `${this.plugin.manifest.name}: ${(e as Error).message}`;
      if (this.first) this.end(why);
      else console.warn(why);
    } finally {
      this.busy--;
      this.rest();
    }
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

  /** End it, unless there is something left of it to see or to do. */
  private rest() {
    clearTimeout(this.idle);
    if (this.over || this.panels.size) return;
    this.idle = setTimeout(() => !this.busy && !this.panels.size && this.end(), IDLE_MS);
  }

  /** @a why: it failed, and what to say about it. */
  end(why?: string) {
    if (this.over) return;
    this.over = true;
    clearTimeout(this.idle);
    this.started?.end();
    for (const p of [this.first, ...this.panels.values()]) {
      if (why) p?.ended(why);
      else p?.close();
    }
    this.onEnd(this);
  }
}
