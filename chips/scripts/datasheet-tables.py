# SPDX-License-Identifier: AGPL-3.0-or-later
"""Reads the pin tables out of the makers' datasheets, for the tests to compare the chip modules with.

  python chips/scripts/datasheet-tables.py <folder> chips/test/datasheets

The folder has the PDFs the modules name as sources, as rp2040.pdf, esp32.pdf, wroom32e.pdf, and stm32g431.pdf. Needs
PyMuPDF. The PDFs lose the place of some underscores and spaces, so names are written without either: TIM2CH1.
"""

import re
import sys
from pathlib import Path

import pymupdf

src, out = Path(sys.argv[1]), Path(sys.argv[2])


def squash(cell):
    return re.sub(r"[\s_]+", "", cell or "")


def rows(pdf, first, last):
    """Every table row on the pages (counted from 1), squashed."""
    doc = pymupdf.open(src / pdf)
    for n in range(first, last + 1):
        for table in doc[n - 1].find_tables().tables:
            for row in table.extract():
                yield [squash(c) for c in row]


def write(name, what, lines):
    text = f"# {what}\n# Read by chips/scripts/datasheet-tables.py; names without _ and spaces.\n"
    (out / name).write_text(text + "\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print(name, len(lines))


# STM32G431, DS12589 Rev 6: table 12 (pages 51-60), pins of nine packages and the additional functions; table 13 (pages
# 61-66), the alternate functions AF0 to AF15.
lines = []
for r in rows("stm32g431.pdf", 51, 60):
    if len(r) == 15 and re.match(r"P[A-G]\d", r[9]):
        extra = [f for f in re.split(r"[,/]", r[14]) if f not in ("", "-")]
        lines.append(" ".join(["PIN", re.match(r"P[A-G]\d+", r[9])[0], ",".join(r[:9]), *extra]))
for r in rows("stm32g431.pdf", 61, 66):
    if len(r) == 18 and re.fullmatch(r"P[A-G]\d+", r[1]):
        lines.append(" ".join(["AF", r[1], *(f"{i}={c}" for i, c in enumerate(r[2:]) if c not in ("", "-"))]))
text = " ".join(pymupdf.open(src / "stm32g431.pdf")[59].get_text().split())  # note 5 under table 12
note = re.search(r"internal pull-up on ([PAB0-9, ]+) pins and the internal pull-down on (P\w+) pin are activated", text)
lines += [f"RESET {p.strip()} Pull-Up" for p in note[1].split(",")] + [f"RESET {note[2]} Pull-Down"]
write("stm32g431.txt", "STM32G431: DS12589 Rev 6, tables 12 and 13", lines)

# ESP32 v5.3: table IO_MUX (page 69), the matrix (pages 63-68). The module's pins (its datasheet v2.1, pages 11-12).
lines = []
for r in rows("esp32.pdf", 69, 69):
    if len(r) == 25 and r[0].isdigit() and "GPIO" in r[14]:
        analog = [c for c in r[5:8] if c]
        mux = [f"{i}={r[10 + 2 * i]}:{r[11 + 2 * i]}" for i in range(6) if r[10 + 2 * i]]
        lines.append(" ".join(["PAD", r[14], r[0], *analog, *mux]))
        for name, pull in (("wpu", "Pull-Up"), ("wpd", "Pull-Down")):
            if name in r[23] + r[24]:  # during reset, or right after
                lines.append(f"RESET {r[14]} {pull}")
for r in rows("esp32.pdf", 63, 68):
    if len(r) == 5 and r[0].isdigit():
        lines.append(" ".join(["MATRIX", r[0], r[1], r[4]]))
for r in rows("wroom32e.pdf", 11, 12):
    pad = re.match(r"GPIO\d+", r[3]) if len(r) >= 4 else None
    if pad and r[1].isdigit():
        lines.append(f"MODULE {pad[0]} {r[1]}")
write("esp32.txt", "ESP32: Series Datasheet v5.3, appendix A; ESP32-WROOM-32E Datasheet v2.1, table 3", lines)

# RP2040, release 14: table 280 (the functions, as text: one line for each GPIO) and section 5.5.3's pin tables.
doc = pymupdf.open(src / "rp2040.pdf")
lines = []
for page in doc:
    text = page.get_text()
    if "User Bank Functions" not in text or "Table 280" not in text or "OVCUR DET" not in text:
        continue
    for r in rows("rp2040.pdf", page.number + 1, page.number + 1):
        if r[0].isdigit() and len(r) >= 10:
            lines.append(" ".join(["GPIO", r[0], *(f"{i}={c}" for i, c in enumerate(r[1:10], 1) if c)]))
for page in doc:
    if "GPIO pins" in page.get_text() and "Digital IO (FT)" in page.get_text():
        for n in range(page.number + 1, page.number + 4):
            for r in rows("rp2040.pdf", n, n):
                if len(r) > 2 and re.fullmatch(r"(GPIO\d+(/ADC\d)?|QSPI\w+|USBD[PM])", r[0]) and r[1].isdigit():
                    lines.append(f"PIN {r[0]} {r[1]}")
                    if r[4].startswith("Pull"):
                        lines.append(f"RESET {r[0].split('/')[0]} {r[4]}")
        break
write("rp2040.txt", "RP2040 Datasheet, release 14: table 280 and section 5.5.3", lines)
