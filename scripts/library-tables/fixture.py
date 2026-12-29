#!/usr/bin/env python3
"""The library tables smoke's projects, users and libraries (scripts/library-tables/smoke.sh).

  fixture.py write <dir>           rows.json: the dialogs' rows, as calls for `core-harness libs`
  fixture.py build <dir> <answers> the tables as the core wrote them (<answers> to rows.json), in place, and
                                   calls.json: what each nickname means, the rows' status, the catalogs, and
                                   KiCad's demos' tables read

Every library holds one symbol, footprint or design block, X, made for that library alone (its width is the library's
number, and its description names it), so the one a nickname means can be told from what it holds. KiCad has no design
blocks of its own: that kind's "official" tables and libraries are there for the core to refuse."""
import json
import os
import sys

PROJECT, USER, ORG = "${KIPRJMOD}", "${SHAREDCOPPER_USER_LIBS}", "${SHAREDCOPPER_ORG_LIBS}"
TABLE_OFF = {"type": "Table", "enabled": False}

# (nickname, uri, more of the row). In a uri, %s: the kind's extension; %o: the official libraries' variable; %t: the
# table's file name; %k: the kind; %d: the fixture's folder
PROJECT_ROWS = [
    ("Own", PROJECT + "/libs/Own%s", {"descr": 'The "project\'s" own'}),
    ("Shared", PROJECT + "/libs/Shared%s", {}),             # the user has one too
    ("Off", PROJECT + "/libs/Off%s", {"enabled": False}),   # hides the user's
    ("Old", "$(KIPRJMOD)/libs/Old%s", {}),
    ("Var", PROJECT + "/${LIBDIR}/Var%s", {}),              # a project text variable
    ("R&D \u00b5 1", PROJECT + "/libs/odd \u00b5%s", {}),
    ("Alias", "%o/Device%s", {}),                           # an official library under another name
    ("Missing", PROJECT + "/libs/Missing%s", {}),
    ("Broken", PROJECT + "/libs/Broken%s", {}),
    ("More", PROJECT + "/%k-more", {"type": "Table"}),
    # Refused: outside the project, the official libraries and the user's
    ("Up", PROJECT + "/../other/Secret%s", {}),
    ("Sibling", PROJECT + "-other/Secret%s", {}),
    ("Absolute", "%d/other/Secret%s", {}),
    ("VarUp", PROJECT + "/${UP}/Secret%s", {}),
    ("OfficialUp", "%o/../../other/Secret%s", {}),
    ("Home", "${HOME}/Secret%s", {}),
    ("Passwd", "/etc/passwd", {}),
    ("Http", "https://example.com/Secret%s", {}),
    ("File", "file://%d/other/Secret%s", {}),
    ("Legacy", PROJECT + "/libs/Own%s", {"type": "Legacy"}),
    ("OtherTable", "%d/other/%k-more", {"type": "Table"}),
]
USER_ROWS = [
    ("KiCad", "${KICAD10_TEMPLATE_DIR}/%t", {"type": "Table"}),
    ("Mine", USER + "/libs/Mine%s", {}),
    ("Shared", USER + "/libs/Shared%s", {}),
    ("Off", USER + "/libs/Off%s", {}),
    ("MineOff", USER + "/libs/MineOff%s", {"enabled": False}),
    ("Quiet", USER + "/libs/Quiet%s", {"visible": False}),
    ("Power", USER + "/libs/Power%s", {}),                  # after KiCad's own of that name
    ("Nested", USER + "/%k-nested", {"type": "Table"}),
    ("Gone", USER + "/%k-off", TABLE_OFF),
    ("MineUp", USER + "/../other/Secret%s", {}),
]
# (the organization's: between the two)
ORG_ROWS = [
    ("Team", ORG + "/libs/Team%s", {}),
    ("Mine", ORG + "/libs/Mine%s", {}),                     # replaces the user's
    ("Shared", ORG + "/libs/Shared%s", {}),                 # as the project's does this one
    ("Quiet", ORG + "/libs/Quiet%s", {"enabled": False}),   # hides the user's
    ("Branch", ORG + "/%k-nested", {"type": "Table"}),
    ("TeamUp", ORG + "/../other/Secret%s", {}),
]
OFFICIAL = ["Device", "Power", "Switched", "Unseen"]
TABLES = {
    ("project", "%t"): PROJECT_ROWS,
    ("project", "%k-more"): [("Inner", PROJECT + "/libs/Inner%s", {})],
    ("other", "%k-more"): [("Stolen", "%d/other/Secret%s", {})],
    ("user", "%t"): USER_ROWS,
    ("user", "%k-nested"): [("Deep", USER + "/libs/Deep%s", {})],
    ("user", "%k-off"): [("Deeper", USER + "/libs/Deeper%s", {})],
    ("org", "%t"): ORG_ROWS,
    ("org", "%k-nested"): [("Leaf", ORG + "/libs/Leaf%s", {})],
    ("official", "%t"): [(n, "%o/" + n + "%s", {"descr": n + " of KiCad"}) for n in OFFICIAL],
}
LIBRARIES = {
    "project": ["Own", "Shared", "Off", "Old", "Var", "odd \u00b5", "Inner"],
    "user": ["Mine", "Shared", "Off", "MineOff", "Quiet", "Power", "Deep", "Deeper"],
    "org": ["Team", "Mine", "Shared", "Quiet", "Leaf"],
    "official": OFFICIAL,
    "other": ["Secret"],
    "project-other": ["Secret"],
}
NUMBER = {key: 1 + i for i, key in enumerate((where, name) for where in LIBRARIES for name in LIBRARIES[where])}
OVERRIDES = {"Switched": {"disabled": True}, "Unseen": {"hidden": True}}
KINDS = {
    "symbol": {"table": "sym-lib-table", "ext": ".kicad_sym", "official": "${KICAD10_SYMBOL_DIR}"},
    "footprint": {"table": "fp-lib-table", "ext": ".pretty", "official": "${KICAD10_FOOTPRINT_DIR}"},
    "block": {"table": "design-block-lib-table", "ext": ".kicad_blocks", "official": "${KICAD10_DESIGN_BLOCK_DIR}"},
}


