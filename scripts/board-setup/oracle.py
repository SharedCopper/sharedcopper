#!/usr/bin/env python3
"""Board Setup's pages as KiCad reads them (scripts/board-setup/smoke.sh). For each project:
  1. the board's project file at the end (the drc step's) holds every page's state as the last piecesState, the
     schematic's copy holds the shared ones (net classes, assignments, text variables); the one project file a
     download writes (the drc step's downloadProjectFile; and mergedWithOpened, the merge into a copy without the
     board's changes, as the server's schematic document is) has the board's sections from the board's copy and the
     rest from the other;
  2. DRC: our core's after the steps, as the server's DRC job runs it (the drc step: the board as the session saves
     it, loaded with the board's project file) equals the pristine kicad-cli's (`pcb drc --format json --units mm
     --severity-all`) on those two files, and differs from kicad-cli's on the original files (the changes took
     effect).

  oracle.py <kicad-cli> <oracle lib dir> <sync dir> <work dir> <project .kicad_pcb ...>
Exit 1 when one check fails."""
import json
import os
import shutil
import subprocess
import sys
from collections import Counter

cli, cli_lib, sync, work, boards = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5:]
failed = False

cfg = os.path.join(work, "cfg")
for v in (cfg, os.path.join(cfg, "10.99")):
    os.makedirs(v, exist_ok=True)
    open(os.path.join(v, "kicad_advanced"), "w").write("MaximumThreads=8\n")
    open(os.path.join(v, "fp-lib-table"), "w").write("(fp_lib_table\n  (version 7)\n)\n")
    open(os.path.join(v, "sym-lib-table"), "w").write("(sym_lib_table\n  (version 7)\n)\n")


