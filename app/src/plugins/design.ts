// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A running plugin's way to the design (plans/m18-plugins.md, "The design API"). It sends what a KiCad plugin sends, an
// ApiRequest, and gets KiCad's ApiResponse: the page reads neither. The core runs it (core-harness/src/plugin_request.h)
// and says beside the answer what changed, which goes to everyone as an edit of the person's, with the plugin's name.
//
// Where the project has agents' edits reviewed, a plugin's are too: the core holds what it writes, and once it has
// stopped writing, all of that is one proposal.

import type { CoreClient } from "../client";
import type { CollabSession } from "../collab/session";
import type { PluginAnswer } from "../protocol";
import { Refusal } from "./host";
import { LIMITS } from "./limits";

/** A document that is open on the page. */
export interface OpenDesign {
  kind: "board" | "schematic";
  session: CollabSession;
  selection(): string[];
  select(kiids: string[]): Promise<unknown>;
  /** The sheet on screen (a schematic's). */
  sheet?(): string | undefined;
}

/** What the page has for its plugins. */
export interface Designs {
  core: CoreClient;
  /** What is open, the one the person works on first. */
  open(): OpenDesign[];
  /** Do agents' edits wait for review here? */
  reviewed(): Promise<boolean>;
  say(text: string): void;
}

/** Nothing written for this long: what is held for review becomes a proposal, ms. */
const PROPOSE_AFTER_MS = 1500;
/** An edit waits this long for a drag to end, before the plugin is told that the person is busy, ms. */
const MOVING_MS = 10_000;
const LOOK_AGAIN_MS = 50;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class DesignAccess {
  /** Its commits are kept by this name. */
  private readonly client = crypto.randomUUID();
  private used = false;
  private readonly reviewed: Promise<boolean>;
  private changed = 0;
  private most = LIMITS.itemsChanged;
  private asking: Promise<boolean> | null = null;
  private quiet: ReturnType<typeof setTimeout> | undefined;
  /** The board that has something held for review. */
  private holds: OpenDesign | null = null;
  /** Of what is held: so many are counted already. */
  private counted = 0;

  /** @a mayWrite: the person allowed it. @a more: asks the person whether it may go on. */
  constructor(
    private readonly page: Designs,
    private readonly name: string,
    private readonly mayWrite: boolean,
    private readonly more: (changed: number) => Promise<boolean>,
  ) {
    this.reviewed = mayWrite ? page.reviewed() : Promise.resolve(false);
  }

  /** Run @a request (an ApiRequest's bytes); what the core answers (an ApiResponse's). */
  async request(request: Uint8Array | undefined, signal: AbortSignal): Promise<Uint8Array> {
    if (!request?.length) throw new Refusal("bad-request", "The request is missing");
    if (this.changed >= this.most && !(await (this.asking ??= this.goOn()))) throw new Refusal("not-allowed", "The person stopped it");
    const open = this.page.open();
    if (!open.length) throw new Refusal("failed", "No design is open");
    let answer: PluginAnswer;
    for (const design of open) {
      answer = await this.ask(design, request, signal);
      if (!answer.unhandled) break;
    }
    return answer!.response;
  }

  private async goOn() {
    const yes = await this.more(this.changed);
    if (yes) this.most = this.changed + LIMITS.itemsChanged;
    this.asking = null;
    return yes;
  }

  private async ask(design: OpenDesign, request: Uint8Array, signal: AbortSignal): Promise<PluginAnswer> {
    const { session } = design;
    const review = await this.reviewed;
    const why = session.readOnly ? "the person who runs this plugin may only view this design" : review && design.kind === "schematic" ? "edits to this project wait for review, and a schematic's can't yet" : undefined;
    const run = (moving: boolean) => {
      signal.throwIfAborted();
      return this.page.core.request("sharedcopper.plugin.v1.Request", {
        document: design.kind,
        request,
        ask: { client: this.client, write: this.mayWrite && !why, why, hold: review, moving, selection: design.selection(), sheet: design.sheet?.() },
      });
    };
    this.used = true;
    const until = performance.now() + MOVING_MS;
    let answer = await session.pluginRequest(this.name, run);
    while (answer.moving && performance.now() < until) {
      await pause(LOOK_AGAIN_MS);
      answer = await session.pluginRequest(this.name, run);
    }
    this.changed += answer.ops.length;
    if (answer.held !== undefined) {
      this.changed += Math.max(0, answer.held - this.counted);
      this.counted = answer.held;
      this.holds = design;
      clearTimeout(this.quiet);
      if (answer.held && !answer.open) this.quiet = setTimeout(() => void this.propose(), PROPOSE_AFTER_MS);
    }
    if (answer.select) await design.select(answer.select);
    return answer;
  }

  /** What is held for review becomes a proposal. */
  private async propose() {
    clearTimeout(this.quiet);
    const design = this.holds;
    this.holds = null;
    this.counted = 0;
    if (!design) return;
    try {
      const { ops, messages } = await design.session.exclusive(() => this.page.core.request("sharedcopper.plugin.v1.Take", { client: this.client }));
      if (!ops.length) return;
      // (The server compares it with what it has: the person's own edits first)
      await design.session.settled(15_000);
      const res = await fetch(`/api/boards/${encodeURIComponent(design.session.doc)}/proposals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ via: this.name, note: messages.join("\n") || undefined, ops }),
      });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
      this.page.say(`${this.name}'s changes are waiting for review in Proposals`);
    } catch (e) {
      this.page.say(`Couldn't propose ${this.name}'s changes: ${(e as Error).message}`);
    }
  }

  /** The plugin is gone. A commit that it left open is dropped. */
  async end() {
    if (!this.used) return;
    await this.propose();
    await this.page.core.request("sharedcopper.plugin.v1.Forget", { client: this.client });
  }
}
