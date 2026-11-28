"""What two writers of the same KiCad export must agree on: the oracles of the schematic exports
(scripts/sch-exports/oracle.py) and the board exports (scripts/pcb-exports/oracle.py) compare our core's files with
the pristine pinned kicad-cli's through these.

  timeless(name, data)   the file but for what carries the time, the tool's version or the input's path: our native
                         and wasm cores must write these alike, byte for byte
  canonical(name, data)  what is drawn or listed, in any order (KiCad's ordering patches leave what is drawn alone and
                         fix the order stock KiCad leaves to the R-tree and the standard library)
  same(name, a, b)       canonical() equal (a PNG: at most one pixel in a thousand differs)
Archives (.zip, .tgz: ODB++, IPC-2581 compressed) compare member by member."""
import io
import json
import os
import re
import tarfile
import zipfile
import zlib

TIME_OR_PATH = re.compile(
    r"date|Date|DATE|\(tool |<tool>|\(source |<source>|%%Creator|%%Title|Netlist Version|^\.TIM |Source:"
    # (Gerber and drill headers, position files, IPC-D-356, GenCAD, IPC-2581, ODB++'s misc/info)
    r"|GenerationSoftware|[Cc]reated (by|on)|Printed by|[Gg]enerated by|^USER |^DRAWING |^REVISION "
    r"|SoftwarePackage|SAVE_APP|SAVE_USER|^C  File:|\"(Vendor|Application|Version)\":|origination="
    r"|^# \d{4}-\d\d-\d\dT"
)


def timeless_lines(text):
    return [l for l in text.splitlines() if not TIME_OR_PATH.search(l)]


def archive_members(name, data):
    """An archive's files by path, or None when @a name is not an archive."""
    if name.endswith(".zip"):
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            return {i.filename: z.read(i) for i in z.infolist() if not i.is_dir()}
    if name.endswith(".tgz") or name.endswith(".tar.gz"):
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as t:
            return {m.name: t.extractfile(m).read() for m in t.getmembers() if m.isfile()}
    return None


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
    """What two writers of the same plot, netlist or fabrication file must agree on. Text: every line but those
    carrying the time, the tool's version or the input's path (netlists: a symbol's unit timestamps in one order,
    KiCad patch 0043 sorts them). Plots: what is drawn, in any order: an SVG's or PostScript's drawing lines but the
    pen and colour changes between them, a DXF's entities without their handles, a PDF's content streams' drawing
    lines; a PNG's pixels. Archives: their members'."""
    members = archive_members(name, data)
    if members is not None:
        return {k: canonical(k, v) for k, v in members.items()}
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
    if name.endswith("_stackup.json"):
        # (a layer's colour: KiCad patch 0084 takes a preset's name as KiCad's colour, stock KiCad as the GUI
        # toolkit's named colour, which differs by platform)
        stackup = json.loads(text)
        for layer in stackup.get("layers", []):
            layer.pop("color", None)
        return stackup
    if re.search(r"(^|/)components$", name):
        # (ODB++: a component's height comes from its 3D models, which the web core does not load yet (M13):
        # attributes by name, the height left out)
        names, lines = {}, []
        for l in timeless_lines(text):
            m = re.match(r"^@(\d+) (\S+)$", l)
            if m:
                names[m.group(1)] = m.group(2)
                if m.group(2) != ".comp_height":
                    lines.append(m.group(2))
                continue
            if l.startswith("CMP ") and ";" in l:
                head, attrs = l.rsplit(";", 1)
                kept = [f"{names.get(k, k)}={v}" for k, _, v in (a.partition("=") for a in attrs.split(","))
                        if names.get(k) != ".comp_height"]
                l = head + ";" + ",".join(kept)
            lines.append(l)
        return lines
    text = "\n".join(timeless_lines(text))
    if name.endswith(".cad"):
        # (GenCAD: pads that compare equal share one shape, vias are numbered in sorted order and a device takes one
        # of its footprints' values: with KiCad patch 0083 the first in board order, in stock KiCad whichever
        # std::sort and addresses gave, and stock PADSTACK::Compare() merged pads of different layer sets. So the
        # pad and padstack definitions are left out, pad and via names compared without their numbers, devices
        # without their part)
        lines, skip = [], False
        for l in text.splitlines():
            if l in ("$PADS", "$PADSTACKS"):
                skip = True
            elif l in ("$ENDPADS", "$ENDPADSTACKS"):
                skip = False
            elif not skip and not l.startswith("PART "):
                lines.append(re.sub(r"\bvia\d+\b", "via#", re.sub(r"\bP(AD)?\d+\b", "P#", l)))
        return sorted(lines)
    if name.endswith(".cir") and ".subckt" in text:
        # (a SPICE model's port takes its net's first hierarchical label's name: KiCad patch 0080 takes the labels
        # in KIID order, stock KiCad in the R-tree's)
        text = re.sub(r"(?m)^\+\s+\S+ ;", "+ <port> ;", text)
    text = re.sub(r"\(tstamps ([^)]*)\)", lambda m: "(tstamps " + " ".join(sorted(m.group(1).split())) + ")", text)
    return re.sub(r"<tstamps>([^<]*)</tstamps>", lambda m: "<tstamps>" + " ".join(sorted(m.group(1).split())) + "</tstamps>", text)


