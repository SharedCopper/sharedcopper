// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a Python program's windows (wx/) have of the app: they are shown as its panels, and what a person does in them is
// taken in one after the other, when the program asks for the next. With each window goes the number of the last input that
// it has taken in, so that the app keeps what was typed since (PanelInput, "n").

import type { PanelInput } from "../../api/src/views";
import { ask, on, Refused } from "../../api/src/port";

interface PyCallable {
  callPromising(): Promise<unknown>;
}

const inputs: { said: string; moves?: string }[] = [];
/** Programs that wait for the next one. */
const waiting: ((input: string | undefined) => void)[] = [];
/** Something happened while none waited. */
let woken = false;
/** Its windows that are on the page. */
const shown = new Set<string>();

/** @a moves: the drawing that the pointer moves over; where it was before doesn't matter to a program that is behind. */
function hear(said: string, moves?: string) {
  const next = waiting.shift();
  if (next) return next(said);
  if (moves !== undefined && inputs.at(-1)?.moves === moves) inputs.pop();
  inputs.push({ said, moves });
}

/** What a person did, for wx/_events.py (Loop.take). */
const took = ({ panel, id, n, kind, value, at }: PanelInput) =>
  hear(JSON.stringify({ window: panel, id, n, kind, value: at ? [at.x, at.y, at.clicks] : value }), kind === "move" ? `${panel} ${id}` : undefined);
on.set("panel.input", (body) => took(body as PanelInput));
on.set("panel.closed", (body) => {
  const { panel } = body as { panel: string };
  if (shown.delete(panel)) hear(JSON.stringify({ window: panel, kind: "close" }));
});

/** @a problem: say what is wrong to the person who has the plugin. @a opens: the program has windows of its own. */
export const windows = (problem: (text: string) => void, opens: () => void) => ({
  opens,
  problem,

  /** Show the window @a key as @a what says (_view.py), or as it is now. */
  show(key: string, what: string) {
    opens();
    shown.add(key);
    ask("panel.show", { panel: key, ...(JSON.parse(what) as object) }).catch((e: Error) => problem(`A window couldn't be shown: ${e.message}`));
  },

  close(key: string) {
    if (shown.delete(key)) void ask("panel.close", { panel: key });
  },

  /** The next thing that a person did; undefined (Python's None): nothing, for @a ms (under 0: until something else happens). */
  next(ms: number): Promise<string | undefined> {
    return new Promise((resolve) => {
      // (Also with something there: what the app sent meanwhile is heard first, and the app hears that the program lives)
      setTimeout(() => {
        const input = inputs.shift()?.said;
        if (input !== undefined || woken || ms === 0) {
          if (input === undefined) woken = false;
          return resolve(input);
        }
        const done = (said: string | undefined) => {
          clearTimeout(timer);
          resolve(said);
        };
        const timer =
          ms > 0
            ? setTimeout(() => {
                waiting.splice(waiting.indexOf(done), 1);
                resolve(undefined);
              }, ms)
            : undefined;
        waiting.push(done);
      });
    });
  },

  /** There is something to do for the program that waits. */
  wake() {
    if (!waiting.length) woken = true;
    for (const w of waiting.splice(0)) w(undefined);
  },

  /** Run a thread (_box.py), from the next turn on. */
  thread(program: PyCallable) {
    setTimeout(() => program.callPromising().catch((e: Error) => problem(e.message)));
  },

  /** A file that the person chooses; `said`: "" (it's there), "press" (the browser wants something pressed first), or "none". */
  async open(accept: string) {
    try {
      const { body, data } = await ask("file.open", { accept: JSON.parse(accept) as string[] });
      return data ? { said: "", name: (JSON.parse(body!) as { name: string }).name, data } : { said: "none" };
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      if (e.code !== "not-allowed") problem(e.message);
      return { said: e.code === "not-allowed" ? "press" : "none" };
    }
  },

  async copy(text: string) {
    try {
      await ask("clipboard.write", { text });
      return true;
    } catch (e) {
      problem(`Can't copy: ${(e as Error).message}`);
      return false;
    }
  },
});
