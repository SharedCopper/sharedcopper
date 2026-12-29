#!/usr/bin/env python3
"""What the library tables smoke's answers must be (scripts/library-tables/smoke.sh).

  check.py again <fixture> <out>   again.json: the demos' tables written again, and rows the dialogs refuse
  check.py check <fixture> <out>   every case's answers; exit 1 when one is wrong"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fixture as fx  # noqa: E402

mode, root, out = sys.argv[1:4]
OUTSIDE = "isn't in the project or your libraries"
NOT_LISTED = "isn't in the project's library table or yours"
NOT_LISTED_ORG = "isn't in the library table of the project, its organization, or yours"
OFF = "is turned off"
NO_PROJECT = "only works when a project is open"
REFUSED = {"Up": OUTSIDE, "Sibling": OUTSIDE, "Absolute": OUTSIDE, "VarUp": OUTSIDE, "OfficialUp": OUTSIDE,
           "Home": OUTSIDE, "Passwd": OUTSIDE, "Http": OUTSIDE, "File": OUTSIDE, "Legacy": "Legacy format"}
PROJECT = {"Own": ("project", "Own"), "Shared": ("project", "Shared"), "Off": OFF, "Old": ("project", "Old"),
           "Var": ("project", "Var"), "R&D \u00b5 1": ("project", "odd \u00b5"), "Alias": ("official", "Device"),
           "Inner": ("project", "Inner"), "Missing": ("project", "Missing"), "Broken": ("project", "Broken"), **REFUSED}
USER = {"Mine": ("user", "Mine"), "MineOff": OFF, "Quiet": ("user", "Quiet"), "Power": ("user", "Power"),
        "Deep": ("user", "Deep"), "MineUp": OUTSIDE, "Device": ("official", "Device"), "Switched": OFF,
        "Unseen": ("official", "Unseen")}
# (without KiCad's own table, any nickname may be one of its libraries: the page knows which ones are served)
SERVED = {n: ("official", n) for n in fx.nicknames()}
# With the organization's tables between the user's and the project's
ORG = {"Team": ("org", "Team"), "Mine": ("org", "Mine"), "Shared": ("org", "Shared"), "Quiet": OFF, "Leaf": ("org", "Leaf"),
       "TeamUp": OUTSIDE}
FIND = {
    "org": {**USER, **ORG, **PROJECT},
    "all": {**USER, **PROJECT},
    "project": {**SERVED, **PROJECT},
    "user": {**USER, "Shared": ("user", "Shared"), "Off": ("user", "Off")},
}
# The libraries the choosers list, in the tables' order (KiCad's come from their own index)
OWN = {
    "user": ["Power", "Mine", "Shared", "Off", "Quiet", "Deep", "MineUp"],
    "project": ["Own", "Shared", "Old", "Var", "R&D \u00b5 1", "Missing", "Broken", "Inner", *REFUSED],
}
OWN["all"] = [n for n in OWN["user"] if n != "Off"] + [n for n in OWN["project"] if n != "Shared"]
# (a row that replaces another keeps its place)
OWN["org"] = [n for n in OWN["user"] if n not in ("Off", "Quiet")] + ["Team", "Leaf", "TeamUp"] + [n for n in OWN["project"] if n != "Shared"]
OFFICIAL = {
    "org": {"stock": True, "off": ["Power", "Switched"], "hidden": ["Unseen"], "aliases": ["Alias"]},
    "all": {"stock": True, "off": ["Power", "Switched"], "hidden": ["Unseen"], "aliases": ["Alias"]},
    "user": {"stock": True, "off": ["Power", "Switched"], "hidden": ["Unseen"], "aliases": []},
    "project": {"stock": True, "off": [], "hidden": [], "aliases": ["Alias"]},
}
KEY = {"symbol": "symbols", "footprint": "footprints", "block": "blocks"}


def expected(case, kind):
    """What each nickname must mean: KiCad has no design blocks, so its own names mean nothing there and a path to one
    is outside."""
    find = FIND[case]
    if kind != "block":
        return find
    ours = {n: w for n, w in find.items() if n not in ("Switched", "Unseen") and (isinstance(w, str) or w[0] != "official")}
    return {**ours, **({"Alias": OUTSIDE} if "Alias" in PROJECT and case != "user" else {})}


def listed(case, kind):
    own = OWN[case]
    if kind == "block" and "Power" in own:
        # (there is no Power of KiCad's for the user's to replace: it is where its own row is)
        own = [n for n in own if n != "Power"]
        own.insert(own.index("Deep"), "Power")
    if kind == "block" and case != "user":
        at = own.index("R&D \u00b5 1") + 1
        return own[:at] + ["Alias"] + own[at:]
    return own


BAD_ROWS = [
    ([("", "a")], 0, "Library must have a nickname."),
    ([("a", "x"), ("b:c", "y")], 1, "Illegal character"),
    ([("a", "x"), ("b", "y"), (" a ", "z")], 2, "Multiple libraries cannot share the same nickname ('a')."),
]

failed = 0
checks = 0


def load(name):
    return json.load(open(os.path.join(out, name), encoding="utf-8"))


def ok(good, what):
    global failed, checks
    checks += 1
    if not good:
        failed += 1
        print("  FAIL", what)


calls = json.load(open(os.path.join(root, "calls.json"), encoding="utf-8"))

if mode == "again":
    again = [{"call": "write", "kind": c["kind"], "rows": a["rows"], "file": c["file"]}
             for c, a in zip(calls, load("all-native.json")) if c["call"] == "read"]
    for kind in fx.KINDS:
        again += [{"call": "write", "kind": kind, "rows": [{"nickname": n, "uri": u} for n, u in rows]}
                  for rows, _, _ in BAD_ROWS]
        again.append({"call": "write", "kind": kind, "rows": [{"nickname": " a ", "uri": " x "}, {"nickname": "b", "uri": ""},
                                                              {"nickname": "h", "uri": "y", "visible": False}]})
        again.append({"call": "read", "kind": kind, "text": ""})
        again.append({"call": "read", "kind": kind, "text": "(what"})
        other = "sym_lib_table" if kind == "block" else "design_block_lib_table"
        again.append({"call": "read", "kind": kind, "text": f"({other} (version 7))"})
        again += [{"call": "rowFor", "kind": kind, "uri": "${KIPRJMOD}/libs/My Lib" + fx.KINDS[kind]["ext"]},
                  {"call": "rowFor", "kind": kind, "uri": "${KIPRJMOD}/a:b" + fx.KINDS[kind]["ext"]}]
        # An uploaded library, before it is in a table
        again += [{"call": "check", "kind": kind, "path": os.path.join(root, "project", "libs", n + fx.KINDS[kind]["ext"])}
                  for n in ("Own", "Broken", "Missing")]
    json.dump(again, open(os.path.join(out, "again.json"), "w", encoding="utf-8"))
    sys.exit(0)

for case in ("write", "all", "org", "project", "user", "again"):
    same = load(f"{case}-native.json") == load(f"{case}-wasm.json")
    ok(same, f"{case}: native and wasm answer the same")
    print(f"{case}: {len(load(f'{case}-native.json'))} calls, native == wasm: {'yes' if same else 'NO'}")


def library_path(where, kind, name):
    ext = ".kicad_symdir" if kind == "symbol" and where == "official" else fx.KINDS[kind]["ext"]
    base = os.path.join(fx.folder(root, where, kind), "libs" if where != "official" else "")
    return os.path.normpath(os.path.join(base, name + ext))


for case in FIND:
    answers = load(f"{case}-native.json")
    for call, got in zip(calls, answers):
        kind = call["kind"]
        find = expected(case, kind)
        where = f"{case} {kind}"
        if call["call"] == "find":
            nick = call["nickname"]
            want = find.get(nick, NOT_LISTED_ORG if case == "org" else NOT_LISTED)
            if isinstance(want, str):
                ok(not got["ok"] and want in got["error"] and "path" not in got, f"{where}: {nick} must fail with {want!r}: {got}")
                continue
            scope, name = want
            path = library_path(scope, kind, name)
            if case == "project":
                path = path.replace(os.path.join(root, "official"), os.path.join(root, "none"))
            ok(got.get("path") == path, f"{where}: {nick} is {path}: {got}")
            ok(got.get("official") == (name if scope == "official" else None), f"{where}: {nick}'s official library: {got}")
            # (an official library a project's row names is the project's row)
            ok(got.get("scope") == ("project" if nick == "Alias" else scope), f"{where}: {nick} is the {scope}'s: {got}")
        elif call["call"] == "status":
            table = next(t for t in (fx.PROJECT_ROWS, fx.USER_ROWS, fx.ORG_ROWS) if t[-1][0] == call["rows"][-1]["nickname"])
            for (nick, _, more), status in zip(table, got["rows"], strict=True):
                error = status.get("error", "")
                what = f"{where}: the status of {nick}: {status}"
                if more.get("type") == "Table":
                    ok(status == {"nested": True}, what)
                elif nick in REFUSED or nick in ("MineUp", "TeamUp"):
                    # A project's path without a project says so before anything else
                    want = REFUSED.get(nick, OUTSIDE)
                    uri = next(r["uri"] for r in call["rows"] if r["nickname"] == nick)
                    if case == "user" and "KIPRJMOD" in uri and nick != "Legacy":
                        want = NO_PROJECT
                    ok(want in error, what)
                elif nick == "Alias":
                    ok(OUTSIDE in error if kind == "block" else status == {"official": "Device"}, what)
                elif table is fx.ORG_ROWS:
                    ok(status == {} if case == "org" else OUTSIDE in error, what)
                elif table is fx.USER_ROWS:
                    ok(status == {} if case != "project" else OUTSIDE in error, what)
                elif case == "user":
                    ok(NO_PROJECT in error, what)
                elif nick == "Missing":
                    ok("not found" in error and "${KIPRJMOD}/libs/Missing" in error and root not in error, what)
                elif nick == "Broken":
                    # (a footprint library lists its readable footprints: a broken file fails it)
                    ok(bool(error) and root not in error, what)
                else:
                    ok(status == {}, what)
        elif call["call"] == "catalog":
            key = KEY[kind]
            libs = {lib["nickname"]: lib for lib in got["libs"]}
            ok([lib["nickname"] for lib in got["libs"]] == listed(case, kind), f"{where}: the libraries listed: {list(libs)}")
            for nick, lib in libs.items():
                want = find.get(nick)
                if isinstance(want, str) or nick in ("Missing", "Broken"):
                    ok(lib.get("error") and not lib[key], f"{where}: {nick} lists nothing and says why: {lib}")
                    ok(root not in lib.get("error", ""), f"{where}: {nick}'s message names no path of the core's: {lib}")
                else:
                    number = fx.NUMBER[want]
                    ok("error" not in lib and len(lib[key]) == 1 and lib[key][0][:2] == ["X", f"X number {number}"],
                       f"{where}: {nick} lists {want}'s: {lib}")
                    ok(lib["scope"] == want[0], f"{where}: {nick} is the {want[0]}'s")
            if kind == "symbol" and "Quiet" in libs:
                ok([n for n, lib in libs.items() if lib["hidden"]] == ["Quiet"], f"{where}: hidden libraries")
            ok(got["tableErrors"] == [], f"{where}: table errors {got['tableErrors']}")
            if kind == "block":
                continue
            official = dict(got["official"], aliases=[a["nickname"] for a in got["official"]["aliases"]])
            want = OFFICIAL[case]
            # (every other name in "off" isn't one of KiCad's libraries)
            ok(official["stock"] == want["stock"] and [n for n in official["off"] if n in fx.OFFICIAL] == want["off"]
               and official["hidden"] == want["hidden"] and official["aliases"] == want["aliases"],
               f"{where}: the official libraries: {official}")
        elif call["call"] == "read":
            # (a demo's table may have no rows: simulation/amplifier-ac's)
            rows = re.search(r"\(lib\b", open(call["file"], encoding="utf-8").read()) is not None
            ok(got["ok"] and bool(got["rows"]) == rows, f"{call['file']} reads: {got}")

# The tables' own round trip: KiCad's files, read, written and read again
again = json.load(open(os.path.join(out, "again.json"), encoding="utf-8"))
answers = load("again-native.json")
exact = tables = 0
for call, got in zip(again, answers):
    if "file" not in call:
        continue
    tables += 1
    original = open(call["file"], encoding="utf-8", newline="").read().replace("\r\n", "\n")
    exact += got.get("text") == original
    ok(got["ok"] and got["text"].startswith("(" + fx.KINDS[call["kind"]]["table"].replace("-", "_")),
       f"{call['file']} writes: {got}")
print(f"KiCad's demos' tables: {tables} read and written, {exact} byte for byte as KiCad saved them")
ok(tables > 10 and exact > 0, "some of the demos' tables are as this KiCad saves them")

rest = iter(zip((c for c in again if "file" not in c), (a for c, a in zip(again, answers) if "file" not in c)))
for kind in fx.KINDS:
    for _, row, message in BAD_ROWS:
        call, got = next(rest)
        ok(not got["ok"] and got.get("row") == row and message in got["error"], f"{kind}: {call['rows']} refused: {got}")
    _, got = next(rest)
    ok(got["ok"] and '(name "a")' in got["text"] and '(uri "x")' in got["text"] and '"b"' not in got["text"],
       f"{kind}: names and paths trimmed, a row with no path dropped: {got}")
    ok(("(hidden)" in got["text"]) == (kind == "symbol"), f"{kind}: Show is the symbol libraries' only: {got}")
    _, got = next(rest)
    ok(got == {"ok": True, "rows": []}, f"{kind}: no table yet: {got}")
    for _ in range(2):
        call, got = next(rest)
        ok(not got["ok"] and got["error"], f"{kind}: {call['text']} refused: {got}")
    _, got = next(rest)
    ok(got["row"]["nickname"] == "My Lib" and got["row"]["uri"].startswith("${KIPRJMOD}/libs/My Lib."), f"{kind}: {got}")
    _, got = next(rest)
    ok(":" not in got["row"]["nickname"], f"{kind}: {got}")
    _, got = next(rest)
    ok(got == {"ok": True}, f"{kind}: a library to upload reads: {got}")
    for _ in range(2):
        call, got = next(rest)
        ok(not got["ok"] and got["error"] and root not in got["error"], f"{kind}: {call['path']} refused: {got}")

print(f"{checks} checks, {failed} failed: {'FAIL' if failed else 'PASS'}")
sys.exit(1 if failed else 0)
