#!/usr/bin/env python3
"""Summarize scripts/project-sync/smoke.sh: per project and side, each step's outcome and whether the
three copies converged; then native vs wasm (reports, ops, canonical results, final files).
Exit 1 if anything failed or differs."""
import glob
import json
import os
import sys

out = sys.argv[1]
failed = False


def load(path):
    try:
        return json.load(open(path, encoding="utf-8"))
    except Exception as e:  # noqa: BLE001 (a missing or broken result is reported, not raised)
        return {"ok": False, "error": f"{path}: {e}", "steps": []}


def strip(step):
    """What must agree between native and wasm: everything but timings."""
    s = dict(step)
    s.pop("timings_ms", None)
    return s


names = sorted({os.path.basename(p)[len("sync-native-"):-len(".json")] for p in glob.glob(os.path.join(out, "sync-native-*.json")) if ".json.copy" not in p})
for name in names:
    n = load(os.path.join(out, f"sync-native-{name}.json"))
    w = load(os.path.join(out, f"sync-wasm-{name}.json"))
    print(f"== {name}")
    for side, r in (("native", n), ("wasm", w)):
        steps = r.get("steps", [])
        conv = sum(1 for s in steps if s.get("converged"))
        print(f"  {side}: ok={r.get('ok')} steps={len(steps)} converged={conv}/{len(steps)}" + (f" error={r.get('error')}" if r.get("error") else ""))
        failed |= not r.get("ok")
        for i, s in enumerate(steps):
            res = s.get("result", {}) if isinstance(s.get("result"), dict) else {}
            groups = s.get("groups", [])
            ops = sum(len(g.get("ops", [])) for g in groups)
            report = res.get("report") or []
            sev = {}
            for line in report:
                sev[line["severity"]] = sev.get(line["severity"], 0) + 1
            flag = "" if s.get("ok") and s.get("converged") else "  <-- " + json.dumps({k: s.get(k) for k in ("error", "exception") if s.get(k)} or {"converged": s.get("converged")})[:300]
            extra = ""
            if s.get("do") == "sch":
                sch = s.get("sch", {})
                extra = f" sch steps {sum(1 for x in sch.get('steps', []) if x.get('converged'))}/{len(sch.get('steps', []))} converged"
            elif s.get("do") == "cvpcbSymbols":
                extra = f" symbols={len(res.get('symbols', []))} footprints={res.get('footprints')} unknown={sum(1 for x in res.get('symbols', []) if not x.get('known'))}"
            elif s.get("do") == "cvpcbFootprints":
                extra = f" {res.get('request', {}).get('ref', '-')} total={res.get('total')} first={(res.get('footprints') or [[None, None]])[0][:2]}"
            elif s.get("do") == "assign":
                extra = f" {[(a['ref'], a['fpid']) for a in res.get('assignments', [])]}"
            elif s.get("do") == "decouplingLinks":
                links = res.get("links", [])
                extra = f" same={s.get('linksSame')} " + " ".join(
                    f"{x['capRef']}->{x.get('partRef') or '?'}:{x.get('pin') or '-'}[{x['source'][0]}/{x['how']}{'/!' if x.get('problem') else ''}]" for x in links)[:400]
            elif s.get("do") in ("decouplingSet", "boardFields"):
                extra = f" {s.get('ref')}={s.get('claim', '')!r}"
            elif s.get("do") == "fieldsTable":
                shown = sum(1 for c in res.get("columns", []) if c.get("show"))
                extra = f" rows={len(res.get('rows', []))} symbols={res.get('symbols')} shown={shown}/{len(res.get('columns', []))} edited={res.get('edited')}"
                if res.get("error"):
                    extra += f" refused={res.get('error')!r}"
                if s.get("export"):
                    extra += f" export={s['export'].get('text', '').count(chr(10))} lines"
            elif s.get("do") in ("bom", "bomXml"):
                extra = f" exit={res.get('exitCode')} lines={str(res.get('text', '')).count(chr(10))} same={s.get('bomSame')}"
            elif s.get("do") == "bomPreset":
                p = s.get("presets", {})
                extra = f" user={[x['name'] for x in p.get('bom', []) if not x.get('builtIn')]} formats={[x['name'] for x in p.get('formats', []) if not x.get('builtIn')]}"
                if res.get("error"):
                    extra += f" refused={res.get('error')!r}"
            elif s.get("do") == "pcbMeasure":
                checks = res.get("checks", [])
                extra = f" checks {sum(1 for c in checks if c.get('ok'))}/{len(checks)}" + (f" pad={res['pad']}" if res.get("pad") else "")
                if res.get("error"):
                    extra += f" error={res['error']!r}"
                for c in checks:
                    if not c.get("ok"):
                        extra += f" FAILED@{c.get('event')}:{c.get('failed')} got={json.dumps(c.get('got'))[:300]}"
            elif s.get("do") in ("constraintEdit", "concurrent"):
                kinds = [c[0] for c in s.get("constraints", [])]
                extra = " constraints=" + ",".join(f"{k}x{kinds.count(k)}" for k in sorted(set(kinds)))
                for r in ([res.get("a", {}), res.get("b", {})] if s.get("do") == "concurrent" else [res]):
                    extra += "".join(f" {k}={r[k]}" for k in ("held", "locked", "count", "notice") if r.get(k) is not None)
                if "both" in s:
                    extra += f" both={s['both']}"
            elif s.get("do") == "constraintTool":
                kinds = [c[0] for c in s.get("constraints", [])]
                extra = " constraints=" + ",".join(f"{k}x{kinds.count(k)}" for k in sorted(set(kinds))) + f" calls={len(s.get('result', []))}"
            if s.get("restoreDiff"):
                d = s["restoreDiff"]
                extra += f" restoring left {json.dumps(d['b'])[:300]} for {json.dumps(d['a'])[:300]}"
            if "previewMatches" in s:
                extra += f" preview={'same' if s['previewMatches'] else 'DIFFERS'}"
            if side == "native":
                print(f"    {i:2} {s.get('by')} {s.get('do'):<10} dry={res.get('dryRun', '')!s:<5} ops={ops:<4} report={sev}{extra}{flag}")
                if s.get("previewMatches") is False:
                    print(f"       only the preview lists {json.dumps(s.get('previewOnly'))[:800]}")
            elif flag:
                print(f"    {i:2} (wasm) {s.get('do')}{flag}")
            if side == "native" and s.get("boardDiff"):
                d = s["boardDiff"]
                print(f"       boards differ ({d.get('copies')}) at line {d['line']}: {json.dumps(d['a'])[:500]} vs {json.dumps(d['b'])[:500]}")
                if not any(x.get("boardDiff") for x in steps[:i]):
                    print("       context: " + json.dumps(d.get("context", [])[-14:])[:1500])
            for g in groups:
                if not g.get("serverOk", True) or not g.get("peerOk", True):
                    print(f"       group rejected: {g.get('serverError') or g.get('peerError')}")
    # native == wasm
    ns, ws = n.get("steps", []), w.get("steps", [])
    diffs = [i for i, (a, b) in enumerate(zip(ns, ws)) if strip(a) != strip(b)]
    if len(ns) != len(ws):
        diffs.append("count")
    for c in range(3):
        a = os.path.join(out, f"sync-native-{name}.json.copy{c}.kicad_pcb")
        b = os.path.join(out, f"sync-wasm-{name}.json.copy{c}.kicad_pcb")
        if not (os.path.exists(a) and os.path.exists(b)) or open(a, "rb").read() != open(b, "rb").read():
            diffs.append(f"board copy {c}")
        a = a.replace(".kicad_pcb", ".sch.json")
        b = b.replace(".kicad_pcb", ".sch.json")
        if not (os.path.exists(a) and os.path.exists(b)) or open(a, "rb").read() != open(b, "rb").read():
            diffs.append(f"schematic copy {c}")
    print(f"  native == wasm: {'yes' if not diffs else 'NO, steps/files ' + ', '.join(map(str, diffs))}")
    for i in [d for d in diffs if isinstance(d, int)][:2]:
        a, b = strip(ns[i]), strip(ws[i])
        for k in sorted(set(a) | set(b)):
            if a.get(k) != b.get(k):
                print(f"    step {i} differs in {k}: native {json.dumps(a.get(k))[:400]}")
                print(f"    {' ' * (len(str(i)) + 15 + len(k))}wasm   {json.dumps(b.get(k))[:400]}")
    failed |= bool(diffs)

print("RESULT:", "FAIL" if failed or not names else "PASS")
sys.exit(1 if failed or not names else 0)