def timeless(name, data):
    """The file but for what carries the time or the input's path: native and wasm must write these alike, byte
    for byte (an archive: its members', the archive's own dates aside)."""
    members = archive_members(name, data)
    if members is not None:
        return {k: timeless(k, v) for k, v in members.items()}
    if name.endswith(".png"):
        return data
    if name.endswith(".pdf"):
        data = re.sub(rb"/(CreationDate|ModDate|Producer|Creator|Title) *\((?:[^()\\]|\\.)*\)", b"", data)
        return re.sub(rb"/ID *\[[^\]]*\]", b"", data)
    return "\n".join(timeless_lines(data.decode("utf-8", "replace"))).encode()


def same(name, a, b):
    """Whether two files agree (a PNG: at most one pixel in a thousand differs, as drawing order shifts anti-aliasing
    where items overlap)."""
    members_a, members_b = archive_members(name, a), archive_members(name, b)
    if members_a is not None:
        return sorted(members_a) == sorted(members_b) and all(same(k, members_a[k], members_b[k]) for k in members_a)
    ca, cb = canonical(name, a), canonical(name, b)
    if not name.endswith(".png"):
        return ca == cb
    if ca[:3] != cb[:3]:
        return False
    w, h, bpp, ra, rb = *ca[:3], ca[3], cb[3]
    differ = sum(1 for y in range(h) if ra[y] != rb[y] for x in range(w) if ra[y][x * bpp:(x + 1) * bpp] != rb[y][x * bpp:(x + 1) * bpp])
    return differ <= w * h // 1000


def first_difference(name, a, b, canonical_form=False):
    """Where two files part (inside an archive: its first member that differs), for the report."""
    members_a, members_b = archive_members(name, a), archive_members(name, b)
    if members_a is not None:
        if sorted(members_a) != sorted(members_b):
            return f"members {sorted(set(members_a) ^ set(members_b))[:5]}"
        for k in sorted(members_a):
            if (not same(k, members_a[k], members_b[k])) if canonical_form else timeless(k, members_a[k]) != timeless(k, members_b[k]):
                return f"{k}: {first_difference(k, members_a[k], members_b[k], canonical_form)}"
        return "members agree"
    if canonical_form and not name.endswith(".png"):
        ca, cb = canonical(name, a), canonical(name, b)
        if isinstance(ca, list):
            only_a, only_b = [x for x in ca if x not in cb][:2], [x for x in cb if x not in ca][:2]
            return f"{len(ca)} vs {len(cb)} items, only in one: {only_a!r} / {only_b!r}"
        a, b = ca.encode() if isinstance(ca, str) else ca, cb.encode() if isinstance(cb, str) else cb
    else:
        a, b = timeless(name, a), timeless(name, b)
    at = next((j for j in range(min(len(a), len(b))) if a[j] != b[j]), min(len(a), len(b)))
    return f"{len(a)} vs {len(b)} bytes, first difference at {at}: {a[max(0, at - 60):at + 60]!r} vs {b[max(0, at - 60):at + 60]!r}"


def files_in(d):
    out = {}
    for root, _, names in os.walk(d):
        for f in names:
            path = os.path.join(root, f)
            out[os.path.relpath(path, d).replace(os.sep, "/")] = open(path, "rb").read()
    return out
