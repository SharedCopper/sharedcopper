// SPDX-License-Identifier: AGPL-3.0-or-later
// The files in a zip, for one that somebody chose: checked, and never more than the caller has room for, whatever the zip
// says of itself.

import { crc32 } from "./zip";

const DAMAGED = "The zip is damaged";

/** Every file of @a zip that @a want takes, by its path there. @a most: bytes, of all of them together; more throws @a tooMuch. */
export async function unzip(zip: Uint8Array<ArrayBuffer>, most: number, tooMuch: string, want: (name: string) => boolean = () => true): Promise<{ name: string; data: Uint8Array<ArrayBuffer> }[]> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // The end record: 22 bytes, and a comment of up to 64 KB after it
  let end = zip.length - 22;
  while (end >= Math.max(0, zip.length - 65_557) && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0 || view.getUint32(end, true) !== 0x06054b50) throw new Error("This isn't a zip");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  let room = most;
  const files: { name: string; data: Uint8Array<ArrayBuffer> }[] = [];
  for (let i = 0; i < count; i++) {
    if (at + 46 > zip.length || view.getUint32(at, true) !== 0x02014b50) throw new Error(DAMAGED);
    const [flags, method] = [view.getUint16(at + 8, true), view.getUint16(at + 10, true)];
    const [crc, packed, size] = [16, 20, 24].map((o) => view.getUint32(at + o, true));
    const length = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + length)).replaceAll("\\", "/");
    const local = view.getUint32(at + 42, true);
    at += 46 + length + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (name.endsWith("/") || !want(name)) continue;
    if (flags & 1) throw new Error("The zip has a password");
    if (size > room) throw new Error(tooMuch);
    if (local + 30 > zip.length || view.getUint32(local, true) !== 0x04034b50) throw new Error(DAMAGED);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const bytes = zip.slice(start, start + packed);
    if (method !== 0 && method !== 8) throw new Error(`${name} is packed in a way that a browser can't unpack`);
    const data = method ? await inflate(bytes, size) : bytes;
    if (data?.length !== size || crc32(data) !== crc) throw new Error(DAMAGED);
    room -= size;
    files.push({ name, data });
  }
  return files;
}

/** @a size bytes out of @a bytes; null: it isn't as many, or isn't packed right. */
async function inflate(bytes: Uint8Array<ArrayBuffer>, size: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const out = new Uint8Array(size);
  let n = 0;
  try {
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (n + value.length > size) {
        // (It says it's small and isn't)
        void reader.cancel();
        return null;
      }
      out.set(value, n);
      n += value.length;
    }
  } catch {
    return null;
  }
  return n === size ? out : null;
}
