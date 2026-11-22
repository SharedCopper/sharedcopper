#!/usr/bin/env python3
"""WebGPU has no combined image samplers, and naga's SPIR-V reader rejects them ("invalid id"):
rewrite each `layout( set = S, binding = B ) uniform sampler2D NAME;` in KiCad's RHI shaders into a
texture2D + sampler pair (sampler at binding B + 16) and `#define NAME sampler2D( NAME_t, NAME_s )`,
so the GLSL bodies compile unchanged. Spike tool: copies <src-dir> to <out-dir> rewritten."""
import re, sys, pathlib
src, out = map(pathlib.Path, sys.argv[1:3])
out.mkdir(parents=True, exist_ok=True)
pat = re.compile(r"layout\(\s*set\s*=\s*(\d+)\s*,\s*binding\s*=\s*(\d+)\s*\)\s*uniform\s+sampler2D\s+(\w+)\s*;")
for f in sorted(src.iterdir()):
    text = f.read_text()
    def sub(m):
        s, b, n = m.group(1), int(m.group(2)), m.group(3)
        return (f"layout( set = {s}, binding = {b} ) uniform texture2D {n}_t;\n"
                f"layout( set = {s}, binding = {b + 16} ) uniform sampler {n}_s;\n"
                f"#define {n} sampler2D( {n}_t, {n}_s )")
    new, count = pat.subn(sub, text)
    (out / f.name).write_text(new)
    if count:
        print(f"{f.name}: {count} sampler(s) split", file=sys.stderr)
