// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, test } from "bun:test";
import { LoadProgress, openNow, projectParts, STEPS } from "../../src/loading";
import { sizes } from "../../src/wasm-fetch";

describe("the loading screen's progress", () => {
  test("the steps fill the bar", () => {
    expect(Object.values(STEPS).reduce((a, b) => a + b, 0)).toBe(100);
  });

  test("the download moves the bar by bytes, and says how many", () => {
    const p = new LoadProgress("project");
    expect(p.percent).toBe(0);
    expect(p.text).toBe("Downloading KiCad");
    p.download({ received: 2_400_000, total: 9_600_000 });
    expect(p.percent).toBe(STEPS.download / 4);
    expect(p.text).toBe("Downloading KiCad: 2.4 MB of 9.6 MB");
  });

  test("a download of unknown size counts up without moving the bar", () => {
    const p = new LoadProgress("project");
    p.download({ received: 5_000_000, total: null });
    expect(p.percent).toBe(0);
    expect(p.text).toBe("Downloading KiCad: 5.0 MB");
  });

  test("it never goes back, whichever of the core and the document comes first", () => {
    for (const order of [["start", "receive", "open", "draw"], ["receive", "start", "open", "draw"]] as const) {
      const p = new LoadProgress("board");
      p.download({ received: 9, total: 10 });
      let last = p.percent;
      for (const step of order) {
        p.finish(step);
        expect(p.percent).toBeGreaterThan(last);
        last = p.percent;
      }
      expect(last).toBe(100);
    }
  });

  test("the text names what is waited for", () => {
    const p = new LoadProgress("board");
    p.finish("start");
    expect(p.text).toBe("Getting the board");
    p.finish("receive");
    expect(p.text).toBe("Opening the board");
    p.finish("open");
    expect(p.text).toBe("Drawing the board");
  });
});

test("a project's parts", () => {
  expect(projectParts({ sheets: [{ symbols: 1 }], board: null })).toEqual(["1 sheet", "1 symbol"]);
  expect(projectParts({ sheets: [{ symbols: 30 }, { symbols: 12 }], board: "b1" })).toEqual(["2 sheets", "42 symbols", "PCB"]);
});

test("who has it open", () => {
  const who = (...names: string[]) => openNow(names.map((name) => ({ name })));
  expect(who("Alice", "Alice")).toBe("Open now: Alice");
  expect(who("Alice", "Bob")).toBe("Open now: Alice and Bob");
  expect(who("Alice", "Bob", "Carol")).toBe("Open now: Alice, Bob, and Carol");
  expect(who("Alice", "Bob", "Carol", "Dan")).toBe("Open now: Alice, Bob, and 2 others");
});

describe("a download's size", () => {
  test("a compressed one: as sent, and unpacked", () => {
    expect(sizes(new Headers({ "Content-Length": "9", "Content-Encoding": "br", "X-Decoded-Length": "47" }))).toEqual({ sent: 9, unpacked: 47 });
    // (A server that doesn't say the unpacked size: how far it is can't be known)
    expect(sizes(new Headers({ "Content-Length": "9", "Content-Encoding": "br" }))).toEqual({ sent: 9, unpacked: null });
  });

  test("an uncompressed one", () => {
    expect(sizes(new Headers({ "Content-Length": "47" }))).toEqual({ sent: 47, unpacked: 47 });
    expect(sizes(new Headers())).toEqual({ sent: null, unpacked: null });
  });
});
