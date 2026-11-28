#!/usr/bin/env python3
"""Our core's plot and netlist jobs (core-harness/src/sch_exports.h) against the pristine pinned kicad-cli's, on the
same files (scripts/sch-exports/smoke.sh). The final files are the project as uploaded with the server copy's sheet
files and project file after the smoke's collaborative edits, loaded fresh as the server's export job loads its
snapshot.

  oracle.py prepare <kicad-cli> <oracle lib dir> <core-harness> <exports.json> <sync dir> <work dir> <.kicad_pcb ...>
      the final files; kicad-cli's files (cli-<i>/) and the native harness's (native-<i>/, `core-harness sch export`)
      for every export; <work>/jobs.tsv lists the same jobs for the wasm harness (wasm-<i>/)
  oracle.py compare <exports.json> <work dir> <.kicad_pcb ...>
      native == wasm byte for byte, but for what carries the time, the tool's version and the input's path (dates,
      `(tool ...)`, `(source ...)`, OrcadPCB2's header, CadStar's .TIM, Allegro's "! Source:", a PDF's
      /CreationDate, /ModDate, /Producer, /Title and /ID) and a DXF's numbers past nine digits (libm); and both
      == kicad-cli as canonical() reads them (what is drawn, in any order: KiCad patches 0078-0080 fix the order
      stock KiCad leaves to the R-tree and the standard library)
Exit 1 when one check fails."""
import json
import os
import re
import shutil
import subprocess
import sys
import zlib

FLAGS = ["black-and-white", "exclude-drawing-sheet", "draw-hop-over", "exclude-pdf-property-popups",
         "exclude-pdf-hierarchical-links", "exclude-pdf-metadata", "no-background-color", "no-antialias"]


TIME_OR_PATH = re.compile(r"date|Date|\(tool |<tool>|\(source |<source>|%%Creator|%%Title|Netlist Version|^\.TIM |Source:")


def timeless_lines(text):
    return [l for l in text.splitlines() if not TIME_OR_PATH.search(l)]


