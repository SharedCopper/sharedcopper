#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""wxWidgets for a program that never opens a window: copy the wasm wx archives with the bodies of
the functions of the GUI objects listed in members.txt replaced by `unreachable`.

The core runs KiCad without its GUI, but wx's GUI code still links: static event tables and class
registrations, and KiCad's dialogs (reached through virtual functions of model classes), keep wx's
windows, controls and dialogs live, so wasm-ld cannot drop them. Gutting a function removes its
references too, so the linker's garbage collection drops what only it used. A gutted function that is
ever called traps ("unreachable"), which the job worker and the page report; the native build (GTK
wx, not gutted) is what every test compares the wasm core with.

Kept whatever the member: weak and COMDAT functions (inline and template code other objects share),
and, each with what it calls directly in these archives: the static initialisers (globals are still
initialised), the functions matching a `keep` line, and the classes with an OnInit() (wxModule).

  gut.py <members.txt> <llvm-cxxfilt> <llvm-ar> <output dir> <libwx_*.a>...

An archive is copied only when it, members.txt or this script is newer than the copy; each copy made
is reported.

GUT_DISTINCT=1 (debugging a trap): give every gutted body its own address load, so wasm-opt does not
merge them all into one function and a trap's stack names the function that was called.
"""
import itertools
import os
import re
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import wasm_object as wo  # noqa: E402

# A body without local declarations: unreachable, end
TRAP = bytes([0x00, 0x00, 0x0B])
_serial = itertools.count(1)


def body(_number):
    if os.environ.get("GUT_DISTINCT"):
        # i32.const 0; i32.load offset=N; drop before the trap: a load may trap, so it is kept
        return bytes([0x00, 0x41, 0x00, 0x28, 0x02]) + wo.uleb(4 * next(_serial)) + bytes([0x1A, 0x00, 0x0B])
    return TRAP


def read_list(path):
    members, keep = [], []
    for raw in open(path, encoding="utf-8"):
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        kind, _, rest = line.partition(" ")
        if kind == "member":
            members.append(re.compile(rest.strip() + r"$"))
        elif kind == "keep":
            keep.append(re.compile(rest.strip()))
        else:
            raise SystemExit(f"{path}: unknown line {raw!r}")
    return members, keep


def member_key(archive, member):
    """"core/corelib_grid" for corelib_grid.o in libwx_wasmu_core-3.2.a."""
    lib = os.path.basename(archive)[len("libwx_"):].split("-")[0].replace("wasmu_", "")
    return f"{lib}/{member[:-2] if member.endswith('.o') else member}"


def definitions(o):
    """function index -> [(symbol flags, symbol)] of the object's defined functions"""
    out = {}
    for kind, flags, symbol, index in o.symbols:
        if kind == 0 and not flags & wo.UNDEFINED:
            out.setdefault(index, []).append((flags, symbol))
    return out


def kept_functions(objects, pretty, keep_re):
    """(object key, function index) of the functions not to gut."""
    # wx runs every wxModule's OnInit() at start-up, after creating it from its class info
    modules = {p[:-len("::OnInit()")] for p in pretty.values() if p.endswith("::OnInit()")}

    def by_rule(symbols):
        for _, symbol in symbols:
            p = pretty.get(symbol, symbol)
            if p.split("(")[0].rpartition("::")[0] in modules or any(r.search(p) for r in keep_re):
                return True
        return False

    by_name = {}
    for key, o in objects.items():
        for kind, flags, symbol, index in o.symbols:
            if kind == 0 and not flags & (wo.UNDEFINED | wo.LOCAL):
                by_name.setdefault(symbol, (key, index))

    def target(key, symbol_index):
        kind, flags, symbol, index = objects[key].symbols[symbol_index]
        if kind != 0:
            return None
        if not flags & wo.UNDEFINED and flags & wo.LOCAL:
            return (key, index)
        return by_name.get(symbol)

    todo = [t for key, o in objects.items() for t in (target(key, s) for s in o.inits) if t]
    todo += [(key, index) for key, o in objects.items()
             for index, symbols in definitions(o).items() if by_rule(symbols)]
    kept = set()
    while todo:
        key, index = todo.pop()
        if (key, index) in kept:
            continue
        kept.add((key, index))
        for _, typ, symbol_index, _ in objects[key].code_relocs(index):
            if typ == wo.R_FUNCTION_INDEX_LEB:
                t = target(key, symbol_index)
                if t:
                    todo.append(t)
    return kept


