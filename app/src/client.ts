// SPDX-License-Identifier: AGPL-3.0-or-later
// UI-side end of the core Worker channel: typed requests, notifications and events.

import type { Envelope, Events, Notifications, RequestOf, RequestType, ResponseOf } from "./protocol";

type Listener<T extends keyof Events> = (payload: Events[T]) => void;

/** What the client needs of the core's Worker: the browser's Worker, or a host that runs core.worker.ts elsewhere. */
export interface CorePort {
  postMessage(message: Envelope, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<Envelope>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export class CoreClient {
  private readonly worker: CorePort;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private readonly listeners = new Map<string, Set<(p: unknown) => void>>();

  constructor(port?: CorePort) {
    this.worker = port ?? new Worker(new URL("./core.worker.ts", import.meta.url), { type: "module", name: "kicad-core" });
    this.worker.onmessage = (event: MessageEvent<Envelope>) => this.receive(event.data);
    this.worker.onerror = (event) => {
      const err = new Error(`core worker error: ${event.message}`);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
  }

  request<T extends RequestType>(type: T, payload: RequestOf<T>, transfer: Transferable[] = []): Promise<ResponseOf<T>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ id, type, payload } satisfies Envelope, transfer);
    });
  }

  notify<T extends keyof Notifications>(type: T, payload: Notifications[T]) {
    this.worker.postMessage({ id: 0, type, payload } satisfies Envelope);
  }

  on<T extends keyof Events>(type: T, listener: Listener<T>): () => void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(listener as (p: unknown) => void);
    return () => set.delete(listener as (p: unknown) => void);
  }

  private receive(msg: Envelope) {
    if (msg.id === 0) {
      for (const l of this.listeners.get(msg.type) ?? []) l(msg.payload);
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.error) p.reject(Object.assign(new Error(msg.error), { stack: `Error: ${msg.error}\n    in ${msg.type}\n${(msg.stack ?? "").replace(/^(?!\s*at )[^\n]*\n/, "")}` }));
    else p.resolve(msg.payload);
  }
}
