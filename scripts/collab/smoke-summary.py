#!/usr/bin/env python3
# Summarise core-harness/test/collab-smoke.mjs's report: failed checks, op facts, fidelity per board.
import json, sys

d = json.load(open(sys.argv[1], encoding="utf-8"))
print("ok", d["ok"], [c for c in d["checks"] if not c["ok"]])
for k in ("moveProps", "moveComplete", "echoEqualsLocal", "setProps", "timings", "finalSave"):
    print(k, d.get(k))
for board, f in d["fidelity"].items():
    print(board, "items", f.get("total"), "identical", f.get("same"), json.dumps(f.get("byClass")), f.get("error") or "")
    for k, n in sorted(f.get("differences", {}).items(), key=lambda kv: -kv[1]):
        print("    %5d  %s" % (n, k))
    for e in f.get("examples", [])[:4]:
        print("   ", json.dumps(e)[:600])
