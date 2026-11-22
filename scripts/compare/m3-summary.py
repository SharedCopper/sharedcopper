#!/usr/bin/env python3
"""M3 summary: the Cairo and WebGPU runs of scripts/app-test.sh side by side (layer mismatch vs
kicad-cli for each, WebGPU vs Cairo, fit frames, vme-wren frame timings). Markdown on stdout.
  python3 -I scripts/compare/m3-summary.py build/viewer/browser build/viewer/browser-webgpu"""
import json
import statistics
import sys

cairo = json.load(open(sys.argv[1] + "/results.json"))
gpu = json.load(open(sys.argv[2] + "/results.json"))
layers = ["F.Cu", "B.Cu", "F.SilkS", "Edge.Cuts"]


def pct(v):
    return "–" if v is None else f"{100 * v:.2f}%"


def by_board(run):
    return {b["board"]: b for b in run["boards"]}


cb, gb = by_board(cairo), by_board(gpu)
print(f"Cairo run: {cairo['browser']}; WebGPU run: {gpu['browser']} on "
      f"{(gb[next(iter(gb))].get('renderer') or {}).get('gpu')}\n")

print("| Board | " + " | ".join(f"{l} Cairo / WebGPU / W-vs-C" for l in layers) + " |")
print("|---|" + "---|" * len(layers))
med = {l: ([], [], []) for l in layers}
for name in gb:
    row = [name]
    for l in layers:
        c = next((x for x in cb.get(name, {}).get("layers", []) if x.get("layer") == l), {})
        g = next((x for x in gb[name].get("layers", []) if x.get("layer") == l), {})
        cv = c.get("mismatchBeyondTolerance")
        gv = g.get("mismatchBeyondTolerance")
        vv = (g.get("vsOther") or {}).get("mismatchBeyondTolerance")
        for i, v in enumerate((cv, gv, vv)):
            if v is not None:
                med[l][i].append(v)
        row.append(f"{pct(cv)} / {pct(gv)} / {pct(vv)}")
    print("| " + " | ".join(row) + " |")
print("| **median** | " + " | ".join(
    " / ".join(pct(statistics.median(m)) if m else "–" for m in med[l]) for l in layers) + " |")

print("\n| Board | fit frame Cairo ms | fit frame WebGPU ms (core) | open Cairo ms | open WebGPU ms |")
print("|---|---|---|---|---|")
for name in gb:
    c, g = cb.get(name, {}), gb[name]
    print(f"| {name} | {c.get('fitFrame', {}).get('stats', {}).get('total', 0):.1f} | "
          f"{g.get('fitFrame', {}).get('stats', {}).get('total', 0):.1f} | {c.get('openWallMs')} | {g.get('openWallMs')} |")


def timing(run, label):
    t = by_board(run).get("vme-wren", {}).get("timing")
    if not t:
        return
    print(f"\n{label} vme-wren:")
    for k, rows in t.items():
        wall = [r["wallMs"] for r in rows]
        core = [r["coreMs"] for r in rows]
        gpu_ms = [r.get("gpuMs") for r in rows if r.get("gpuMs") is not None]
        cam = sum(1 for r in rows if r.get("cameraOnly"))
        extra = f" gpu med {statistics.median(gpu_ms):.1f}" if gpu_ms else ""
        print(f"  {k}: wall med {statistics.median(wall):.1f} max {max(wall):.1f}; core med "
              f"{statistics.median(core):.1f} max {max(core):.1f}{extra}; cameraOnly {cam}/{len(rows)}; "
              f"per-op wall {[round(w, 1) for w in wall]} core {[round(c, 1) for c in core]}")


timing(cairo, "Cairo")
timing(gpu, "WebGPU")
for run, label in ((cairo, "Cairo"), (gpu, "WebGPU")):
    errs = [b["board"] for b in run["boards"] if b.get("error")]
    print(f"\n{label}: errors on {errs or 'none'}; console errors {len(run.get('consoleErrors', []))}")
