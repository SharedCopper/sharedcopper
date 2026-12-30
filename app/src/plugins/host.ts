// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A running plugin, from the app's side of its port. Every message is somebody else's: it is looked at before anything
// is done with it, a call is checked against what the person allowed, and what goes over the limits is refused or ends
// the plugin. What the calls do is in the methods given (net.ts has the first).
//
// A message is { t: "call", id, method, body?, data? }, answered by { t: "reply", id, body?, data? } or
// { t: "reply", id, error: { code, message } }, in both directions; or { t: "event", method, body?, data? }, which has
// no answer. `body` is JSON text and `data` bytes, so that a message's size is known without walking through it, and so
// that a plugin on a server could speak the same over a WebSocket. A plugin's first message is the event "ready".

import { startBox, type Box } from "./box";
import { LIMITS } from "./limits";
import type { Manifest, Permission } from "./manifest";

export interface Payload {
  body?: string;
  data?: Uint8Array;
}

/** Why a call was refused: the plugin gets the code and the message. */
export class Refusal extends Error {
  readonly code: "not-allowed" | "bad-request" | "busy" | "failed";
  constructor(code: Refusal["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/** Something a plugin can call. */
export interface Method {
  /** What it needs for this request; null: nothing. Throws when it can't be read. */
  needs(body: unknown): Permission | null;
  run(body: unknown, data: Uint8Array | undefined, signal: AbortSignal): Promise<Payload | void> | Payload | void;
}

export interface HostOptions {
  manifest: Manifest;
  script: string;
  /** What the person allowed; what the manifest doesn't ask for counts for nothing. */
  allowed: Iterable<Permission>;
  methods: Record<string, Method>;
  /** An event of the plugin's (not "ready"). */
  onEvent?(method: string, body: unknown): void;
  /** Something in it threw, for the person who writes it. */
  onProblem?(text: string): void;
  /** It ended; @a why: a sentence for the person, or null when the app ended it. */
  onEnd?(why: string | null): void;
  /** It answers nothing, because its code is busy (@a quiet), or does again. */
  onQuiet?(quiet: boolean): void;
  /** Is it on screen, so that it may take its time? */
  visible?(): boolean;
}

interface Message extends Payload {
  t: "call" | "reply" | "event";
  id?: number;
  method?: string;
  error?: { code: string; message: string };
}

/** @a m as a message, or null when it isn't one. */
function read(m: unknown): Message | null {
  if (typeof m !== "object" || m === null) return null;
  const { t, id, method, body, data, error } = m as Record<string, unknown>;
  if (t !== "call" && t !== "reply" && t !== "event") return null;
  if (t !== "event" && !Number.isSafeInteger(id)) return null;
  if (t !== "reply" && (typeof method !== "string" || method.length > 100)) return null;
  if (body !== undefined && typeof body !== "string") return null;
  if (data !== undefined && !(data instanceof Uint8Array)) return null;
  const e = error as { code?: unknown; message?: unknown } | undefined;
  const failed = t === "reply" && e ? { code: String(e.code).slice(0, 100), message: String(e.message).slice(0, 1000) } : undefined;
  return { t, id: id as number, method: method as string, body, data, error: failed };
}

export class PluginHost {
  readonly manifest: Manifest;
  private readonly o: HostOptions;
  private readonly allowed: Set<Permission>;
  private box: Box | null = null;
  private started: { resolve(): void; reject(e: Error): void } | null = null;
  /** Its calls: those that run, and those that wait. */
  private running = 0;
  private waiting: Message[] = [];
  /** The app's calls of it that have no answer yet. */
  private readonly asked = new Map<number, { resolve(p: { body: unknown; data?: Uint8Array }): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }>();
  private nextId = 1;
  /** The app waits for a sign of life: until the time is up, and after it. */
  private again: ReturnType<typeof setTimeout> | undefined;
  private pulse: { timer: ReturnType<typeof setTimeout>; id: number; quiet: boolean } | null = null;
  /** Messages in the second that began then. */
  private second = { began: 0, messages: 0 };
  private readonly ending = new AbortController();

  constructor(o: HostOptions) {
    this.o = o;
    this.manifest = o.manifest;
    const asks = new Set(o.manifest.permissions);
    this.allowed = new Set([...o.allowed].filter((p) => asks.has(p)));
  }

  get alive() {
    return !!this.box && !this.started;
  }

  /** Start it; settles once it's ready, or can't be. */
  start(): Promise<void> {
    if (this.box) throw new Error("already started");
    return new Promise((resolve, reject) => {
      const late = setTimeout(() => this.end(`${this.manifest.name} didn't start`), LIMITS.startMs);
      const settle = (f: () => void) => {
        clearTimeout(late);
        this.started = null;
        f();
      };
      this.started = { resolve: () => settle(resolve), reject: (e) => settle(() => reject(e)) };
      this.box = startBox(this.o.script, text => {
        this.o.onProblem?.(text);
        if (this.started) this.end(`${this.manifest.name} didn't start: ${text}`);
      });
      this.box.port.onmessage = (e) => this.hear(e.data);
    });
  }

  /** End it. @a why: what to tell the person, when it wasn't their wish. */
  end(why: string | null = null) {
    if (!this.box) return;
    this.box.end();
    this.box = null;
    this.waiting = [];
    const gone = new Error(why ?? `${this.manifest.name} was stopped`);
    this.ending.abort(gone);
    clearTimeout(this.pulse?.timer);
    clearTimeout(this.again);
    this.pulse = null;
    for (const a of this.asked.values()) {
      clearTimeout(a.timer);
      a.reject(gone);
    }
    this.asked.clear();
    this.started?.reject(gone);
    this.o.onEnd?.(why);
  }

  /** Call @a method of the plugin's. */
  call(method: string, body?: unknown, data?: Uint8Array): Promise<{ body: unknown; data?: Uint8Array }> {
    if (!this.alive) return Promise.reject(new Error(`${this.manifest.name} isn't running`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const wait = (): ReturnType<typeof setTimeout> =>
        setTimeout(() => {
          // (On screen, the person ends it when they have waited long enough)
          if (this.o.visible?.()) this.asked.get(id)!.timer = wait();
          else this.end(`${this.manifest.name} was stopped: it didn't answer for ${Math.round(LIMITS.answerMs / 1000)} seconds`);
        }, LIMITS.answerMs);
      this.asked.set(id, { resolve, reject, timer: wait() });
      this.send({ t: "call", id, method, body: body === undefined ? undefined : JSON.stringify(body), data });
      this.listen();
    });
  }

  /** Tell it something. */
  event(method: string, body?: unknown) {
    if (!this.alive) return;
    this.send({ t: "event", method, body: body === undefined ? undefined : JSON.stringify(body) });
    this.listen();
  }

  /** It was given something to do: is it still able to answer? (Every call has an answer, also one it doesn't know.) */
  private listen() {
    clearTimeout(this.again);
    if (this.pulse || !this.alive) return;
    const pulse = { id: this.nextId++, quiet: false, timer: setTimeout(() => ((pulse.quiet = true), this.o.onQuiet?.(true)), LIMITS.quietMs) };
    this.pulse = pulse;
    this.send({ t: "call", id: pulse.id, method: "ping" });
  }

  private alife() {
    const { timer, quiet } = this.pulse!;
    clearTimeout(timer);
    this.pulse = null;
    if (quiet) this.o.onQuiet?.(false);
    // (While it works on something, it may get stuck later)
    if (this.asked.size) this.again = setTimeout(() => this.listen(), LIMITS.quietMs);
  }

  private send(m: Message) {
    this.box?.port.postMessage(m);
  }

  private hear(raw: unknown) {
    if (!this.box) return;
    const now = performance.now();
    if (now - this.second.began > 1000) this.second = { began: now, messages: 0 };
    if (++this.second.messages > LIMITS.messagesPerSecond) return this.end(`${this.manifest.name} was stopped: it sent too many messages`);
    const m = read(raw);
    if (!m) return this.o.onProblem?.("It sent something that isn't a message");
    // (Bytes arrive with all of their buffer)
    const size = (m.body?.length ?? 0) * 2 + (m.data?.buffer.byteLength ?? 0);
    if (size > LIMITS.messageBytes) {
      if (m.t === "call") this.refuse(m.id!, new Refusal("bad-request", "The message is too large"));
      else if (m.t === "reply") this.answered(m.id!, { error: { code: "failed", message: "Its answer is too large" } });
      return;
    }
    if (m.t === "reply") return this.answered(m.id!, m);
    if (m.t === "event") {
      if (m.method === "ready") return this.started?.resolve();
      const body = parse(m.body);
      if (body.ok && !this.started) this.o.onEvent?.(m.method!, body.value);
      return;
    }
    if (this.running < LIMITS.callsAtOnce) void this.serve(m);
    else if (this.waiting.length < LIMITS.callsWaiting) this.waiting.push(m);
    else this.refuse(m.id!, new Refusal("busy", "Too many calls are waiting"));
  }

  private answered(id: number, m: { body?: string; data?: Uint8Array; error?: { code: string; message: string } }) {
    if (id === this.pulse?.id) return this.alife();
    const a = this.asked.get(id);
    if (!a) return;
    this.asked.delete(id);
    clearTimeout(a.timer);
    const body = parse(m.body);
    if (m.error) a.reject(new Error(m.error.message));
    else if (!body.ok) a.reject(new Error("Its answer can't be read"));
    else a.resolve({ body: body.value, data: m.data });
  }

  private refuse(id: number, e: unknown) {
    const error = e instanceof Refusal ? { code: e.code, message: e.message } : { code: "failed", message: String((e as Error)?.message ?? e) };
    this.send({ t: "reply", id, error });
  }

  private async serve(m: Message) {
    this.running++;
    try {
      const method = Object.hasOwn(this.o.methods, m.method!) ? this.o.methods[m.method!] : null;
      if (!method) throw new Refusal("bad-request", `There is no ${m.method}`);
      const body = parse(m.body);
      if (!body.ok) throw new Refusal("bad-request", "The body isn't JSON");
      const needs = method.needs(body.value);
      if (needs && !this.allowed.has(needs)) throw new Refusal("not-allowed", `This needs the permission ${needs}`);
      const r = await method.run(body.value, m.data, this.ending.signal);
      this.send({ t: "reply", id: m.id, body: r?.body, data: r?.data });
    } catch (e) {
      this.refuse(m.id!, e);
    } finally {
      this.running--;
      const next = this.waiting.shift();
      if (next) void this.serve(next);
    }
  }
}

function parse(text: string | undefined): { ok: true; value: unknown } | { ok: false } {
  if (text === undefined) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}
