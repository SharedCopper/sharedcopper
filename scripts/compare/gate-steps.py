#!/usr/bin/env python3
"""The m10-all.sh steps an increment needs: the tiered gate (plans/parity.md "Gate", docs/build/README.md).

  python3 scripts/compare/gate-steps.py [--base REF] [--head REF] [--explain]

Reads the paths changed since the merge base with --base (default origin/master): committed, staged, unstaged and
untracked; with --head, only what that commit changed (to see what a past increment would have run). Changed patches in patches/kicad/ count as the KiCad files they touch (`kicad:<path>`). Each path takes
the first rule in scripts/compare/gate-map.txt that matches it; a path no rule matches selects every step. A chosen
step brings the steps it `needs` (their output is its input: a fresh checkout has none). A script a step of
m10-all.sh runs by name selects that step too, whatever the rules say. Prints
the steps in m10-all.sh's order on one line, for `bash scripts/compare/m10-all.sh $(...)`; --explain says why on
stderr. Fails (exit 2) when the map and m10-all.sh disagree: a step in no area or two, or a rule naming no step.
"""

import argparse
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
MAP = HERE / "gate-map.txt"
GATE = HERE / "m10-all.sh"


def fail(msg):
    print(f"gate-steps: {msg}", file=sys.stderr)
    sys.exit(2)


def git(*args):
    return subprocess.run(["git", "-C", str(ROOT), *args], check=True, capture_output=True, text=True,
                          encoding="utf-8").stdout


def glob_regex(glob):
    """`**` any segments, `*` within a segment, `{name}` part of one segment (captured)."""
    out, i = "", 0
    while i < len(glob):
        if glob.startswith("**/", i):
            out, i = out + "(?:.*/)?", i + 3
        elif glob.startswith("**", i):
            out, i = out + ".*", i + 2
        elif glob[i] == "*":
            out, i = out + "[^/]*", i + 1
        elif glob.startswith("{name}", i):
            out, i = out + "(?P<name>[^/]+?)", i + 6
        else:
            out, i = out + re.escape(glob[i]), i + 1
    return re.compile(out + r"\Z")


def gate_steps():
    steps = re.findall(r"^step (\S+) ", GATE.read_text(encoding="utf-8"), re.M)
    if not steps:
        fail(f"no steps in {GATE}")
    return steps


def step_scripts():
    """scripts/<path> -> the steps whose command names $S/<path>"""
    out = {}
    for name, rest in re.findall(r"^step (\S+) (.*)$", GATE.read_text(encoding="utf-8"), re.M):
        for path in re.findall(r"\$S/([\w./-]+)", rest):
            out.setdefault(f"scripts/{path}", set()).add(name)
    return out


