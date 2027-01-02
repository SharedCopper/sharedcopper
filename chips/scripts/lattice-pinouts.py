# SPDX-License-Identifier: AGPL-3.0-or-later
"""Reads Lattice's pinout files for the iCE40 and the ECP5, for the tests to compare the chip modules with.

  python chips/scripts/lattice-pinouts.py <folder> chips/test/datasheets

The folder has them by part: ice40hx1k.xlsx, ice5lp4k.xlsx, lfe5u-25f.csv, and so on, from the documentation lists of
https://www.latticesemi.com/Products/FPGAandCPLD/iCE40 and the pages of the other families.

What it writes: "PAD <parts> IOB_3B bank:2 with:IOB_2A G6" and "PIN <parts and package> IOB_3B:44 ...", each row for
every part that has the same. The names are as in the modules.
"""

import csv
import re
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree

src, out = Path(sys.argv[1]), Path(sys.argv[2])
NONE = ("", "-", "–")


def sheets(file):
    """Every sheet of a workbook, as rows of cells."""
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(file) as z:
        text = lambda e: "".join(t.text or "" for t in e.iter(f"{{{ns['m']}}}t"))
        strings = [text(s) for s in ElementTree.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", ns)]
        for name in sorted(n for n in z.namelist() if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", n)):
            rows = []
            for row in ElementTree.fromstring(z.read(name)).iter(f"{{{ns['m']}}}row"):
                cells = {}
                for c in row.findall("m:c", ns):
                    value = c.find("m:v", ns)
                    shown = text(c) if value is None else strings[int(value.text)] if c.get("t") == "s" else value.text
                    cells[re.match("[A-Z]+", c.get("r"))[0]] = " ".join(shown.split())
                rows.append([cells.get(chr(65 + i), "") for i in range(20)])
            yield rows


def merged(rows):
    """Rows that differ only in their part, as one."""
    parts = {}
    for kind, part, *row in rows:
        parts.setdefault((kind, *row), []).append(part)
    return [" ".join([kind, ",".join(dict.fromkeys(names)), *row]) for (kind, *row), names in parts.items()]


def write(name, what, rows):
    lines = merged(rows)
    text = f"# {what}\n# Read by chips/scripts/lattice-pinouts.py; names as in the modules.\n"
    (out / name).write_text(text + "\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print(name, len(lines))


def ice40_pad(name):
    """IOB_3b_G6, CDONE_IOB_35_GBIN5, or HCIOT_0_GBIN_0_1, as the modules have it: the pad, and what else it says."""
    name = re.sub(r"^CDONE_(.*)", r"\1_CDONE", name.upper()).replace("HCIOT_", "IOT_").replace("GBIN_", "GBIN")
    found = re.match(r"(IO[BLRT]_\d+[AB]?|RGB\d|IRLED|BARCODE)(?:_(.*))?$", name)
    if not found:
        return None
    # (The SPI pins are SDO and SDI, or SO and SI. The others are in no data sheet's list of special functions we have.)
    words = re.sub("SPI_", "", found[2] or "").replace("SDO", "SO").replace("SDI", "SI").split("_")
    return found[1], [f"SPI_{w}" if re.fullmatch("SO|SI|SCK|SS", w) else w for w in words if not re.match(r"CBSEL|\d?$", w)]


def ice40():
    rows = []
    for file in sorted(src.glob("ice*.xlsx")):
        part = file.stem.upper()
        for sheet in sheets(file):
            at = next((i for i, r in enumerate(sheet) if r[1] == "Pin Type"), None)
            if at is None:
                continue
            paired = sheet[at][3] == "Differential Pair"
            packages = {i: h for i, h in enumerate(sheet[at]) if i >= (4 if paired else 3) and h}
            pins = {i: [] for i in packages}
            for r in sheet[at + 1 :]:
                is_ = ice40_pad(r[0])
                if not is_:
                    continue
                pad, words = is_
                other = re.match(r"(?:TRUE|COMP)_of_(IO[BT]_\d+[AB])", r[3], re.I) if paired else None
                rows.append(["PAD", part, pad, f"bank:{r[2]}", *([f"with:{other[1].upper()}"] if other else []), *words])
                for i in packages:
                    if r[i] not in NONE:
                        pins[i].append(f"{pad}:{r[i]}")
            for i, header in packages.items():
                code = re.sub(r"^\((\w+)\).*", r"\1", header).replace("WLCS36", "SWG36").replace("16-WLCP", "SWG16")
                rows.append(["PIN", f"{part}-{code}", *pins[i]])
    write("ice40.txt", "iCE40: Lattice's pinout files for each part", rows)


def ecp5():
    codes = {"TQFP144": "TG144", "CABGA256": "BG256", "CSFBGA285": "MG285", "CABGA381": "BG381", "CABGA554": "BG554", "CABGA756": "BG756"}
    rows = []
    for file in sorted(src.glob("lfe5u*.csv")):
        part = file.stem.upper()
        with file.open(encoding="cp1252", newline="") as f:
            sheet = [[c.strip() for c in r] for r in csv.reader(f)]
        at = next(i for i, r in enumerate(sheet) if r and r[0] == "PAD")
        packages = {i: h for i, h in enumerate(sheet[at]) if i >= 7 and h}
        pins = {i: [] for i in packages}
        for r in sheet[at + 1 :]:
            # I/Os, the configuration's pins, and the SerDes's.
            if len(r) < 7 or not re.match(r"P[LRTB]\d+[A-D]$|(CCLK|TCK|TMS|TDI|TDO)$|HD[TR]X|REFCLK", r[1]):
                continue
            if re.match(r"P[LRTB]\d", r[1]):
                is_ = [f"bank:{r[2]}", *([f"dqs:{r[6]}"] if r[6] not in NONE else []), *([w for w in r[3].split("/")] if r[3] not in NONE else [])]
                rows.append(["PAD", part, r[1], *is_])
            for i in packages:
                if len(r) > i and r[i] not in NONE:
                    pins[i].append(f"{r[1]}:{r[i]}")
        for i, name in packages.items():
            rows.append(["PIN", f"{part}-6{codes[name]}C", *pins[i]])
    write("ecp5.txt", "ECP5: Lattice's pinout files for each part", rows)


ice40()
ecp5()
