// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A running plugin's way to the design (plans/m18-plugins.md, "The design API"). It sends what a KiCad plugin sends, an
// ApiRequest, and gets KiCad's ApiResponse: the page reads neither. The core runs it (core-harness/src/plugin_request.h)
// and says beside the answer what changed, which goes to everyone as an edit of the person's, with the plugin's name.
//
// Where the project has agents' edits reviewed, a plugin's are too: the core holds what it writes, and once it has
// stopped writing, all of that is one proposal.

import type { CoreClient } from "../client";
import type { Document } from "../../../plugins/api/src/layers";
import type { CollabSession } from "../collab/session";
import type { Picking } from "../schematic/place-picker";
import type { Circuit, CircuitOptions } from "../../../plugins/api/src/circuit";
import type { PluginAnswer, PluginFindings, WantedFile } from "../protocol";
import { Refusal } from "./host";
import type { LayerPlace, PaintSheets } from "./layers";
import { LIMITS } from "./limits";
import { readFindings } from "./marks";

/** A document that is open on the page. */
export interface OpenDesign extends LayerPlace {
  session: CollabSession;
  selection(): string[];
  select(kiids: string[]): Promise<unknown>;
  /** What a plugin found goes into the rules checker's list (null: it's there already). @a show: open that. */
  found(findings: PluginFindings | null, show: boolean): Promise<void>;
  /** Let the person pick places on it; what is returned ends that. (Only a schematic has it) */
  pick?(o: Picking): Promise<() => void>;
}

/** What the page has for its plugins. */
export interface Designs {
  core: CoreClient;
  /** What is open, the one the person works on first. */
  open(): OpenDesign[];
  /** Do agents' edits wait for review here? */
  reviewed(): Promise<boolean>;
  /** What lies on the board in the 3D view (null: nothing). */
  on3d(paint: PaintSheets | null): void;
  /** A file of the project's, or of KiCad's own beside its symbol libraries; null: there is none. */
  modelFile(file: WantedFile): Promise<ArrayBuffer | null>;
  /** Hears when the canvases on screen are others. */
  onView(heard: () => void): void;
  say(text: string): void;
  /** Once the page's documents are open, or can't be. */
  opened(): Promise<unknown>;
}

/** Nothing written for this long: what is held for review becomes a proposal, ms. */
const PROPOSE_AFTER_MS = 1500;
/** An edit waits this long for a drag to end, before the plugin is told that the person is busy, ms. */
const MOVING_MS = 10_000;
const LOOK_AGAIN_MS = 50;
/** Whether edits wait for review is asked again after this long, ms. */
const REVIEW_MS = 30_000;
/** Edits that come this close together are told as one, ms. */
const CHANGED_AFTER_MS = 250;

