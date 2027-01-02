# SPDX-License-Identifier: AGPL-3.0-or-later
"""Reads the pin tables out of the makers' datasheets, for the tests to compare the chip modules with.

  python chips/scripts/datasheet-tables.py <folder> chips/test/datasheets [chip...]

The folder has the PDFs the modules name as sources: rp2040.pdf, rp2350.pdf, stm32g431.pdf, esp32.pdf, wroom32e.pdf, and
for each of the later ESP32s its own (esp32-s3.pdf), its reference manual (esp32-s3-trm.pdf), and its modules'
(esp32-s3-wroom-1.pdf). Needs PyMuPDF. The PDFs lose the place of some underscores and spaces, so names are written
without either: TIM2CH1.
"""

import re
import sys
from pathlib import Path

import pymupdf

src, out, only = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3:]


def squash(cell):
    return re.sub(r"[\s_]+", "", cell or "")


def tables(pdf, first, last):
    """Every table on the pages (counted from 1), as rows, squashed."""
    doc = pymupdf.open(src / pdf)
    for n in range(first, last + 1):
        for table in doc[n - 1].find_tables().tables:
            yield [[squash(c) for c in row] for row in table.extract()]


def rows(pdf, first, last):
    return (row for table in tables(pdf, first, last) for row in table)


