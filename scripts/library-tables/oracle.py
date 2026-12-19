#!/usr/bin/env python3
"""KiCad reading the library tables the core wrote (scripts/library-tables/smoke.sh): a schematic with one symbol per
nickname, X as the library the core found for it draws it, checked by the pristine kicad-cli's ERC with the user's
table as its global one (and the user's switches on KiCad's own table in its settings). ERC compares each symbol
with its library's: no violation means KiCad found the same library; a nickname the core can't use must be missing for
KiCad too.

  oracle.py <kicad-cli> <oracle lib dir> <fixture> <out>
Exit 1 when one nickname differs."""
import json
import os
import shutil
import subprocess
import sys
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fixture as fx  # noqa: E402

cli, cli_lib, root, out = sys.argv[1:5]
calls = json.load(open(os.path.join(root, "calls.json"), encoding="utf-8"))
# Not here: a row outside the project or of another format, which desktop KiCad reads and we refuse
OURS = {"Up", "Sibling", "Absolute", "VarUp", "OfficialUp", "File", "Legacy", "MineUp", "Stolen"}
failed = False


def number_of(path, kind="symbol"):
    """The library at a path, as its symbol's number"""
    for (where, name), number in fx.NUMBER.items():
        base = os.path.join(fx.folder(root, where, kind), "libs" if where in ("project", "user") else "")
        if path in (os.path.join(base, name + ".kicad_sym"), os.path.join(base, name + ".kicad_symdir")):
            return number
    return None


def schematic(found):
    libs, placed = [], []
    for i, (nick, number) in enumerate(found.items()):
        name = f"{nick}:X"
        libs.append(fx.symbol(number or 99, name))
        props = " ".join(f'(property "{k}" "{v}" (at {20 + 20 * (i % 12)} {20 + 20 * (i // 12)} 0) '
                         "(effects (font (size 1.27 1.27))))"
                         for k, v in {"Reference": f"U{i + 1}", "Value": "X", "Footprint": "", "Datasheet": "",
                                      "Description": f"X number {number or 99}"}.items())
        placed.append(f'(symbol (lib_id "{name}") (at {20 + 20 * (i % 12)} {20 + 20 * (i // 12)} 0) (unit 1) '
                      f'(exclude_from_sim no) (in_bom yes) (on_board yes) (dnp no) (uuid "{uuid.uuid5(uuid.NAMESPACE_URL, nick)}") '
                      f'{props} (instances (project "p" (path "/00000000-0000-4000-8000-000000000001" (reference "U{i + 1}") (unit 1)))))')
    return ('(kicad_sch (version 20250114) (generator "eeschema") (generator_version "9.0") '
            '(uuid "00000000-0000-4000-8000-000000000001") (paper "A4") (lib_symbols ' + "\n".join(libs) + ")\n"
            + "\n".join(placed) + '\n(sheet_instances (path "/" (page "1"))) (embedded_fonts no))\n')


for case, user in {"all": True, "project": False}.items():
    answers = json.load(open(os.path.join(out, f"{case}-native.json"), encoding="utf-8"))
    found = {}
    for call, got in zip(calls, answers):
        if call["call"] == "find" and call["kind"] == "symbol" and call["nickname"] not in OURS:
            # (in the project's case no official library is here: the core names where one would be)
            path = (got.get("path") or "").replace(os.path.join(root, "none"), os.path.join(root, "official"))
            found[call["nickname"]] = number_of(path)

    work = os.path.join(out, "oracle", case)
    # (beside the fixture's other folders, so a path out of the project names the same file)
    project = os.path.join(work, "project")
    shutil.copytree(os.path.join(root, "project"), project)
    with open(os.path.join(project, "p.kicad_sch"), "w", encoding="utf-8", newline="") as f:
        f.write(schematic(found))

    cfg = os.path.join(work, "cfg")
    official = os.path.join(root, "official", "symbol")
    for v in (cfg, os.path.join(cfg, "10.99")):
        os.makedirs(v, exist_ok=True)
        fx.put(os.path.join(v, "fp-lib-table"), "(fp_lib_table\n  (version 7)\n)\n")
        table = (open(os.path.join(root, "user", "sym-lib-table"), encoding="utf-8").read() if user else
                 '(sym_lib_table (version 7) (lib (name "KiCad") (type "Table") (uri "${KICAD10_TEMPLATE_DIR}/sym-lib-table")'
                 ' (options "") (descr "")))\n')
        fx.put(os.path.join(v, "sym-lib-table"), table)
        if user:
            overrides = {os.path.join(official, "sym-lib-table"): fx.OVERRIDES}
            fx.put(os.path.join(v, "kicad.json"), json.dumps({"meta": {"version": 0}, "libraries": {"overrides": overrides}}))

    report = os.path.join(work, "erc.json")
    env = dict(os.environ, KICAD_CONFIG_HOME=cfg, LD_LIBRARY_PATH=cli_lib, KICAD10_SYMBOL_DIR=official,
               KICAD10_TEMPLATE_DIR=official, SHAREDCOPPER_USER_LIBS=os.path.join(root, "user"))
    r = subprocess.run([cli, "sch", "erc", "--format", "json", "--severity-all", "-o", report,
                        os.path.join(project, "p.kicad_sch")], capture_output=True, text=True, env=env)
    if not os.path.exists(report):
        sys.exit(f"kicad-cli exit {r.returncode}: {(r.stdout + r.stderr).strip()[-800:]}")
    said = {}
    for sheet in json.load(open(report, encoding="utf-8"))["sheets"]:
        for v in sheet["violations"]:
            if v["type"].startswith("lib_symbol"):
                for item in v["items"]:
                    said[item["uuid"]] = v["type"] + ": " + v["description"]
    wrong = []
    for nick, number in found.items():
        kicad = said.get(str(uuid.uuid5(uuid.NAMESPACE_URL, nick)))
        missing = kicad is not None and kicad.startswith("lib_symbol_issues")
        if (number is None) != missing or (number is not None and kicad is not None):
            wrong.append(f"  {nick}: the core {'finds library ' + str(number) if number else 'finds none'}; KiCad: {kicad or 'the same symbol'}")
    print(f"KiCad's ERC, {case}: {len(found)} nicknames, {sum(n is not None for n in found.values())} found, "
          f"{'all as the core' if not wrong else str(len(wrong)) + ' DIFFER'}")
    print("\n".join(wrong), end="\n" if wrong else "")
    failed |= bool(wrong) or not any(found.values())

print("ORACLE:", "FAIL" if failed else "PASS")
sys.exit(1 if failed else 0)