/** What a plugin asks of a circuit. */
function readOptions(body: unknown): CircuitOptions {
  const o = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const { command, voltages, currents, power, events } = o;
  if (command !== undefined && (typeof command !== "string" || command.length > 1000)) throw new Refusal("bad-request", '"command" must be a text of up to 1000 characters');
  for (const [key, value] of Object.entries({ voltages, currents, power, events }))
    if (value !== undefined && typeof value !== "boolean") throw new Refusal("bad-request", `"${key}" must be true or false`);
  return JSON.parse(JSON.stringify({ command, voltages, currents, power, events })) as CircuitOptions;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class DesignAccess {
  /** Its commits are kept by this name. */
  private readonly client = crypto.randomUUID();
  private used = false;
  private reviewed = Promise.resolve(false);
  private reviewedAt = -Infinity;
  /** The documents that it has a commit open on. */
  private readonly open = new Set<CollabSession>();
  private changed = 0;
  private most = LIMITS.itemsChanged;
  private asking: Promise<boolean> | null = null;
  private quiet: ReturnType<typeof setTimeout> | undefined;
  /** The board that has something held for review. */
  private holds: OpenDesign | null = null;
  /** Of what is held: so many are counted already. */
  private counted = 0;
  private readonly name: string;
  /** The documents that it's told about when they change. */
  private readonly watched = new Map<CollabSession, { own: number; at: number; timer: ReturnType<typeof setTimeout> | undefined; stop(): void }>();
  private tell: ((document: Document) => void) | null = null;
  /** The person asked for what it does now: what it finds then is shown to them. */
  private asked = false;
  /** The model files that its circuits had. */
  private readonly models = new Map<string, WantedFile>();

  /** @a mayWrite: the person allowed it. @a more: asks the person whether it may go on. */
  constructor(
    private readonly page: Designs,
    private readonly plugin: { key: string; name: string },
    private readonly mayWrite: boolean,
    private readonly more: (changed: number) => Promise<boolean>,
  ) {
    this.name = plugin.name;
  }

  /** @a tell it when somebody (the person too) has changed a document. What it changed itself it knows. */
  watch(tell: (document: Document) => void) {
    this.tell = tell;
    this.watchOpen();
  }

  private watchOpen() {
    if (!this.tell) return;
    for (const { kind, session } of this.page.open()) {
      if (this.watched.has(session)) continue;
      // (An edit's own number, once the server has given it one, is the one it was waiting for: the sum stays)
      const version = () => session.serverSeq + session.pendingCount;
      const w = { own: 0, at: version(), timer: undefined as ReturnType<typeof setTimeout> | undefined, stop: () => {} };
      const stop = session.onChange(() => {
        w.timer ??= setTimeout(() => {
          w.timer = undefined;
          const at = version() - w.own;
          if (at === w.at) return;
          w.at = at;
          this.tell?.(kind);
        }, CHANGED_AFTER_MS);
      });
      w.stop = () => {
        stop();
        clearTimeout(w.timer);
      };
      this.watched.set(session, w);
    }
  }

  /** What it found wrong with the design. */
  async found(body: unknown) {
    let f;
    try {
      f = readFindings(body);
    } catch (e) {
      throw new Refusal("bad-request", (e as Error).message);
    }
    const design = this.document(f.document);
    const findings = f.findings.map(({ at, ...rest }) => ({ ...rest, ...(at ? { x: at[0], y: at[1] } : {}) }));
    await design.found({ plugin: this.plugin.key, name: this.name, findings }, this.asked);
    this.asked &&= !findings.length;
  }

  /** The open document of a kind. */
  document(kind: Document) {
    const design = this.page.open().find((d) => d.kind === kind);
    if (!design) throw new Refusal("failed", `No ${kind} is open`);
    return design;
  }

  /** Run @a request (an ApiRequest's bytes); what the core answers (an ApiResponse's). */
  async request(request: Uint8Array | undefined, signal: AbortSignal): Promise<Uint8Array> {
    if (!request?.length) throw new Refusal("bad-request", "The request is missing");
    if (this.changed >= this.most && !(await (this.asking ??= this.goOn()))) throw new Refusal("not-allowed", "The person stopped it");
    this.watchOpen();
    const open = this.page.open();
    if (!open.length) throw new Refusal("failed", "No design is open");
    let answer: PluginAnswer;
    for (const design of open) {
      answer = await this.ask(design, request, signal);
      if (!answer.unhandled) break;
    }
    return answer!.response;
  }

  /** The schematic as a circuit for a simulator, with the model files that it names, as they are in the project now. */
  async circuit(body: unknown): Promise<Circuit> {
    const { session } = this.document("schematic");
    const options = readOptions(body);
    const absent = new Set<string>();
    let wants = [...this.models.values()];
    for (;;) {
      const files: Record<string, ArrayBuffer> = {};
      await Promise.all(
        wants.map(async (w) => {
          const data = await this.page.modelFile(w);
          if (data) files[w.path] = data;
          else absent.add(w.path);
          if (data) this.models.set(w.path, w);
          else this.models.delete(w.path);
        }),
      );
      const r = await session.exclusive(() => this.page.core.request("sharedcopper.sim.v1.Circuit", { options: { ...options, absent: [...absent] }, files }, Object.values(files)));
      if (!r.wants) return r;
      wants = r.wants;
    }
  }

  /** An action starts. @a asked: the person's. */
  begin(asked: boolean) {
    this.asked = asked;
    this.reviewedAt = -Infinity;
  }

  /** Do its edits wait for review? One commit is all one or the other, and so is one proposal. */
  private review() {
    if (!this.mayWrite || this.open.size || performance.now() - this.reviewedAt < REVIEW_MS) return this.reviewed;
    this.reviewedAt = performance.now();
    return (this.reviewed = this.reviewed.then(async (was) => {
      const now = await this.page.reviewed();
      if (was && !now) await this.propose();
      return now;
    }));
  }

  private async goOn() {
    const yes = await this.more(this.changed);
    if (yes) this.most = this.changed + LIMITS.itemsChanged;
    this.asking = null;
    return yes;
  }

  private async ask(design: OpenDesign, request: Uint8Array, signal: AbortSignal): Promise<PluginAnswer> {
    const { session } = design;
    const review = await this.review();
    const why = session.readOnly ? "the person who runs this plugin may only view this design" : review && design.kind === "schematic" ? "edits to this project wait for review, and a schematic's can't yet" : undefined;
    const run = (moving: boolean) => {
      signal.throwIfAborted();
      return this.page.core.request("sharedcopper.plugin.v1.Request", {
        document: design.kind,
        request,
        ask: { client: this.client, write: this.mayWrite && !why, why, hold: review, moving, selection: design.selection(), sheet: design.sheet?.(), plugin: this.plugin.key, name: this.name },
      });
    };
    this.used = true;
    const until = performance.now() + MOVING_MS;
    let answer = await session.pluginRequest(this.name, run);
    while (answer.moving && performance.now() < until) {
      await pause(LOOK_AGAIN_MS);
      answer = await session.pluginRequest(this.name, run);
    }
    if (answer.open) this.open.add(session);
    else this.open.delete(session);
    const watched = this.watched.get(session);
    if (watched && answer.ops.length) watched.own++;
    this.changed += answer.ops.length;
    if (answer.held !== undefined) {
      this.changed += Math.max(0, answer.held - this.counted);
      this.counted = answer.held;
      this.holds = design;
      clearTimeout(this.quiet);
      if (answer.held && !answer.open) this.quiet = setTimeout(() => void this.propose(), PROPOSE_AFTER_MS);
    }
    if (answer.select) await design.select(answer.select);
    if (answer.findings) {
      await design.found(null, this.asked);
      this.asked = false;
    }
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
    this.tell = null;
    for (const w of this.watched.values()) w.stop();
    this.watched.clear();
    if (!this.used) return;
    await this.propose();
    await this.page.core.request("sharedcopper.plugin.v1.Forget", { client: this.client });
  }
}
