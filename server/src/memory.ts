// SPDX-License-Identifier: AGPL-3.0-or-later
//
// How much memory this server may still take: the least of what its container (cgroup v2) and the machine have left.
// The route queue (route-queue.ts) starts, pauses, and stops autoroutes by it.

import { readFile } from "node:fs/promises";
import { join } from "node:path";

export interface Memory {
  /** The most there is, in bytes. */
  total: number;
  /** What is left of it: files the kernel only caches count as left. */
  free: number;
}

const text = (path: string) => readFile(path, "utf8").catch(() => null);

/** The memory now, or null where the system doesn't say (not Linux). @a root: tests give their own /proc and /sys. */
export async function readMemory(root = "/"): Promise<Memory | null> {
  const info = (await text(join(root, "proc/meminfo"))) ?? "";
  const bytes = (key: string) => {
    const m = new RegExp(`^${key}:\\s*(\\d+) kB$`, "m").exec(info);
    return m ? Number(m[1]) * 1024 : null;
  };
  const total = bytes("MemTotal");
  const free = bytes("MemAvailable");
  if (total === null || free === null) return null;
  // (Its own cgroup: "0::/" in a container)
  const path = /^0::(\/.*)$/m.exec((await text(join(root, "proc/self/cgroup"))) ?? "")?.[1];
  if (path === undefined) return { total, free };
  const own = join(root, "sys/fs/cgroup", path);
  const [max, current, stat] = await Promise.all(["memory.max", "memory.current", "memory.stat"].map((f) => text(join(own, f))));
  // (No file: the root cgroup. "max": no limit)
  if (max === null || current === null || max.trim() === "max") return { total, free };
  const cached = Number(/^inactive_file (\d+)$/m.exec(stat ?? "")?.[1] ?? 0);
  return { total: Math.min(total, Number(max)), free: Math.min(free, Number(max) - Number(current) + cached) };
}
