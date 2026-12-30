// SPDX-License-Identifier: AGPL-3.0-or-later
// A zip of a few small files, stored as they are (no compression): for what belongs together and is saved at once.

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The files as one zip, with @a when as their time (the zip format's: local, to 2 seconds). */
export function zipFiles(files: { name: string; data: Uint8Array }[], when = new Date()): Uint8Array {
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const { name, data } of files) {
    const text = new TextEncoder().encode(name);
    // Version 2.0, names in UTF-8, stored, the time, the checksum, and the sizes: the same in both headers
    const same = new DataView(new ArrayBuffer(26));
    [20, 0x800, 0, time, date].forEach((v, i) => same.setUint16(2 * i, v, true));
    [crc32(data), data.length, data.length].forEach((v, i) => same.setUint32(10 + 4 * i, v, true));
    same.setUint16(22, text.length, true);
    const local = new Uint8Array(30 + text.length);
    new DataView(local.buffer).setUint32(0, 0x04034b50, true);
    local.set(new Uint8Array(same.buffer), 4);
    local.set(text, 30);
    const entry = new Uint8Array(46 + text.length);
    const view = new DataView(entry.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true);
    entry.set(new Uint8Array(same.buffer), 6);
    view.setUint32(42, offset, true);
    entry.set(text, 46);
    parts.push(local, data);
    directory.push(entry);
    offset += local.length + data.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, directory.reduce((n, e) => n + e.length, 0), true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...directory, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
