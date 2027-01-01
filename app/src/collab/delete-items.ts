// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's Interactive Delete Tool, in each editor: what a click would delete is bright under the pointer, and a click
// deletes it, one commit each, until Esc. The core says what that is (Deletable), by KiCad's own rules; a locked item
// stays. A finger that is held down shows it too, and lifting it is the click.

import type { Point } from "../coords";
import type { ToolHandler } from "../view";
import { MoveQueue } from "./route";

/** What a click deletes there; without a kiid, nothing is there. */
export interface Deletable {
  kiid?: string;
  locked?: boolean;
}

export interface DeleteDeps {
  /** What is there, bright from now on; null: nothing is bright any more. */
  deletable(at: Point | null): Promise<Deletable>;
  /** Delete it; what went wrong, if anything did. */
  remove(kiid: string, at: Point): Promise<string | undefined>;
  status(text: string): void;
}

export const DELETE_HINT = "Delete Items: click an item to delete it.";

export class DeleteItems implements ToolHandler {
  private readonly moves: MoveQueue;

  constructor(private readonly d: DeleteDeps) {
    this.moves = new MoveQueue(async (p) => {
      await d.deletable(p);
    });
  }

  press() {
    return Promise.resolve(false);
  }

  dragMove() {}

  dragEnd() {}

  hover(at: Point) {
    this.moves.push(at);
  }

  click(at: Point) {
    return this.moves.step(async () => {
      const { kiid, locked } = await this.d.deletable(at);
      if (!kiid) return this.d.status("Nothing there to delete.");
      if (locked) return this.d.status("This item is locked. Unlock it to delete it.");
      await this.d.deletable(null);
      this.d.status((await this.d.remove(kiid, at)) ?? "Deleted. Undo brings it back.");
    });
  }

  /** The tool is over: nothing is bright any more. */
  async stop() {
    this.moves.clear();
    await this.moves.flush();
    await this.d.deletable(null);
  }
}