def symbol(number, name="X"):
    def prop(key, value, hide):
        return (f'(property "{key}" "{value}" (at 0 0 0) (effects (font (size 1.27 1.27))'
                f'{" (hide yes)" if hide else ""}))')

    return (f'(symbol "{name}" (pin_names (offset 1.016)) (exclude_from_sim no) (in_bom yes) (on_board yes) '
            + " ".join([prop("Reference", "U", False), prop("Value", "X", False), prop("Footprint", "", True),
                        prop("Datasheet", "", True), prop("Description", f"X number {number}", True)])
            + f' (symbol "X_0_1" (rectangle (start 0 0) (end {number * 2.54:g} 2.54) '
              "(stroke (width 0) (type default)) (fill (type none)))) (embedded_fonts no))")


def symbol_lib(number):
    return ('(kicad_symbol_lib (version 20241209) (generator "kicad_symbol_editor") (generator_version "9.0") '
            + symbol(number) + ")\n")


def footprint(number):
    return ('(footprint "X" (version 20241229) (generator "pcbnew") (generator_version "9.0") (layer "F.Cu") '
            f'(descr "X number {number}") (attr smd) '
            f'(pad "1" smd rect (at 0 0) (size {number} 1) (layers "F.Cu" "F.Mask" "F.Paste")))\n')


def block_sheet(number):
    return ('(kicad_sch (version 20250114) (generator "eeschema") (generator_version "9.0") '
            f'(uuid "00000000-0000-4000-8000-{number:012d}") (paper "A4") (lib_symbols) (embedded_fonts no))\n')