def write_archive(ar, dest, members):
    with tempfile.TemporaryDirectory(dir=os.path.dirname(dest)) as tmp:
        paths = []
        for i, (name, data) in enumerate(members):
            os.mkdir(os.path.join(tmp, str(i)))
            paths.append(os.path.join(tmp, str(i), name))
            with open(paths[-1], "wb") as f:
                f.write(data)
        new = os.path.join(tmp, "new.a")
        # q, in order: the archive keeps its member order and any repeated names
        for i in range(0, len(paths), 100):
            subprocess.run([ar, "qcS", new, *paths[i:i + 100]], check=True)
        subprocess.run([ar, "s", new], check=True)
        os.replace(new, dest)


def main():
    if len(sys.argv) < 6:
        raise SystemExit(__doc__)
    list_path, cxxfilt, ar, out_dir = sys.argv[1:5]
    archives = sys.argv[5:]
    members_re, keep_re = read_list(list_path)
    os.makedirs(out_dir, exist_ok=True)
    newest_tool = max(os.path.getmtime(p) for p in (list_path, __file__, wo.__file__))
    dests = [os.path.join(out_dir, os.path.basename(a)) for a in archives]
    newest = max([newest_tool] + [os.path.getmtime(a) for a in archives])
    if all(os.path.exists(d) and os.path.getmtime(d) >= newest for d in dests):
        return

    contents, objects, listed, used = {}, {}, set(), set()
    for archive in archives:
        contents[archive] = list(wo.archive_members(archive, all_members=True))
        for i, (name, data) in enumerate(contents[archive]):
            if data[:4] != b"\0asm":
                continue
            key = (archive, i)
            objects[key] = wo.Obj(name, data)
            hit = [r.pattern for r in members_re if r.match(member_key(archive, name))]
            if hit:
                listed.add(key)
                used.update(hit)
    unused = [r.pattern for r in members_re if r.pattern not in used]
    if unused:
        raise SystemExit(f"wx-headless: no member matches {unused} (wx changed? update {list_path})")

    names = sorted({s for o in objects.values() for k, _, s, _ in o.symbols if k == 0 and s})
    demangled = subprocess.run([cxxfilt], input="\n".join(names), capture_output=True, text=True,
                               check=True).stdout.split("\n")
    pretty = dict(zip(names, demangled))
    kept = kept_functions(objects, pretty, keep_re)

    for archive, dest in zip(archives, dests):
        if not contents[archive]:  # wx-config's empty richtext and webview stand-ins
            shutil.copyfile(archive, dest)
            continue
        gutted = gutted_bytes = 0
        rewritten = []
        for i, (name, data) in enumerate(contents[archive]):
            key = (archive, i)
            if key in listed:
                o = objects[key]
                bodies = {index - o.imports for index, symbols in definitions(o).items()
                          if (key, index) not in kept and index not in o.comdat_functions
                          and not any(flags & wo.WEAK for flags, _ in symbols)}
                if bodies:
                    gutted += len(bodies)
                    gutted_bytes += sum(o.funcs[n][1] - o.funcs[n][0] for n in bodies)
                    data = o.replace_bodies(data, bodies, body)
            rewritten.append((name, data))
        write_archive(ar, dest, rewritten)
        print(f"wx-headless: {os.path.basename(archive)}: {gutted} functions gutted ({gutted_bytes} B of code)")


if __name__ == "__main__":
    main()
