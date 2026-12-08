#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Why is code in the linked wasm module? wasm-ld has no --why-live, so this redoes its section
garbage collection from the relocatable inputs: every function and data segment of the linked
objects, the relocations between them, and the roots wasm-ld keeps (static initialisers, exported and
no-strip symbols, `main`).

  why_live.py <map file> <llvm-cxxfilt> <input.o|input.a>... [options]

<map file>: wasm-ld -Map of the link (which archive members it took). Options:
  --group REGEX     archives (base name) that make up the part asked about (default: wx GUI)
  --members N       the N members of the group with the most live bytes
  --entries         every live object outside the group that references into it, and what
  --why REGEX       one shortest chain from a root to live symbols matching REGEX (demangled)
  --limit N         rows per listing (default 40)
  --cut REGEX       treat symbols matching REGEX (demangled) as gone, to try a cut (repeatable)
  --cut-obj REGEX   the same for whole objects ("libx.a(y.cpp.o)" names; repeatable)
"""
import bisect
import collections
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "web"))
import wasm_object as wo  # noqa: E402


def options(argv):
    args, opts = [], {"cut": [], "cut-obj": []}
    it = iter(argv)
    for a in it:
        if a == "--entries":
            opts["entries"] = True
        elif a in ("--cut", "--cut-obj"):
            opts[a[2:]].append(re.compile(next(it)))
        elif a.startswith("--"):
            opts[a[2:]] = next(it)
        else:
            args.append(a)
    return args, opts


def main():
    args, opts = options(sys.argv[1:])
    if len(args) < 3:
        raise SystemExit(__doc__)
    map_path, cxxfilt, inputs = args[0], args[1], args[2:]
    group_re = re.compile(opts.get("group", r"^libwx_(?!baseu-|baseu_net|baseu_xml)\w"))
    limit = int(opts.get("limit", 40))

    linked = set()
    for line in open(map_path, encoding="utf-8", errors="replace"):
        m = re.search(r"([^\s/]+\.a\([^)]*\.o\)|[^\s/]+\.o):\(", line)
        if m:
            linked.add(m.group(1))

    objs = []
    for path in inputs:
        for member, data in wo.archive_members(path):
            label = f"{os.path.basename(path)}({member})" if path.endswith(".a") else member
            if label in linked:
                objs.append(wo.Obj(label, data))

    # nodes: (object number, "f"|"d", index); sizes and names
    defined, weak = {}, {}
    names, sizes = {}, {}
    for oi, o in enumerate(objs):
        for i, (s, e) in enumerate(o.funcs):
            sizes[(oi, "f", i)] = e - s
        for i, (s, e) in enumerate(o.segs):
            sizes[(oi, "d", i)] = e - s
        for kind, flags, nm, index in o.symbols:
            if kind not in (0, 1) or flags & wo.UNDEFINED or index is None:
                continue
            node = (oi, "f", index - o.imports) if kind == 0 else (oi, "d", index)
            names.setdefault(node, nm)
            if not flags & wo.LOCAL:
                (weak if flags & wo.WEAK else defined).setdefault(nm, node)

    def resolve(oi, symi):
        o = objs[oi]
        kind, flags, nm, index = o.symbols[symi]
        if kind not in (0, 1):
            return None
        if flags & wo.LOCAL and not flags & wo.UNDEFINED:
            return (oi, "f", index - o.imports) if kind == 0 else (oi, "d", index)
        return defined.get(nm) or weak.get(nm)

    edges = collections.defaultdict(set)
    roots = set()
    for oi, o in enumerate(objs):
        for sec, kind, ranges in ((o.code_sec, "f", o.funcs), (o.data_sec, "d", o.segs)):
            if sec is None:
                continue
            starts = [s for s, _ in ranges]
            for offset, typ, symi, _ in o.relocs.get(sec, ()):
                if typ == wo.R_TYPE_INDEX:  # a type number (call_indirect), not a symbol
                    continue
                i = bisect.bisect_right(starts, offset) - 1
                target = resolve(oi, symi) if i >= 0 else None
                if target:
                    edges[(oi, kind, i)].add(target)
        roots.update(resolve(oi, symi) for symi in o.inits)
        for symi, (kind, flags, nm, index) in enumerate(o.symbols):
            if flags & wo.UNDEFINED or kind not in (0, 1) or index is None:
                continue
            if flags & (wo.EXPORTED | wo.NO_STRIP) or nm in ("main", "__main_argc_argv"):
                roots.add(resolve(oi, symi))
    roots.discard(None)

    all_names = sorted({names.get(n, "") for n in sizes})
    demangled = subprocess.run([cxxfilt], input="\n".join(all_names), capture_output=True, text=True,
                               check=True).stdout.split("\n")
    pretty = dict(zip(all_names, demangled))

    def show(n):
        return f"{pretty.get(names.get(n, ''), '?') or '?'}  [{objs[n[0]].label}]"

    dead = {n for n in sizes
            if any(r.search(pretty.get(names.get(n, ""), "")) for r in opts["cut"])
            or any(r.search(objs[n[0]].label) for r in opts["cut-obj"])}

    parent = {r: None for r in roots if r not in dead}
    queue = collections.deque(parent)
    while queue:
        n = queue.popleft()
        for m in edges.get(n, ()):
            if m not in parent and m not in dead:
                parent[m] = n
                queue.append(m)
    live = parent

    group = [bool(group_re.search(o.label.split("(")[0])) for o in objs]

    def total(kind, only_group):
        return sum(sizes[n] for n in live if n[1] == kind and (not only_group or group[n[0]]))

    print(f"{len(objs)} linked objects; live code {total('f', False)} B, data {total('d', False)} B; "
          f"in the group: code {total('f', True)} B, data {total('d', True)} B "
          "(object sizes: larger than in the linked module)")
    per_lib, per_member = collections.Counter(), collections.Counter()
    for n in live:
        if group[n[0]]:
            per_lib[objs[n[0]].label.split("(")[0]] += sizes[n]
            per_member[objs[n[0]].label] += sizes[n]
    for lib, size in per_lib.most_common():
        print(f"  {lib:60s} {size:10d}")
    for member, size in per_member.most_common(int(opts.get("members", 0))):
        print(f"    {size:8d}  {member}")

    if "why" in opts:
        r = re.compile(opts["why"])
        hits = sorted((n for n in live if r.search(pretty.get(names.get(n, ""), ""))), key=lambda n: -sizes[n])
        for n in hits[:limit]:
            print(f"== {show(n)}")
            p = live[n]
            while p is not None:
                print(f"     <- {show(p)}")
                p = live[p]

    if opts.get("entries"):
        refs = collections.defaultdict(set)  # object outside the group -> group symbols it references
        for n in live:
            if not group[n[0]]:
                refs[n[0]].update(show(m) for m in edges.get(n, ()) if group[m[0]] and m in live)
        rows = sorted(((oi, t) for oi, t in refs.items() if t), key=lambda r: -len(r[1]))
        print(f"\n{len(rows)} objects outside the group reference into it:")
        for oi, targets in rows[:limit]:
            print(f"{objs[oi].label} ({len(targets)})")
            for t in sorted(targets)[:limit]:
                print(f"    {t}")


if __name__ == "__main__":
    main()