def put(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write(text)


def folder(root, where, kind):
    return os.path.join(root, "official", kind) if where == "official" else os.path.join(root, where)


def put_library(root, where, kind, name, number):
    base = os.path.join(folder(root, where, kind), "libs" if where in ("project", "user", "org") else "")
    if kind == "footprint":
        put(os.path.join(base, name + ".pretty", "X.kicad_mod"), footprint(number))
    elif kind == "block":
        block = os.path.join(base, name + ".kicad_blocks", "X.kicad_block")
        put(os.path.join(block, "X.kicad_sch"), block_sheet(number))
        put(os.path.join(block, "X.json"), json.dumps({"description": f"X number {number}", "keywords": "", "fields": {}}))
    elif where == "official":
        put(os.path.join(base, name + ".kicad_symdir", "X.kicad_sym"), symbol_lib(number))
    else:
        put(os.path.join(base, name + ".kicad_sym"), symbol_lib(number))


def fill(text, root, kind):
    k = KINDS[kind]
    ext = ".kicad_symdir" if kind == "symbol" and text.startswith("%o") and ".." not in text else k["ext"]
    for key, value in {"%s": ext, "%o": k["official"], "%t": k["table"], "%k": kind, "%d": root}.items():
        text = text.replace(key, value)
    return text


def rows_of(root, kind, table):
    return [{"nickname": nick, "uri": fill(uri, root, kind), "type": "KiCad", "options": "", "descr": "",
             "enabled": True, "visible": True, **more} for nick, uri, more in table]


def write(root):
    put(os.path.join(root, "rows.json"),
        json.dumps([{"call": "write", "kind": kind, "rows": rows_of(root, kind, table)}
                    for kind in KINDS for table in TABLES.values()]))


def nicknames():
    return list(dict.fromkeys(nick for table in TABLES.values() for nick, _, _ in table)) + ["Nowhere"]


KIND_OF_TABLE = {k["table"]: kind for kind, k in KINDS.items()}


def demo_tables():
    found = []
    for d, dirs, files in os.walk(os.environ["DEMOS"]):
        dirs.sort()
        found += [os.path.join(d, f) for f in sorted(files) if f in KIND_OF_TABLE]
    return found


def build(root, answers):
    answers = iter(json.load(open(answers, encoding="utf-8")))
    calls = []
    for kind, k in KINDS.items():
        for where, name in TABLES:
            answer = next(answers)
            if not answer["ok"]:
                sys.exit(f"the core refused to write {where}'s {name} ({kind}): {answer}")
            put(os.path.join(folder(root, where, kind), fill(name, root, kind)), answer["text"])
        # (KiCad takes the user's switches on its own table, which it can't write)
        os.chmod(os.path.join(folder(root, "official", kind), k["table"]), 0o444)
        for (where, name), number in NUMBER.items():
            put_library(root, where, kind, name, number)
        broken = os.path.join(root, "project", "libs", "Broken" + k["ext"])
        inner = {"symbol": "", "footprint": "/X.kicad_mod", "block": "/X.kicad_block/X.json"}[kind]
        put(broken + inner, "(kicad_symbol_lib (version\n")

        calls += [{"call": "find", "kind": kind, "nickname": nick} for nick in nicknames()]
        calls += [{"call": "status", "kind": kind, "rows": rows_of(root, kind, t)} for t in (PROJECT_ROWS, USER_ROWS, ORG_ROWS)]
        calls.append({"call": "catalog", "kind": kind})
    for f in demo_tables():
        calls.append({"call": "read", "kind": KIND_OF_TABLE[os.path.basename(f)], "file": f,
                      "text": open(f, encoding="utf-8", newline="").read()})
    put(os.path.join(root, "calls.json"), json.dumps(calls))

    put(os.path.join(root, "user", "overrides.json"), json.dumps({kind: OVERRIDES for kind in KINDS}))
    put(os.path.join(root, "project", "p.kicad_pro"),
        json.dumps({"meta": {"filename": "p.kicad_pro", "version": 3},
                    "text_variables": {"LIBDIR": "libs", "UP": "../other"}}))
    put(os.path.join(root, "project", "p.kicad_sch"),
        '(kicad_sch (version 20250114) (generator "eeschema") (generator_version "9.0") '
        '(uuid "00000000-0000-4000-8000-000000000001") (paper "A4") (lib_symbols) '
        '(sheet_instances (path "/" (page "1"))) (embedded_fonts no))\n')


if __name__ == "__main__":
    if sys.argv[1] == "write":
        write(sys.argv[2])
    else:
        build(sys.argv[2], sys.argv[3])