def write(name, what, lines):
    text = f"# {what}\n# Read by chips/scripts/datasheet-tables.py; names without _ and spaces.\n"
    (out / name).write_text(text + "\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print(name, len(lines))


def stm32g431():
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


def esp32():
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


def rp2040():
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


def rp2350():
    # Release 9: table 3 (the functions of bank 0) and table 5 (of the QSPI and USB pins), section 14.8's pin tables.
    lines = []
    for r in rows("rp2350.pdf", 18, 21):
        cells = [f"{i}={c}" for i, c in enumerate(r[1:]) if c]
        if len(r) == 13 and r[0].isdigit():
            lines.append(" ".join(["GPIO", r[0], *cells]))
        elif len(r) >= 10 and re.match(r"(QSPI|USB)", r[0]):
            lines.append(" ".join(["BANK1", r[0], *cells]))
    for r in rows("rp2350.pdf", 1333, 1335):
        if len(r) >= 6 and re.fullmatch(r"GPIO\d+(ADC\d)?|QSPIS\w+|USBD[PM]", r[0]):
            lines.append(f"PIN {r[0]} {r[1]} {r[2]}")
            if r[5].startswith("Pull"):
                lines.append(f"RESET {r[0].split('ADC')[0]} {r[5]}")
    write("rp2350.txt", "RP2350 Datasheet, release 9: tables 3 and 5, and section 14.8", lines)


def espressif(name, pages, matrix, modules):
    """A later ESP32: section 2 of its datasheet (the pages), the GPIO matrix in its manual, and its modules' pins."""
    lines, pads, gpio_of, package = [], {}, {}, 0
    found = list(tables(f"{name}.pdf", *pages))

    def column(table, *titles):
        """The row with the titles, and where they are in it."""
        for i, row in enumerate(table[:3]):
            if all(x in row for x in titles):
                return i, [row.index(x) for x in titles]
        return None

    # The IO MUX: pin, GPIO, and a name and type for each function. A second package starts at its first GPIO again.
    seen = set()
    for table in found:
        # (the first function's column is "F0" or "0", and the type beside it has a footnote's number in some)
        at = next((a for f in ("F0", "0") for kind in ("3Type", "Type") if (a := column(table, f, kind))), None)
        for r in table[at[0] + 1 :] if at else []:
            if not (r[0].isdigit() and re.fullmatch(r"GPIO\d+", r[1])):
                continue
            if (package, r[1]) in seen:
                package += 1
            seen.add((package, r[1]))
            lines.append(f"PIN {package} {r[1]} {r[0]}")
            first = at[1][0]
            mux = [(i // 2, r[first + i].strip("–"), r[first + i + 1]) for i in range(0, len(r) - first - 1, 2)]
            pads[r[1]] = [f"{n}={f}:{kind}" for n, f, kind in mux if f and not re.fullmatch(r"GPIO\d+", f)]
            gpio_of[(package, r[0])] = gpio_of[mux[0][1]] = r[1]
    # The analog functions, and the low-power IO MUX's.
    for table in found:
        head = " ".join(c for r in table[:2] for c in r)
        if "AnalogFunction" in head or "LPIOMUXFunction" in head:
            for r in table[2:]:
                # (or by the pin's number, where the pad has another name there: XTAL_32K_P)
                pad = next((m[1] for c in r[:3] if (m := re.fullmatch(r"(?:RTC|LP)?(GPIO\d+)", c))), gpio_of.get((0, r[0])))
                for c in r[(1 if pad and r[0].isdigit() else 0) :] if pad else []:
                    c = re.sub(r"^\d(?=LP)", "", c)  # a footnote
                    if c and not re.fullmatch(r"\d+|[—–]|[IO]1?(/O)?(/T)?|(RTC|LP)?GPIO\d+|VDDSPI", c) and c not in pads[pad]:
                        pads[pad].append(c)
    lines += [" ".join(["PAD", pad, *cells]) for pad, cells in pads.items()]
    # What the pads do at reset and right after: a pull-up, a pull-down, or USB's own.
    package, resets = -1, {}
    for table in found:
        at = column(table, "AtReset", "AfterReset")
        for r in table[at[0] + 1 :] if at else []:
            package += r[0] == "1"
            pad = gpio_of.get((package, r[0]))
            text = r[at[1][0]] + r[at[1][1]]
            if pad and re.search(r"WP[UD]|USBPU", text):
                resets[pad] = "Pull-Down" if "WPD" in text else "Pull-Up"
    lines += [f"RESET {pad} {pull}" for pad, pull in resets.items()]
    # Glitches at power-up. A pad with two has its name on the first line only.
    for c in ("XTAL32KP", "XTAL32KN"):
        gpio_of[c] = next(p for p, cells in pads.items() if c in cells)
    for table in found:
        if "TypicalTimePeriod" in "".join(table[0]):
            for r in table[1:]:
                pad = gpio_of.get(r[0], r[0]) or pad
                lines.append(f"GLITCH {pad} {'high' if 'High' in r[1] else 'low'}")
    # The pads that are read at reset, and the pull each has then.
    for table in tables(f"{name}.pdf", pages[1] + 1, pages[1] + 10):
        if "StrappingPin" in table[0]:
            lines += [f"STRAP {gpio_of.get(r[0], r[0])} {r[1]}" for r in table[1:]]
            break
    for r in rows(f"{name}-trm.pdf", *matrix):
        if len(r) in (6, 7) and r[0].isdigit():
            lines.append(f"MATRIX {r[0]} {r[1] or '-'} {r[4] or '-'}")
    for module in modules:
        seen = set()  # (the C5's have a second table, for a variant)
        for r in rows(f"{name}-{module}.pdf", 9, 16):
            if len(r) == 4 and r[1].isdigit() and r[1] not in seen:
                seen.add(r[1])
                gpios = [m[0] for f in r[3].split(",") if (m := re.match(r"GPIO\d+", f))]
                # (a footnote's number after it, like GPIO26 2, is no part of the name)
                lines += [f"MODULE {module} {g if g in pads else g[:-1]} {r[1]}" for g in gpios]
    what = f"{name.upper()}: its datasheet, section 2; its reference manual, the GPIO matrix; its modules' datasheets"
    write(f"{name}.txt", what, lines)


chips = {
    "stm32g431": stm32g431,
    "esp32": esp32,
    "rp2040": rp2040,
    "rp2350": rp2350,
    "esp32-s3": lambda: espressif("esp32-s3", (16, 24), (483, 492), ["wroom-1", "wroom-2", "mini-1"]),
    "esp32-c3": lambda: espressif("esp32-c3", (16, 21), (169, 173), ["wroom-02", "mini-1"]),
    "esp32-c6": lambda: espressif("esp32-c6", (16, 23), (257, 261), ["wroom-1", "mini-1"]),
    "esp32-s2": lambda: espressif("esp32-s2", (12, 28), (177, 181), ["wroom", "wrover", "solo-2", "mini-1", "mini-2"]),
    "esp32-h2": lambda: espressif("esp32-h2", (12, 21), (229, 236), ["mini-1", "wroom-02c"]),
    "esp32-c5": lambda: espressif("esp32-c5", (16, 32), (317, 322), ["wroom-1", "mini-1"]),
    "esp32-p4": lambda: espressif("esp32-p4", (13, 35), (991, 1002), []),
}
for name in only or chips:
    chips[name]()
