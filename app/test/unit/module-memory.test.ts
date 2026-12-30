// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from "bun:test";
import { CORE_MB, moduleMemory, SMALL_MB } from "../../src/module-memory";

/** A browser that refuses a shared memory over @a mb. */
const refusesOver = (mb: number, asked: number[]) => (d: WebAssembly.MemoryDescriptor) => {
  asked.push(d.maximum! / 16);
  if (d.maximum! > mb * 16) throw new RangeError("Out of memory");
  return { d } as unknown as WebAssembly.Memory;
};

test("a module's memory is what it was built with: shared, up to 4 GB", () => {
  const { wasmMemory } = moduleMemory(CORE_MB);
  expect(wasmMemory.buffer).toBeInstanceOf(SharedArrayBuffer);
  expect(wasmMemory.buffer.byteLength).toBe(256 * 1024 * 1024);
});

test("a browser that refuses 4 GB is asked for less", () => {
  const asked: number[] = [];
  const { wasmMemory } = moduleMemory(SMALL_MB, refusesOver(1024, asked));
  expect(asked).toEqual([4096, 2048, 1024]);
  expect((wasmMemory as unknown as { d: object }).d).toEqual({ initial: 2048, maximum: 16384, shared: true });
});

test("with no room at all it says so, and another failure stays itself", () => {
  expect(() => moduleMemory(CORE_MB, refusesOver(100, []))).toThrow("too little memory free");
  expect(() =>
    moduleMemory(CORE_MB, () => {
      throw new TypeError("shared memory is off");
    }),
  ).toThrow("shared memory is off");
});
