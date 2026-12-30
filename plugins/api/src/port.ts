// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The plugin's side of the port to the app (app/src/plugins/host.ts has the other).

/** What the app refused: `code` is "not-allowed", "bad-request", "busy", or "failed". */
export class Refused extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface Message {
  t: "call" | "reply" | "event";
  id?: number;
  method?: string;
  body?: string;
  data?: Uint8Array<ArrayBuffer>;
  error?: { code: string; message: string };
}

/** What hears the app's events of other parts of the package than index.ts. */
export const on = new Map<string, (body: unknown) => void>();

let port: MessagePort | undefined;
let calls = 0;
const waiting = new Map<number, { resolve(m: Message): void; reject(e: Error): void }>();

export function send(m: Message, give: Transferable[] = []) {
  port!.postMessage(m, give);
}

/** Call the app. @a gives: @a data is all of its buffer, and nobody needs it here any more. */
export function ask(method: string, body?: unknown, data?: Uint8Array, gives = false): Promise<Message> {
  return new Promise((resolve, reject) => {
    const id = ++calls;
    waiting.set(id, { resolve, reject });
    // (Bytes go with all of their buffer: only these)
    const bytes = data && (gives ? (data as Uint8Array<ArrayBuffer>) : new Uint8Array(data));
    send({ t: "call", id, method, body: JSON.stringify(body), ...(bytes ? { data: bytes } : {}) }, bytes ? [bytes.buffer] : []);
  });
}

/** Wait for the app to give the plugin its port. @a hear: its calls and events. */
export function listen(ready: () => void, hear: (m: Message) => void) {
  self.onmessage = (e: MessageEvent) => {
    if (port || !e.ports[0]) return;
    port = e.ports[0];
    port.onmessage = ({ data }) => {
      const m = data as Message;
      if (m.t !== "reply") return hear(m);
      const w = waiting.get(m.id!);
      waiting.delete(m.id!);
      if (m.error) w?.reject(new Refused(m.error.code, m.error.message));
      else w?.resolve(m);
    };
    ready();
  };
}