def png_pixels(data):
    """An 8-bit PNG's size and its unfiltered rows (the zlib stream of its IDAT chunks, PNG's five filters)."""
    pos, idat, width = 8, b"", 0
    while pos < len(data):
        n = int.from_bytes(data[pos:pos + 4], "big")
        kind, body = data[pos + 4:pos + 8], data[pos + 8:pos + 8 + n]
        if kind == b"IHDR":
            width, height, depth, ctype = int.from_bytes(body[:4], "big"), int.from_bytes(body[4:8], "big"), body[8], body[9]
            bpp = {6: 4, 2: 3, 0: 1, 4: 2}[ctype] * depth // 8
        elif kind == b"IDAT":
            idat += body
        pos += 12 + n
    raw, stride, rows, prev = zlib.decompress(idat), width * bpp, [], bytearray(width * bpp)
    for y in range(height):
        f, line = raw[y * (stride + 1)], bytearray(raw[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        for i in range(stride):
            a = line[i - bpp] if i >= bpp else 0
            b, c = prev[i], prev[i - bpp] if i >= bpp else 0
            if f == 1:
                line[i] = (line[i] + a) & 255
            elif f == 2:
                line[i] = (line[i] + b) & 255
            elif f == 3:
                line[i] = (line[i] + (a + b) // 2) & 255
            elif f == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[i] = (line[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        rows.append(bytes(line))
        prev = line
    return width, height, bpp, rows


def canonical(name, data):
    """What two writers of the same plot or netlist must agree on. Netlists: every line but those carrying the
    time, the tool's version or the input's path (and a symbol's unit timestamps in one order: KiCad patch 0043
    sorts them). Plots: what is drawn, in any order (KiCad patch 0078 plots ties by KIID where stock KiCad leaves
    them to the R-tree and std::sort): an SVG's or PostScript's drawing lines but the pen and colour changes between
    them, a DXF's entities without their handles, a PDF's content streams' drawing lines; a PNG's pixels."""
    if name.endswith(".png"):
        return png_pixels(data)
    if name.endswith(".pdf"):
        # (a text's glyph codes and its stroke font's name are numbered by first use, so by drawing order: a text
        # is compared by where it goes and its size)
        lines = []
        for m in re.finditer(rb"stream\r?\n(.*?)\r?\nendstream", data, re.S):
            try:
                body = zlib.decompress(m.group(1))
            except zlib.error:
                continue  # (an embedded font's program)
            for l in body.split(b"\n"):
                # (the pen and colour changes; the fonts' glyph-to-Unicode maps, numbered by first use too)
                if re.search(rb"( w| RG| rg| J| j| d| gs| cm|^q|^Q)\s*$", l) or re.match(rb"^<[0-9A-Fa-f]+> <[0-9A-Fa-f]+>$", l):
                    continue
                if b" Tj" in l or b" TJ" in l:
                    l = re.sub(rb"\((?:[^()\\]|\\.)*\)", b"()", re.sub(rb"/KiCadStroke\d+", b"/F", l))
                lines.append(l)
        return sorted(lines)
    text = data.decode("utf-8", "replace")
    if name.endswith(".svg"):
        # (its elements: a group opens and closes as the pen changes, on the lines of the elements around it)
        return sorted(e for e in re.findall(r"<[^>]*>", "\n".join(timeless_lines(text))) if not re.match(r"</?g[ >]", e))
    if name.endswith(".ps"):
        return sorted(l for l in timeless_lines(text)
                      if not re.search(r"(setrgbcolor|setlinewidth|solidline|dashedline|dottedline|dashdotline|dashdotdotline)$", l))
    if name.endswith(".dxf"):
        pairs = list(zip(text.splitlines()[0::2], text.splitlines()[1::2]))
        entities, cur = [], []
        for code, value in pairs:
            if code.strip() == "0" and cur:
                entities.append(tuple(cur))
                cur = []
            if code.strip() not in ("5", "330"):
                # (a computed arc's radius or angle can differ in the last of its 16 printed digits between
                # libm implementations: values agree to nine significant digits)
                try:
                    value = "%.9g" % float(value) if re.match(r"^\s*-?[\d.]+(e-?\d+)?\s*$", value) else value
                except ValueError:
                    pass
                cur.append((code.strip(), value))
        return sorted(entities + [tuple(cur)])
    text = "\n".join(timeless_lines(text))
    if name.endswith(".cir") and ".subckt" in text:
        # (a SPICE model's port takes its net's first hierarchical label's name: KiCad patch 0080 takes the labels
        # in KIID order, stock KiCad in the R-tree's)
        text = re.sub(r"(?m)^\+\s+\S+ ;", "+ <port> ;", text)
    text = re.sub(r"\(tstamps ([^)]*)\)", lambda m: "(tstamps " + " ".join(sorted(m.group(1).split())) + ")", text)
    return re.sub(r"<tstamps>([^<]*)</tstamps>", lambda m: "<tstamps>" + " ".join(sorted(m.group(1).split())) + "</tstamps>", text)


def timeless(name, data):
    """The file but for what carries the time or the input's path: native and wasm must write these alike, byte
    for byte."""
    if name.endswith(".png"):
        return data
    if name.endswith(".pdf"):
        data = re.sub(rb"/(CreationDate|ModDate|Producer|Creator|Title) *\((?:[^()\\]|\\.)*\)", b"", data)
        return re.sub(rb"/ID *\[[^\]]*\]", b"", data)
    return "\n".join(timeless_lines(data.decode("utf-8", "replace"))).encode()


def same(name, a, b):
    """Whether two files agree (a PNG: at most one pixel in a thousand differs, as drawing order shifts anti-aliasing
    where items overlap)."""
    ca, cb = canonical(name, a), canonical(name, b)
    if not name.endswith(".png"):
        return ca == cb
    if ca[:3] != cb[:3]:
        return False
    w, h, bpp, ra, rb = *ca[:3], ca[3], cb[3]
    differ = sum(1 for y in range(h) if ra[y] != rb[y] for x in range(w) if ra[y][x * bpp:(x + 1) * bpp] != rb[y][x * bpp:(x + 1) * bpp])
    return differ <= w * h // 1000


def files_in(d):
    out = {}
    for root, _, names in os.walk(d):
        for f in names:
            path = os.path.join(root, f)
            out[os.path.relpath(path, d).replace(os.sep, "/")] = open(path, "rb").read()
    return out


def label(e):
    o = e["options"]
    return f"{e['kind']} {o.get('format', '')} {' '.join(k for k in o if k != 'format')}".strip()


def projects(boards):
    for pcb in boards:
        yield os.path.basename(pcb)[: -len(".kicad_pcb")], pcb


mode = sys.argv[1]

if mode == "prepare":
    cli, cli_lib, harness, exports_file, sync, work, boards = sys.argv[2:8] + [sys.argv[8:]]
    exports = json.load(open(exports_file, encoding="utf-8"))
    cfg = os.path.join(work, "cfg")
    for v in (cfg, os.path.join(cfg, "10.99")):
        os.makedirs(v, exist_ok=True)
        open(os.path.join(v, "fp-lib-table"), "w").write("(fp_lib_table\n  (version 7)\n)\n")
        open(os.path.join(v, "sym-lib-table"), "w").write("(sym_lib_table\n  (version 7)\n)\n")
    jobs = []
    failed = False
    for name, pcb in projects(boards):
        final_dir = os.path.join(work, name, "final")
        shutil.copytree(os.path.dirname(pcb), final_dir)
        saved = json.load(open(os.path.join(sync, f"sync-native-{name}.json.copy1.sch.json"), encoding="utf-8"))
        for rel, text in saved.items():
            with open(os.path.join(final_dir, rel), "w", encoding="utf-8", newline="") as f:
                f.write(text)
        sch = os.path.join(final_dir, name + ".kicad_sch")
        for i, e in enumerate(exports):
            o = e["options"]
            cli_dir, native_dir = os.path.join(work, name, f"cli-{i}"), os.path.join(work, name, f"native-{i}")
            os.makedirs(cli_dir)
            os.makedirs(native_dir)
            if e["kind"] == "netlist":
                args = [cli, "sch", "export", "netlist", "--format", o.get("format", "kicadsexpr"), "-o", cli_dir + "/", sch]
            else:
                fmt = o.get("format", "pdf")
                args = [cli, "sch", "export", fmt] + [f"--{k}" for k in FLAGS if o.get(k)]
                if o.get("pages"):
                    args += ["--pages", o["pages"]]
                if fmt == "png" and "dpi" in o:
                    args += ["--dpi", str(o["dpi"])]
                args += ["-o", os.path.join(cli_dir, name + ".pdf") if fmt == "pdf" else cli_dir, sch]
            r = subprocess.run(args, capture_output=True, text=True, env=dict(os.environ, KICAD_CONFIG_HOME=cfg, LD_LIBRARY_PATH=cli_lib),
                               cwd=final_dir)
            if r.returncode:
                print(f"  {name} {label(e)}: kicad-cli exit {r.returncode}: {(r.stdout + r.stderr).strip()[-300:]}")
                failed = True
            env = {k: v for k, v in os.environ.items() if k != "LD_LIBRARY_PATH"}
            env["KICAD_CONFIG_HOME"] = cfg
            r = subprocess.run([harness, "sch", "export", sch, e["kind"], json.dumps(o), native_dir], capture_output=True, text=True, env=env)
            if r.returncode:
                print(f"  {name} {label(e)}: native harness exit {r.returncode}: {(r.stdout + r.stderr).strip()[-300:]}")
                failed = True
            jobs.append("\t".join([sch, e["kind"], json.dumps(o), os.path.join(work, name, f"wasm-{i}")]))
    open(os.path.join(work, "jobs.tsv"), "w").write("\n".join(jobs) + "\n")
    sys.exit(1 if failed else 0)

exports_file, work, boards = sys.argv[2], sys.argv[3], sys.argv[4:]
exports = json.load(open(exports_file, encoding="utf-8"))
failed = False
for name, pcb in projects(boards):
    print(f"== {name}")
    for i, e in enumerate(exports):
        sides = {s: files_in(os.path.join(work, name, f"{s}-{i}")) for s in ("cli", "native", "wasm")}
        names = {s: sorted(f) for s, f in sides.items()}
        same_names = names["cli"] == names["native"] == names["wasm"] and names["cli"]
        differ = {s: [f for f in sides["cli"] if f in sides[s] and not same(f, sides[s][f], sides["cli"][f])]
                  for s in ("native", "wasm")}
        # (native and wasm byte for byte, but a DXF's numbers to nine digits: libm's last digit)
        nw = [f for f in sides["native"] if f in sides["wasm"]
              and not (same(f, sides["native"][f], sides["wasm"][f]) if f.endswith(".dxf")
                       else timeless(f, sides["native"][f]) == timeless(f, sides["wasm"][f]))]
        ok = bool(same_names) and not differ["native"] and not differ["wasm"] and not nw
        size = sum(len(d) for d in sides["native"].values())
        print(f"  {label(e):60} {len(sides['native'])} file(s), {size} bytes: "
              + ("native == wasm == kicad-cli" if ok else
                 f"DIFFERS (names {'same' if same_names else names}, native/cli {len(differ['native'])}, wasm/cli {len(differ['wasm'])}, native/wasm {len(nw)})"))
        if not ok:
            failed = True
            for s, other, files in (("native", "cli", differ["native"]), ("wasm", "cli", differ["wasm"]), ("native", "wasm", nw)):
                for f in files[:1]:
                    a, b = timeless(f, sides[s][f]), timeless(f, sides[other][f])
                    at = next((j for j in range(min(len(a), len(b))) if a[j] != b[j]), min(len(a), len(b)))
                    print(f"     {s} vs {other} {f}: {len(a)} vs {len(b)} bytes, first difference at {at}: "
                          f"{a[max(0, at - 50):at + 50]!r} vs {b[max(0, at - 50):at + 50]!r}"[:500])

print("ORACLE:", "FAIL" if failed else "PASS")
sys.exit(1 if failed else 0)