def read_map(steps):
    areas, always, rules, needs = {}, [], [], {}
    for n, raw in enumerate(MAP.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if m := re.fullmatch(r"area (\S+): (.+)", line):
            areas[m[1]] = m[2].split()
        elif m := re.fullmatch(r"always: (.+)", line):
            always = m[1].split()
        elif m := re.fullmatch(r"(\S+) needs: (.+)", line):
            needs[m[1]] = m[2].split()
        elif m := re.fullmatch(r"(\S+) ([-+])> (.+)", line):
            rules.append((n, m[1], glob_regex(m[1]), m[2] == "+", m[3].split()))
        else:
            fail(f"{MAP.name}:{n}: can't read {raw!r}")
    known = set(steps)
    seen = {}
    for area, members in areas.items():
        for s in members:
            if s not in known:
                fail(f"{MAP.name}: area {area} names {s}, which m10-all.sh doesn't run")
            if s in seen:
                fail(f"{MAP.name}: {s} is in areas {seen[s]} and {area}")
            seen[s] = area
    if missing := [s for s in steps if s not in seen]:
        fail(f"{MAP.name}: m10-all.sh steps in no area (add them): {' '.join(missing)}")
    for step, before in needs.items():
        for s in [step, *before]:
            if s not in known:
                fail(f"{MAP.name}: `{step} needs` names {s}, which m10-all.sh doesn't run")
    for n, glob, _, _, targets in rules:
        for t in targets:
            if t.startswith("@") and t[1:] not in areas:
                fail(f"{MAP.name}:{n}: no area {t[1:]}")
            if not t.startswith("@") and t not in ("all", "none", "{name}") and t not in known:
                fail(f"{MAP.name}:{n}: {glob} names {t}, which m10-all.sh doesn't run")
    return areas, always, rules, needs


def changed_paths(base, head):
    """(merge base, changed paths, paths whose change only adds lines, the diff of m10-all.sh)"""
    merge_base = git("merge-base", base, head or "HEAD").strip()
    span = [merge_base, head] if head else [merge_base]
    paths = {p for p in git("diff", "--name-only", "--no-renames", *span).splitlines() if p}
    # A change "only adds" when every line it removes is blank or a comment (a doc comment listing the calls
    # is rewritten when a call is added)
    added_only, current, removes = set(), None, False
    for line in git("diff", "--no-renames", "-U0", *span).splitlines() + ["diff --git end"]:
        if line.startswith("diff --git "):
            if current and not removes:
                added_only.add(current)
            current, removes = None, False
        elif line.startswith("+++ b/"):
            current = line[6:]
        elif line.startswith("-") and not line.startswith("---") and current is not None:
            body = line[1:].strip()
            comment = ("#",) if current.endswith((".sh", ".txt", ".py")) or "/CMakeLists" in current else (
                "//", "/*", "*")
            if body and not body.startswith(comment):
                removes = True
    if not head:
        untracked = set(git("ls-files", "--others", "--exclude-standard").splitlines())
        paths |= untracked
        added_only |= untracked
    gate_diff = git("diff", "--no-renames", "-U0", *span, "--", "scripts/compare/m10-all.sh")
    paths.discard("")
    out = set()
    for p in sorted(paths):
        if p.startswith("patches/kicad/"):
            # The KiCad files the patch touches, before and after the change (a patch can be added, edited or
            # dropped)
            texts = []
            if head:
                new = subprocess.run(["git", "-C", str(ROOT), "show", f"{head}:{p}"], capture_output=True,
                                     text=True, encoding="utf-8", errors="replace")
                if new.returncode == 0:
                    texts.append(new.stdout)
            elif (ROOT / p).exists():
                texts.append((ROOT / p).read_text(encoding="utf-8", errors="replace"))
            old = subprocess.run(["git", "-C", str(ROOT), "show", f"{merge_base}:{p}"], capture_output=True,
                                 text=True, encoding="utf-8", errors="replace")
            if old.returncode == 0:
                texts.append(old.stdout)
            touched = {f for t in texts for f in re.findall(r"^diff --git a/(\S+) b/", t, re.M)}
            if not touched:
                out.add(p)  # not a patch we can read: no rule matches it, so everything runs
            out |= {f"kicad:{f}" for f in touched}
        else:
            out.add(p)
    return merge_base, sorted(out), added_only, gate_diff


def gate_changes(diff):
    """The steps a change to m10-all.sh adds, or None when it changes anything else in it."""
    added = []
    for line in diff.splitlines():
        if line.startswith(("+++", "---")) or not line.startswith(("+", "-")):
            continue
        body = line[1:].strip()
        if not body or body.startswith("#"):
            continue
        m = re.match(r"step (\S+) ", body)
        if line[0] == "+" and m:
            added.append(m[1])
        elif line[0] == "-" and m:
            continue  # a step dropped: nothing to run for it
        else:
            return None
    return added


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--base", default="origin/master")
    ap.add_argument("--head", help="a commit to judge instead of the working tree")
    ap.add_argument("--explain", action="store_true")
    args = ap.parse_args()

    steps = gate_steps()
    known = set(steps)
    areas, always, rules, needs = read_map(steps)
    runs = step_scripts()
    merge_base, paths, added_only, gate_diff = changed_paths(args.base, args.head)
    say = (lambda *a: print(*a, file=sys.stderr)) if args.explain else (lambda *a: None)

    chosen = set()
    for pattern in always:
        chosen |= {s for s in steps if glob_regex(pattern).match(s)}
    say(f"always: {' '.join(s for s in steps if s in chosen)}")
    say(f"changes since {merge_base[:10]} ({args.base}): {len(paths)} paths")
    everything = False
    for p in paths:
        if p == "scripts/compare/m10-all.sh":
            added = gate_changes(gate_diff)
            if added is None:
                everything = True
                say(f"  {p}  [changed beyond adding steps] -> all")
            else:
                chosen |= set(added)
                say(f"  {p}  [steps added] -> {' '.join(added) or 'none'}")
            continue
        if p in runs:
            say(f"  {p}  [run by m10-all.sh] -> {' '.join(sorted(runs[p]))}")
            chosen |= runs[p]
        for n, glob, rx, only_added, targets in rules:
            m = rx.match(p)
            if not m or (only_added and p not in added_only):
                continue
            got = set()
            if "name" in m.groupdict():
                name = m["name"].replace("_", "-")
                named = {s for s in (name, f"{name}-smoke", f"{name}-oracle") if s in known}
                if not named:
                    continue  # names no step: the next rule decides
            for t in targets:
                if t == "all":
                    everything = True
                elif t == "{name}":
                    got |= named
                elif t.startswith("@"):
                    got |= set(areas[t[1:]])
                elif t != "none":
                    got.add(t)
            say(f"  {p}  [{MAP.name}:{n} {glob}] -> {'all' if 'all' in targets else ' '.join(sorted(got)) or 'none'}")
            chosen |= got
            break
        else:
            everything = True
            say(f"  {p}  [no rule] -> all")
    if everything:
        say("full gate: a change maps to every step")
        chosen = known
    todo = sorted(chosen)
    while todo:
        for s in needs.get(todo.pop(), []):
            if s not in chosen:
                say(f"  {s}  [needed by a chosen step]")
                chosen.add(s)
                todo.append(s)
    print(" ".join(s for s in steps if s in chosen))


if __name__ == "__main__":
    main()