def same(a, b):
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool) and not isinstance(b, bool):
        return abs(a - b) <= 1e-9 * max(1.0, abs(a), abs(b))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(same(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(same(x, y) for x, y in zip(a, b))
    return a == b


def pieces_of(pro):
    """The shared pieces as the core's state has them (project_pieces.h): the classes keyed by name."""
    ns = pro.get("net_settings", {})
    return {
        "net-settings": {
            "classes": {c["name"]: c for c in ns.get("classes", [])},
            "netclass_patterns": ns.get("netclass_patterns"),
            "net_colors": ns.get("net_colors", {}),
            "net_chain_classes": ns.get("net_chain_classes", {}),
        },
        "text-variables": {"text_variables": pro.get("text_variables", {})},
    }


BOARD_KEYS = ("board", "pcbnew", "tuning_profiles", "component_class_settings")


def overlay(into, source):
    """@a source's values over @a into's, objects key by key (project_file.h OverlayJson())."""
    if not isinstance(into, dict) or not isinstance(source, dict):
        return source
    out = dict(into)
    for k, v in source.items():
        out[k] = overlay(into.get(k), v)
    return out


def holds(file, state):
    """Every value of @a state is in @a file (the file may hold more)."""
    if isinstance(state, dict):
        return isinstance(file, dict) and all(k in file and holds(file[k], v) for k, v in state.items())
    return same(file, state)


# The pages kept in the board file (board_file_setup.h), and the board file's values of two others
BOARD_FILE = ("board-stackup", "board-layers", "board-finish", "board-drill-chart", "board-embedded-files", "board-page", "board-net-chains",
              "board-origins", "board-variants")
BOARD_FILE_KEYS = {"board-formatting": "plot", "board-zones": "zone_layer_offsets"}


def board_pages(pro, last):
    """The board-only pages (board_setup.h) that the project file does not hold as the last state."""
    ds = pro.get("board", {}).get("design_settings", {})
    bad = []
    for kiid, state in last.items():
        if not kiid.startswith("board-") or kiid in BOARD_FILE:
            continue
        if kiid == "board-tuning-profiles":
            # (the file keeps a list; the state keys it by name, "order" its place)
            held = {e["profile_name"]: e for e in pro.get("tuning_profiles", {}).get("tuning_profiles_impedance_geometric", [])}
            want = {n: {k: v for k, v in p.items() if k != "order"} for n, p in state["profiles"].items()}
            if not (holds(held, want) and len(held) == len(want) and held):
                bad.append(kiid)
            continue
        if kiid == "board-component-classes":
            if not (holds(pro.get("component_class_settings", {}), state) and state["assignments"]):
                bad.append(kiid)
            continue
        if kiid == "board-layer-pairs":
            # (the file keeps a list of layer ids, PARAM_LAYER_PAIRS; the state keys it by pair, "order" its place)
            def layer_id(name):
                return 0 if name == "F.Cu" else 2 if name == "B.Cu" else 2 * int(name[2:-3]) + 2
            want = [
                {"topLayer": layer_id(p["top"]), "bottomLayer": layer_id(p["bottom"]), "enabled": p.get("enabled", True),
                 **({"name": p["name"]} if p.get("name") else {})}
                for _, p in sorted(state["pairs"].items(), key=lambda kv: (kv[1].get("order", 0), kv[0]))
            ]
            if pro.get("board", {}).get("layer_pairs", []) != want:
                bad.append(kiid)
            continue
        if kiid == "board-layer-presets":
            # (the file keeps a list, PARAM_LAYER_PRESET; the state keys it by name)
            held = {e["name"]: e for e in pro.get("board", {}).get("layer_presets", [])}
            ok = len(held) == len(state["presets"]) > 0
            for name, preset in state["presets"].items():
                e = held.get(name, {})
                shown = sorted(o for o, on in preset["objects"].items() if on)
                ok = (ok and e.get("flipBoard") == preset["flip"] and len(e.get("layers", [])) == len(preset["layers"])
                      and sorted(e.get("renderLayers", [])) == shown)
            if not ok:
                bad.append(kiid)
            continue
        if kiid == "board-bom-presets":
            # (the file keeps lists; the state keys them by name)
            for page, key in (("bom", "bom_presets"), ("formats", "bom_fmt_presets")):
                held = {e["name"]: e for e in ds.get(key, [])}
                if not (held.keys() == state[page].keys() and holds(held, state[page])):
                    bad.append(kiid)
            continue
        if kiid == "board-viewports":
            held = {e["name"]: {k: v for k, v in e.items() if k != "name"} for e in pro.get("board", {}).get("viewports", [])}
            if held != state["viewports"] or not held:
                bad.append(kiid)
            continue
        if kiid == "board-mask-paste":
            # (the one value of the page the project file keeps)
            if not same(ds.get("rules", {}).get("solder_mask_to_copper_clearance"), state["solder_mask_to_copper_clearance"]):
                bad.append(kiid)
            continue
        if kiid == "board-drc-exclusions":
            # (the file keeps a list; the state keys it by sort key)
            def entries(items):
                return sorted(json.dumps(e, sort_keys=True) for e in items)
            if entries(ds.get("drc_exclusions", [])) != entries(state["drc_exclusions"].values()):
                bad.append(kiid)
            continue
        state = {k: v for k, v in state.items() if k != BOARD_FILE_KEYS.get(kiid)}
        if kiid == "board-teardrops":
            # (the file keeps the shapes as a list; the state keys them by target)
            held = {e["td_target_name"]: e for e in ds.get("teardrop_parameters", [])}
            ok = holds(held, state["teardrop_parameters"])
        else:
            ok = holds(ds, state)
        if not ok:
            bad.append(kiid)
    return bad


def write_project(directory, name, text):
    """The project file KiCad gets, as a download writes it: SharedCopper's key taken out, its custom rules as
    <name>.kicad_dru."""
    doc = json.loads(text)
    rules = doc.pop("sharedcopper", {}).get("design_rules")
    with open(os.path.join(directory, name + ".kicad_pro"), "w", encoding="utf-8", newline="") as f:
        f.write(json.dumps(doc, indent=2) + "\n")
    if rules:
        with open(os.path.join(directory, name + ".kicad_dru"), "w", encoding="utf-8", newline="") as f:
            f.write(rules)


def drc(directory, name):
    out = os.path.join(directory, "drc-kicad-cli.json")
    env = dict(os.environ, KICAD_CONFIG_HOME=cfg, LD_LIBRARY_PATH=cli_lib)
    r = subprocess.run([cli, "pcb", "drc", "--format", "json", "--units", "mm", "--severity-all", "-o", out,
                        os.path.join(directory, name + ".kicad_pcb")], capture_output=True, text=True, env=env)
    if not os.path.exists(out):
        return None, f"kicad-cli exit {r.returncode}: {(r.stdout + r.stderr).strip()[-400:]}"
    return json.load(open(out, encoding="utf-8")), None


def canonical(report):
    """The report without its order; a type at DRC_ENGINE's limit (ERROR_LIMIT 199, EXTENDED_ERROR_LIMIT 499: the
    first ones its threads find) as its count, as the drc step keeps it."""
    out = {"at_limit": dict(report.get("at_limit", {}))}
    for k in ("violations", "unconnected_items", "schematic_parity"):
        items = report.get(k, [])
        counts = Counter(v.get("type") for v in items)
        kept = []
        for v in items:
            if counts[v.get("type")] in (199, 499):
                out["at_limit"][v.get("type")] = counts[v.get("type")]
            else:
                kept.append(json.dumps(v, sort_keys=True))
        out[k] = sorted(kept)
    return out


def sections(text, names=("general", "layers", "setup")):
    """The board file's top-level sections named, as text."""
    out = {}
    for name in names:
        start = text.find("\n\t(" + name + "\n")
        if start < 0:
            out[name] = None
            continue
        depth, i, quoted = 0, start + 2, False
        while i < len(text):
            c = text[i]
            if quoted:
                if c == "\\":
                    i += 1
                elif c == '"':
                    quoted = False
            elif c == '"':
                quoted = True
            elif c == "(":
                depth += 1
            elif c == ")":
                depth -= 1
                if depth == 0:
                    break
            i += 1
        out[name] = text[start + 1:i + 1]
    return out


def resaved(board, directory):
    """kicad-cli's own load and save of the board (`pcb upgrade --force`)."""
    copy = os.path.join(directory, "resave.kicad_pcb")
    shutil.copyfile(board, copy)
    env = dict(os.environ, KICAD_CONFIG_HOME=cfg, LD_LIBRARY_PATH=cli_lib)
    r = subprocess.run([cli, "pcb", "upgrade", "--force", copy], capture_output=True, text=True, env=env)
    if r.returncode != 0:
        return None, f"kicad-cli upgrade exit {r.returncode}: {(r.stdout + r.stderr).strip()[-400:]}"
    return open(copy, encoding="utf-8").read(), None


def tally(report):
    return Counter(v.get("type") for v in report.get("violations", []))


for pcb in boards:
    name = os.path.basename(pcb)[: -len(".kicad_pcb")]
    print(f"== {name}")
    steps = json.load(open(os.path.join(sync, f"sync-native-{name}.json"), encoding="utf-8"))["steps"]
    last = [s for s in steps if s.get("do") == "piecesState"][-1]["pieces"]
    drc_step = [s for s in steps if s.get("do") == "drc"][-1]
    board_pro = json.loads(drc_step["projectFile"])

    # 1. Both copies of the project file hold the last state
    sch_files = json.load(open(os.path.join(sync, f"sync-native-{name}.json.copy0.sch.json"), encoding="utf-8"))
    sch_pro = json.loads(sch_files[name + ".kicad_pro"])
    for label, pro in (("board", board_pro), ("schematic", sch_pro)):
        held = pieces_of(pro)
        bad = [k for k in held if not same(held[k], last[k])]
        print(f"  {label} project file: {', '.join(sorted(held))} {'as the last state' if not bad else 'DIFFER: ' + ', '.join(bad)}")
        if bad:
            failed = True
            for k in bad:
                print(f"     {k}: file {json.dumps(held[k])[:300]}")
                print(f"     {' ' * len(k)}  state {json.dumps(last[k])[:300]}")

    rules = last["design-rules"]["sharedcopper"]["design_rules"]
    held_rules = board_pro.get("sharedcopper", {}).get("design_rules")
    print(f"  the board's custom rules: {'in its project file' if held_rules == rules and rules else 'MISSING'}")
    failed |= held_rules != rules or not rules

    bad = board_pages(board_pro, last)
    pages = sorted(k for k in last if k.startswith("board-"))
    print(f"  board project file: {', '.join(pages)} {'as the last state' if pages and not bad else 'DIFFER: ' + ', '.join(bad)}")
    failed |= bool(bad) or not pages

    def merged(text, other):
        doc = json.loads(text)
        return [k for k in sorted(set(other) | set(doc))
                if doc.get(k) != (overlay(other.get(k), board_pro[k]) if k in BOARD_KEYS and k in board_pro else other.get(k))], doc

    opened = json.load(open(os.path.join(os.path.dirname(pcb), name + ".kicad_pro"), encoding="utf-8"))
    for label, text, other in (("download", drc_step["downloadProjectFile"], sch_pro),
                               ("merge into the opened file", drc_step["mergedWithOpened"], opened)):
        wrong, doc = merged(text, other)
        apart = other.get("board") != board_pro.get("board")
        print(f"  the {label}'s project file: {'the board sections of the board copy, the rest as it was' if not wrong else 'DIFFERS in ' + ', '.join(wrong)}"
              f" (board sections apart before: {apart})")
        failed |= bool(wrong) or bool(board_pages(doc, last))
    failed |= opened.get("board") == board_pro.get("board")

    # The board file's pages as KiCad reads them: its own save of our saved board keeps them, and the stackup,
    # layers and setup differ from the original's
    ours_board = os.path.join(sync, f"sync-native-{name}.json.copy0.kicad_pcb")
    resave_dir = os.path.join(work, name, "resave")
    os.makedirs(resave_dir)
    theirs_text, err = resaved(ours_board, resave_dir)
    if err:
        print(f"  board file: {err}")
        failed = True
    else:
        a, b = sections(open(ours_board, encoding="utf-8").read()), sections(theirs_text)
        original = sections(open(pcb, encoding="utf-8").read())
        wrong = [k for k in a if a[k] != b[k] or a[k] is None]
        same_as_before = [k for k in a if a[k] == original[k]]
        print(f"  kicad-cli's save of our board: general, layers, setup {'the same' if not wrong else 'DIFFER: ' + ', '.join(wrong)}"
              f"; unchanged by the steps: {', '.join(same_as_before) or 'none'}")
        failed |= bool(wrong) or bool(same_as_before)

    # 2. DRC: ours as the server runs it == kicad-cli's on the same files; != kicad-cli's on the original files
    original_dir = os.path.join(work, name, "original")
    final_dir = os.path.join(work, name, "final")
    shutil.copytree(os.path.dirname(pcb), original_dir)
    shutil.copytree(os.path.dirname(pcb), final_dir)
    shutil.copyfile(os.path.join(sync, f"sync-native-{name}.json.copy0.kicad_pcb"), os.path.join(final_dir, name + ".kicad_pcb"))
    write_project(final_dir, name, drc_step["projectFile"])
    theirs, err = drc(final_dir, name)
    before, err0 = drc(original_dir, name)
    # (and on the project file the download writes)
    download_dir = os.path.join(work, name, "download")
    shutil.copytree(final_dir, download_dir, ignore=shutil.ignore_patterns("drc-kicad-cli.json"))
    write_project(download_dir, name, drc_step["downloadProjectFile"])
    downloaded, err1 = drc(download_dir, name)
    err = err or err1
    if err or err0:
        print(f"  DRC: {err or err0}")
        failed = True
        continue
    ours = drc_step["report"]
    a, b = canonical(ours), canonical(theirs)
    eq = a == b
    t, t0 = tally(theirs), tally(before)
    limit = f" (at KiCad's limit, compared by count: {json.dumps(b['at_limit'], sort_keys=True)})" if b["at_limit"] else ""
    print(f"  DRC after the steps: {sum(t.values())} violations, {len(theirs.get('unconnected_items', []))} unconnected{limit}; "
          f"ours {'==' if eq else '!='} kicad-cli")
    if not eq:
        failed = True
        if a["at_limit"] != b["at_limit"]:
            print(f"     at the limit: ours {a['at_limit']}, kicad-cli {b['at_limit']}")
        for k in ("violations", "unconnected_items", "schematic_parity"):
            only_ours, only_theirs = set(a[k]) - set(b[k]), set(b[k]) - set(a[k])
            if only_ours or only_theirs:
                print(f"     {k}: {len(only_ours)} only ours, {len(only_theirs)} only kicad-cli")
                for x in sorted(only_ours)[:2]:
                    print(f"       ours: {x[:400]}")
                for x in sorted(only_theirs)[:2]:
                    print(f"       kicad-cli: {x[:400]}")
    embedded = open(ours_board, encoding="utf-8").read()
    kept = "(embedded_files" in embedded and '"notes.txt"' in embedded and '"drawing.pdf"' not in embedded
    print(f"  the board's embedded files: {'notes.txt (the undone one not)' if kept else 'WRONG'}")
    failed |= not kept
    named = sum(1 for v in theirs.get("violations", []) if "big_via_hole" in v.get("description", ""))
    print(f"  violations of the custom rule in kicad-cli's report: {named}")
    same_download = canonical(downloaded) == canonical(theirs)
    failed |= not same_download
    print(f"  DRC with the download's project file: {'as with the board copy' if same_download else 'DIFFERS'}")
    changed = canonical(before) != canonical(theirs)
    delta = {k: t[k] - t0[k] for k in set(t) | set(t0) if t[k] != t0[k]}
    print(f"  the steps changed DRC's report: {'yes ' + json.dumps(delta, sort_keys=True) if changed else 'NO'}")
    if not changed:
        failed = True

print("ORACLE:", "FAIL" if failed else "PASS")
sys.exit(1 if failed else 0)
