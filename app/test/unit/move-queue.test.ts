// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pointer's moves on their way to a tool in the core (app/src/collab/route.ts MoveQueue): only the latest is sent, and
// none gets into the middle of a click.

import { expect, test } from "bun:test";
import { MoveQueue } from "../../src/collab/route";

const later = () => new Promise<void>((r) => setTimeout(r, 1));
const at = (x: number) => ({ x, y: 0 });

test("the latest move is sent once the one before it is done", async () => {
  const sent: number[] = [];
  const q = new MoveQueue(async (p) => {
    sent.push(p.x);
    await later();
  });
  for (const x of [1, 2, 3]) q.push(at(x));
  await q.flush();
  expect(sent).toEqual([1, 3]);
});

test("a move made during a click waits for its end", async () => {
  const sent: string[] = [];
  const q = new MoveQueue(async (p) => {
    sent.push(`move ${p.x}`);
    await later();
  });
  q.push(at(1));
  q.push(at(2)); // (the way to the click)
  const click = q.step(async () => {
    sent.push("move to the click");
    await later();
    sent.push("click");
    return "done";
  });
  q.push(at(3)); // (on to the next)
  q.push(at(4));
  expect(await click).toBe("done");
  await q.flush();
  expect(sent).toEqual(["move 1", "move to the click", "click", "move 4"]);
});

test("a step that fails lets the moves go on", async () => {
  const sent: number[] = [];
  const q = new MoveQueue(async (p) => void sent.push(p.x));
  await q.step(async () => { q.push(at(5)); throw new Error("no"); }).catch(() => undefined);
  await q.flush();
  expect(sent).toEqual([5]);
});
