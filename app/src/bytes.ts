// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Byte counts as people read them, in SI units (1 MB = 1,000,000 bytes): the server's quota messages
// (server/src/quotas.ts) and the usage card (pages/usage.ts) say sizes the same way.

/** @a n bytes: "999 B", "1.5 KB", "500 MB". */
export function formatBytes(n: number): string {
  if (n < 1000) return `${n} B`;
  for (const u of ["KB", "MB", "GB", "TB"]) {
    n /= 1000;
    if (n < 1000 || u === "TB") return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u}`;
  }
  return `${n} B`;
}
