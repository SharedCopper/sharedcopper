"""Summarize scripts/sch-collab/smoke.sh: fidelity per encoding and class (native and wasm must
agree), the apply-path round trip per project, and the scripted edits (every step converged; native
and wasm made the same ops). Exit status 1 if anything failed.

    python3 -I scripts/sch-collab/summary.py build/sch-collab
"""
import glob
import json
import os
import sys

out = sys.argv[1]
ok = True
lines = []


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


# ---- fidelity
totals = {}  # enc -> cls -> [total, same, differ, failed]
apply_rows = []
for path in sorted(glob.glob(os.path.join(out, "fidelity-native-*.json"))):
    name = os.path.basename(path)[len("fidelity-native-"):-5]
    native = load(path)
    wpath = os.path.join(out, f"fidelity-wasm-{name}.json")
    wasm = load(wpath) if os.path.exists(wpath) else None
    if wasm is None:
        lines.append(f"FAIL {name}: no wasm fidelity result")
        ok = False
    else:
        for enc in ("protobuf", "sexpr"):
            if native.get(enc, {}).get("byClass") != wasm.get(enc, {}).get("byClass"):
                lines.append(f"FAIL {name}: native and wasm {enc} counts differ")
                ok = False
        if native.get("apply") != wasm.get("apply"):
            lines.append(f"FAIL {name}: native and wasm apply round trips differ")
            ok = False
    for enc in ("protobuf", "sexpr"):
        for cls, c in native.get(enc, {}).get("byClass", {}).items():
            t = totals.setdefault(enc, {}).setdefault(cls, [0, 0, 0, 0])
            for i, k in enumerate(("total", "same", "differ", "failed")):
                t[i] += c[k]
    if not native.get("fixedPoint", False):
        lines.append(f"NOTE {name}: KiCad's save of the loaded files is not a fixed point (the document starts from the second save): {native.get('fixedPointDiff')}")
    if native.get("duplicates"):
        lines.append(f"NOTE {name}: {native['duplicates']} item(s) had a KIID another item had; replaced as a document starts")
    a = native.get("apply", {})
    m, r = a.get("modify", {}), a.get("readd", {})
    apply_rows.append((name, a.get("items", 0), m.get("same"), r.get("same"), m.get("error") or r.get("error") or ""))
    if not m.get("same") or not r.get("same"):
        ok = False
        for kind, res in (("modify", m), ("readd", r)):
            for f, d in res.get("files", {}).items():
                if not d.get("same"):
                    lines.append(f"FAIL {name} apply {kind}: {f} differs\n  before: {d.get('before')!r}\n  after:  {d.get('after')!r}")

lines.append("\n== Item state round trip (corpus, native; wasm identical unless FAIL above)")
lines.append(f"{'class':28} {'protobuf same/total':>22} {'sexpr same/total':>18}")
classes = sorted(set(totals.get("protobuf", {})) | set(totals.get("sexpr", {})))
for cls in classes:
    p = totals.get("protobuf", {}).get(cls, [0, 0, 0, 0])
    s = totals.get("sexpr", {}).get(cls, [0, 0, 0, 0])
    lines.append(f"{cls:28} {p[1]:>10}/{p[0]:<11} {s[1]:>8}/{s[0]:<9}")
for enc in ("protobuf", "sexpr"):
    t = [sum(v[i] for v in totals.get(enc, {}).values()) for i in range(4)]
    lines.append(f"{enc}: {t[1]}/{t[0]} identical, {t[2]} differ, {t[3]} failed")

diffs = {}
for path in sorted(glob.glob(os.path.join(out, "fidelity-native-*.json"))):
    for sig, n in load(path).get("differences", {}).items():
        diffs[sig] = diffs.get(sig, 0) + n
lines.append("\n== Where round trips differ (encoding:class:s-expression path, count)")
for sig, n in sorted(diffs.items(), key=lambda kv: -kv[1])[:40]:
    lines.append(f"{n:6}  {sig}")

lines.append("\n== Apply path (every item set to its own state; every item but sheets removed + re-added)")
for name, items, m, r, err in apply_rows:
    lines.append(f"{name:36} items {items:5}  modify {'same' if m else 'DIFF'}  re-add {'same' if r else 'DIFF'} {err}")

# ---- scripted edits
lines.append("\n== Scripted edits (3 copies; native vs wasm)")
for path in sorted(glob.glob(os.path.join(out, "edit-native-*.json"))):
    if ".copy" in path:
        continue
    name = os.path.basename(path)[len("edit-native-"):-5]
    native = load(path)
    wpath = os.path.join(out, f"edit-wasm-{name}.json")
    wasm = load(wpath) if os.path.exists(wpath) else {"steps": []}
    steps = native.get("steps", [])
    done = [s for s in steps if not s.get("skipped")]
    conv = sum(1 for s in done if s.get("converged"))
    same = native == wasm
    files_same = all(
        load(f"{path}.copy{i}.json") == load(f"{wpath}.copy{i}.json") for i in range(3)
        if os.path.exists(f"{wpath}.copy{i}.json"))
    nops = sum(len(s.get("ops", [])) for s in done)
    lines.append(f"{name:36} steps {len(done):2} (skipped {len(steps) - len(done)}), converged {conv}/{len(done)}, "
                 f"ops {nops}, native==wasm {'yes' if same else 'NO'}, files {'same' if files_same else 'DIFFER'}")
    for s in steps:
        if not s.get("skipped") and (not s.get("ok") or not s.get("converged") or not s.get("serverOk", True)):
            lines.append(f"   FAIL step {s.get('by')} {s.get('do')}: {s.get('error') or s.get('serverError') or s.get('peerError') or 'not converged'}")
    if not native.get("ok") or not same or not files_same or conv != len(done):
        ok = False
        if not same:
            for i, (a, b) in enumerate(zip(native.get("steps", []), wasm.get("steps", []))):
                if a != b:
                    lines.append(f"   first native/wasm difference at step {i}: {a.get('do')}")
                    break

lines.append("\nRESULT " + ("PASS" if ok else "FAIL"))
print("\n".join(lines))
sys.exit(0 if ok else 1)
