# SPDX-License-Identifier: AGPL-3.0-or-later
"""Reads the pin tables out of the makers' datasheets, for the tests to compare the chip modules with.

  python chips/scripts/datasheet-tables.py <folder> chips/test/datasheets [chip...]

The folder has the PDFs the modules name as sources: rp2040.pdf, rp2350.pdf, stm32g431.pdf, esp32.pdf, wroom32e.pdf, for
each of the later ESP32s its own (esp32-s3.pdf), its reference manual (esp32-s3-trm.pdf), and its modules'
(esp32-s3-wroom-1.pdf), for each nRF its product specification (nrf52840.pdf), and for the SAMs and AVRs samd21.pdf, avr64dd32.pdf, and so on.
Needs PyMuPDF. The PDFs lose the place of some underscores and spaces, so names are written without either: TIM2CH1.
(The AVRs' have neither, and are written as the modules do: USART0_TXD.) The classic AVRs' are named the same way:
atmega328p.pdf, attiny25.pdf. So are the CH32s', by their datasheets: ch32v203.pdf.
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


def write(name, what, lines, names="names without _ and spaces"):
    text = f"# {what}\n# Read by chips/scripts/datasheet-tables.py; {names}.\n"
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


def nordic(name, packages, ids, selectors, near_radio=()):
    """The nRF52's tables of pins are read by where their words are: PyMuPDF takes every second row of some for no row at
    all. It reads the nRF54L's, which have the pin's number halfway down its row."""
    doc = pymupdf.open(src / f"{name}.pdf")
    signal = re.compile(r"(P\d\.\d\d|AIN\d|XL\d|NFC\d|TRACE(CLK|DATA\[?\d\]?)|n?RESET|SWO|D[+-])")
    pads, pins, lines = {}, [], []

    def page_lines(n):
        """The words of a page (counted from 1) by line: [(x, word), ...]."""
        at, line = None, []
        for x, y, _, _, word, *_ in sorted(doc[n - 1].get_text("words"), key=lambda w: (round(w[1]), w[0])):
            if y > 790:  # the foot of the page
                break
            if at is None or abs(y - at) > 2.5:
                if line:
                    yield sorted(line)
                at, line = y, []
            line.append((x, word))
        yield sorted(line)

    def add(package, pin, clock=False):
        pins.append((package, {"pin": pin, "names": [], "low": False, "clock": clock, "notes": ""}))
        return pins[-1][1]

    for package, first, last in packages if name.startswith("nrf54") else []:
        row = None
        for n in range(first, last + 1):
            for table in doc[n - 1].find_tables().tables:
                cells = [[c or "" for c in r] for r in table.extract()]
                for r in cells[1:] if cells[0][0] == "Pin" else []:
                    if r[0]:
                        row = add(package, r[0], r[1] == "Yes")
                    row["names"] += [m[0] for m in signal.finditer(" ".join(r[2].split()))]
                    row["notes"] += " " + " ".join(f"{r[4]} {r[5]}".split())
    for package, first, last in packages if name.startswith("nrf52") else []:
        columns, row = None, None
        # Where the table of this package starts and ends: each has a section with a title, and may share a page.
        inside = False
        for n in range(first, last + 1):
            for line in page_lines(n):
                text = " ".join(w for _, w in line)
                if m := re.match(r"\d+(?:\.\d+)+ (\S+) (?:pin|ball) assignments$", text):
                    inside = m[1] == package
                    row = None
                elif re.match(r"\d+(\.\d+)+ [A-Z]", text):
                    inside = False
                elif inside and [w for _, w in line][:1] == ["Pin"] and "Name" in text:
                    at = {w: x for x, w in line}
                    columns = [at["Name"] - 3, at.get("Function", at.get("Type")) - 3, at.get("Recommended", at.get("Description")) - 3]
                elif inside and columns:
                    pin = [w for x, w in line if x < columns[0]]
                    names = [s[0] for x, w in line if columns[0] <= x < columns[1] for s in signal.finditer(w)]
                    notes = " ".join(w for x, w in line if x >= columns[2])
                    if pin:
                        row = None
                        if len(pin) == 1 and re.fullmatch(r"[A-Z]{0,2}\d{1,2}", pin[0]):
                            row = add(package, pin[0])
                    if row:
                        row["names"] += names
                        row["low"] |= "low frequency" in notes
                        row["notes"] += " " + " ".join(w for x, w in line if x >= columns[1])
    for package, row in pins:
        pad = next((s for s in row["names"] if re.match(r"P\d|D", s)), None)
        if not pad:
            continue
        lines.append(f"PIN {package} {pad} {row['pin']}{' LOW' if row['low'] else ''}")
        about = [s.replace("[", "").replace("]", "") for s in row["names"] if s != pad]
        if "(SWO)" in row["notes"] and "SWO" not in about:
            about.append("SWO")
        if row["clock"]:
            about.append("CLOCK")
        # "SPIM SCK ... SPIM00/21": a signal that some instances have only there
        for what in re.findall(r"\b(?:SPIM|SPIS|UARTE) (?:SCK|SDO|SDI|CSN|DCX|TXD|RXD|CTS|RTS)\b|\bQSPI (?:SCK|CSN|D\d)|\bGRTC (?:PWM|CLKOUT\w+)", row["notes"]):
            one, sig = what.split(" ")
            on = re.search(rf"{one}(\d\d/\d\d)", row["notes"])
            about.append(f"{one}{on[1] if on else ''}.{sig}")
        about.sort()
        if pads.setdefault(pad, about) != about:
            sys.exit(f"{name}: {pad} is {pads[pad]}, and in {package} {about}")
    lines += [" ".join(["PAD", pad, *about]) for pad, about in sorted(pads.items())]
    for n in near_radio:
        for line in page_lines(n):
            if m := re.match(r"(?:\d+ )?(P0\.\d\d)(?: \d+)*(?: Low drive, .*)?$", " ".join(w for _, w in line)):
                lines.append(f"LOW {m[1]}")
    words = r"(?:SPI[MS]|TWI[MS]|UARTE|PWM|PDM|I2S|QDEC|SAADC|USBD|NFCT|QSPI|COMP|LPCOMP)\d*"
    seen = {}
    for n in range(ids[0], ids[1] + 1):
        text = " ".join(doc[n - 1].get_text().split())
        for a, one in re.findall(rf"(0x[45]0[0-9A-F]{{6}}) \w+ ({words})\b", text):
            seen[one] = a
    lines += [f"ID {a} {one}" for one, a in sorted(seen.items(), key=lambda s: (s[1], s[0]))]
    for one, (first, last) in selectors.items():
        found = {s for n in range(first, last + 1) for s in re.findall(r"PSEL\.?([A-Z]+\d?(?:\[\d\])?)(?!\w)", doc[n - 1].get_text())}
        lines.append(" ".join(["PSEL", one, *sorted(found)]))
    write(f"{name}.txt", f"{name.replace('nrf', 'nRF').upper().replace('NRF', 'nRF')}: its product specification or datasheet", lines)


def sam_cell(cell, head):
    """The functions in a cell of a SAM's multiplexing table: "X[6]/Y[12]" under PTC is PTCX6 and PTCY12."""
    c = re.sub(r"\((\d,?)+\)|[\[\]_]", "", cell).upper()
    if head in ("REF", "ANAREF"):  # several references in one cell, run together
        if c in ("VREFA", "VREFB"):  # the L10, L11, and L21
            return [f"ADC{c}"] + ["DACVREFA"] * (c == "VREFA")
        c = c.replace("ADC-DAC/VREFA", "ADC/VREFADAC/VREFA")
        return [a + b for a, b in re.findall(r"(SDADC|ADC|DAC|ANAREF)/?(VREF[ABC])", c)]
    c = re.sub(r"^(EIC(?=/(?:EXT|NMI))|PTC|PDEC(?=/PDEC)|CORTEX\w+)/", "", c).replace("GCRS/GRXDV", "GCRS/GMACGRXDV")
    c = re.sub(r"^PDEC(?=\d)", "PDECQDI", c)
    c = re.sub(r"^OA(\d)([A-Z]+)", r"OA\2\1", c).replace("AINP", "INP").replace("AINN", "INN")
    if re.match(r"(ADC\d?|SDADC|AC\d?|DAC|SLCD|CCL)$", head) and c.startswith(f"{head}/"):
        c = c[len(head) + 1 :]
    if head.startswith("PTC"):
        return [f"PTC{x}{n}" for xy, n in re.findall(r"([XY]+)(\d+)", c) for x in xy]
    if re.match(r"(ADC\d?|SDADC|AC\d?|OPAMP|DAC|SLCD)$", head):
        return [c.replace("/", "")] if re.match(r"AC\d/", c) else [head + x for x in c.split("/")]
    lut = re.fullmatch(r"CCL(\d)/?(IN(\d+)|OUT)\d?", c)  # the L21 counts inputs for each table, and the C21 writes CCL2/IN8
    if lut:
        return [f"CCLOUT{lut[1]}" if lut[2] == "OUT" else f"CCLIN{lut[3] if '/' in c else 3 * int(lut[1]) + int(lut[3])}"]
    if head == "CCL" or head.startswith("RTC") and re.match("IN|OUT", c):
        return [head[:3] + c]
    c = re.sub(r"^(TCC?)/(\d/)?WO", lambda m: f"{m[1]}{(m[2] or '0/')[0]}/WO", c)  # the L22: TC/0/WO[0], TCC/WO[0]
    return [re.sub(r"^CMP", "ACCMP", x.replace("/", "")) for x in re.split(r"/(?=EXTWAKE|SUPC|GMACGRXDV)", c)]


def sam(name, what, pages, columns):
    """
    SAM D, E, C, L: the multiplexing tables. `columns` is, for each table in the order they come, how many cells come
    before the pins, the parts that each column of pins is for, and what to call the table.
    """
    lines, table, width, units = [], None, 0, {}
    doc = pymupdf.open(src / f"{name}.pdf")
    todo = list(columns)
    for n in pages:
        for found in doc[n - 1].find_tables().tables:
            grid = [[squash(c) for c in row] for row in found.extract()]
            at = next((i for i, r in enumerate(grid[:3]) if "A" in r and any(re.match(r"B(\(|$)", c) for c in r)), None)
            if at is None:
                if not any(grid[0][1:]):  # the title of one that goes on
                    del grid[0]
                if grid and len(grid[0]) > 1 and re.fullmatch(r"IOSET\dPINs", grid[0][1]):
                    unit = re.sub("Signal$", "", grid[0][0]).replace("²", "2")
                    if grid[1][0] in ("PAD0", "WO0", "WO[0]"):  # the next of them
                        units[unit] = units.get(unit, -1) + 1
                    unit += str(units.get(unit, ""))
                    lines += [" ".join(["SET", unit, r[0].replace("PDEC", "QDI"), *(f"{i}={c}" for i, c in enumerate(r[1:], 1) if re.match(r'P[A-D]\d\d', c))]) for r in grid[1:] if r[0]]
                continue
            start = grid[at].index("A")
            if todo and len(grid[0]) != width:  # (the D5x's has two widths, but is one)
                table, width = todo.pop(0), len(grid[0])
            letters, last = [], ""
            for c in grid[at]:
                last = c[0] if re.match(r"[A-N](\(|$)", c) else "" if c else last
                letters.append(last)
            heads = [re.sub(r"\(.*", "", c) for c in grid[at + 1]]
            for r, raw in zip(grid[at + 2 :], found.extract()[at + 2 :]):
                # (Where a page's columns are drawn close, "72", "PA22" comes as "72PA", "22".)
                before = re.match(r"(.*?)\|?P\|?([A-D])\|?(\d\|?\d)", "|".join(r[:start]))
                if not before:
                    continue
                pad = f"P{before[2]}{before[3]}".replace("|", "")
                pins = before[1].split("|")[table[0] :]
                if len(pins) == len(table[1]) - 1:  # the D5x's first page: "48 64/", "C6 100" is 48, 64/C6, and 100
                    run = re.fullmatch(r"(?:(\d+) )?(?:0?(\d+/[A-H]\d) ?)?(\d+|-)?", "".join(c or "" for c in raw[:2]).replace("\n", ""))
                    pins[:2] = [x or "" for x in run.groups()]
                if len(pins) == len(table[1]):
                    for cell, parts in zip(pins, table[1]):
                        for pin, part in zip(cell.split("/"), parts.split("/")):
                            if pin not in ("", "-") and part:
                                lines.append(f"PIN {part} {pad} {pin}")
                functions = []
                for c, letter, head in zip(r[start:], letters[start:], heads[start:]):
                    if letter and c not in ("", "-", "]"):
                        functions += [f"{letter}={x}" for x in sam_cell(c, head)]
                lines.append(" ".join(["MUX", table[2], pad, *functions]))
    assert not todo, todo
    write(f"{name}.txt", what, lines)


AVR_SPECIAL = {"EXTCLK": "CLKCTRL_EXTCLK", "CLKI": "CLKCTRL_EXTCLK", "CLKOUT": "CLKCTRL_CLKOUT", "TOSC1": "CLKCTRL_XTAL32K1", "TOSC2": "CLKCTRL_XTAL32K2", "VREFA": "VREF_VREFA"}


def avr_cell(cell, head, alt):
    """The functions in a cell of an AVR's multiplexing table: "0, TxD(3)" under USARTn is USART0_TXD*, * for "alternate"."""
    if re.match("EXTINT|Scan", head):
        return
    c = re.sub(r"\s*([,(/])\s*", r"\1", cell).replace("W0", "WO").replace("LUT", "").replace("OP", "", 1 if head == "OPAMP" else 0)
    c = re.sub(r"(?:TCB|(?<!\w))(\d)[ -](?=WO|IN|OUT)", r"\1,", c)
    for word in re.split(r"[ ,/]+" if head in ("Special", "Other") else " +", c.strip()):
        if not word:
            continue
        marks = re.findall(r"\((\w+)\)", word)
        star = "*" if alt in marks else ""
        name = re.sub(r"\(\w+\)", "", word).upper().strip(",")
        unit, _, rest = name.rpartition(",")
        block = re.sub(r"[\dn]*(?:-LUTn|\+WEX0)?$", "", head)
        block += unit or "".join(re.findall(r"\d", head)[:1])
        if head in ("Special", "Other"):
            if name.startswith("EVOUT"):
                yield f"EVSYS_{name}{star}"
            elif re.match(r"XTAL", name):
                yield f"CLKCTRL_{name}"
            elif name in AVR_SPECIAL or name == "RESET":
                yield AVR_SPECIAL.get(name, name)
        elif head.startswith("PTC"):
            yield from (f"PTC_{x}{n}" for x, n in re.findall(r"([XY])(\d+)", name.replace("XO", "X0")))
        elif head == "USB":
            yield from (f"USB_{x}" for x in [name] if x != "VUSB")
        elif head == "OPAMP":
            yield f"OPAMP_OP{unit}{rest}"
        elif head.startswith("CCL"):
            yield f"CCL_LUT{unit}_{rest}{star}"
        elif head.startswith("AC"):
            yield from (re.sub(r"_([PN]\d)$", r"_AIN\1", f"{block}_{x}{star}") for x in rest.split("/"))
        elif head.startswith("TWI"):
            yield f"{block}_{rest}" + ("_DUAL" if {"S", "C"} & set(marks) else star)
        else:
            rest = re.sub("^(V|ZC)OUT$", "OUT", rest) if head[:3] != "TCB" else "WO"
            yield from (f"{block}_{x}{star}" for x in rest.split("/"))


def avr(name, what, alt="3"):
    """The AVRs with a PORTMUX: the multiplexing tables, each pin's functions, and the pins of each package."""
    lines, pins = [], {}
    doc = pymupdf.open(src / f"{name}.pdf")
    for n in range(10, 32):
        if not re.search(r"Pin\s*[Nn]ame", doc[n].get_text()):
            continue
        for found in doc[n].find_tables().tables:
            grid = [[re.sub(r"\s+", " ", c or "") for c in row] for row in found.extract()]
            at = next((i for i, r in enumerate(grid[:2]) if any("in name" in c.lower() for c in r)), None)
            if at is None or len(grid[at]) < 9:
                continue
            pin = next(i for i, c in enumerate(grid[at]) if "in name" in c.lower())
            heads = [re.sub(r"^Other/\s*|\(.*", "", c).strip() for c in grid[at]]
            packages = []
            for c in grid[at][:pin]:  # "VQFN/TQFP 48-pin", "VQFN32 TQFP32"
                count = re.search(r"\d+", c)[0]
                packages.append(" ".join(f"{k}{count}" for k in re.findall(r"[A-Z]{4,}", re.sub(r"\bQFN", "VQFN", c))))
            for r in grid[at + 1 :]:
                pad = re.sub(r"\(.*| ", "", r[pin])
                if not re.fullmatch(r"P[A-G]\d|DP|DM", pad):
                    continue
                for package, c in zip(packages, r):
                    if re.fullmatch(r"\d+", c):
                        pins.setdefault(package, []).append(f"{pad}:{c}")
                found_here = [f for c, h in zip(r[pin + 1 :], heads[pin + 1 :]) for f in avr_cell(c, h, alt)]
                lines.append(" ".join(["MUX", "/".join(packages).replace(" ", "/"), pad, *dict.fromkeys(found_here)]))
    lines += [f"PIN {one} {' '.join(at)}" for names, at in pins.items() for one in names.split()]
    write(f"{name}.txt", what, lines, "* where PORTMUX has to be set for it")


# What the datasheets of the classic AVRs call a function, and the module's name for it: the peripheral first.
CLASSIC = [
    (r"(MISO|MOSI|SCK|SS)(\d?)", r"SPI\2_\1"),
    (r"(TXD|RXD|XCK)(\d?)", r"USART\2_\1"),
    (r"(RTS|CTS)", r"USART1_\1"),
    (r"(SDA|SCL)(\d?)", r"TWI\2_\1"),
    (r"(DI|DO|USCK)", r"USI_\1"),
    (r"(OC|ICP|T)(\d)([A-D]?[UVWX]?)", r"TC\2_\1\2\3"),
    (r"(TOSC[12])", r"TC2_\1"),
    (r"(ADC\d+|AREF)", r"ADC_\1"),
    (r"(AIN\d+|ACO\d?|ACMPN?\d)", r"AC_\1"),
    (r"(AMP\d[+-])", r"AMP_\1"),
    (r"(D2A)", r"DAC_\1"),
    (r"(P?C?INT\d+)", r"\1"),
    (r"(CLKI|CLKO|XTAL[12])", r"CLOCK_\1"),
    (r"(TCK|TMS|TDO|TDI)", r"JTAG_\1"),
    (r"(TXCAN|RXCAN)", r"CAN_\1"),
    (r"(TXLIN|RXLIN)", r"LINUART_\1"),
    (r"(PSCIN\d|PSCOUT\d[AB])", r"PSC_\1"),
    (r"(SEG\d+|COM\d)", r"LCD_\1"),
    (r"(AD\d|A\d+|ALE|RD|WR)", r"XMEM_\1"),
    (r"(UID|UVCON)", r"USB_\1"),
    (r"(TOCC\d)", r"TOCC_\1"),
]
# Programming and debugging, and what is not for a design to choose.
# (what the next table, of a pin's signals inside the chip, has)
SIGNALS = "PUO|DDO|PVO|PTO|DIEO|DI$|AIO|Function|Signal"
CLASSIC_NOT = "–|RESET|DW|PDI|PDO|HWB|OCD|TPICLK|TPIDATA|SNS|ISRC|XREF|PCINTK|CLK"


def classic_names(cell):
    """The functions in "INT1/SDA (External Interrupt1 Input or …)", "OC0B: Timer/Counter0 …", and "TXD (USART Output Pin)"."""
    cell = re.sub(r"\s+", " ", cell)
    # Each name, with the text that says what it is: an inverted output's bar is lost, but its text says so.
    words = re.findall(r"(?:^|(?<=[\s.]))([A-Z][\w./#+-]*?)\s?:+ ?(.*?)(?=\s[A-Z][\w./#+-]*?\s?:|$)", cell)
    if not words:
        flat = re.sub(r"\(\d\)", "", cell)
        words = [(n, d) for n, d in re.findall(r"([^()]+)(\((?:[^()]|\([^()]*\))*\)?)?", flat)]
    for names, text in words:
        lcd = re.search(r"(Front|Back) Plane ?(?:\d+/)?(\d+)", text, re.I)  # (the second number is for 64 pins)
        if lcd:
            names = re.sub("(SEG|COM)", rf"\g<1>{lcd[2]}", names)
        for name in re.split(r"[/\s,]+", names.replace("SS A", "SSA").replace("SCK A", "SCKA").replace("MOSI A", "MOSIA").replace("MISO A", "MISOA")):
            n = name.replace(".", "").upper().strip("#_")
            n = {"ICPI": "ICP1", "CKOUT": "CLKO", "IC3": "ICP3", "CLK0": "CLKO", "SCLK": "SCK", "TO": "T0"}.get(n, n)
            other = re.fullmatch(r"(SS|SCK|MOSI|MISO)A", n)
            if other:
                yield f"SPI_{other[1]}*"
                continue
            for pattern, to in CLASSIC:
                if re.fullmatch(pattern, n):
                    bar = "_N" if n.startswith("OC") and re.search("omplement|nverted", text) and "/" not in names else ""
                    star = "*" if re.search("lternat(e|ive) (Clock|Data|location)", text) else ""
                    yield re.sub(pattern, to, n) + bar + star
                    break
            else:
                if n and not re.fullmatch(CLASSIC_NOT, n):
                    yield f"?{n}"


def classic(name, what, drop="", slave=False):
    """
    The AVRs before those, by their tables "Port B Pins Alternate Functions". `drop`: the SPI pins of a chip without an
    SPI, which are for programming it. `slave`: it has a two-wire slave besides the USI.
    """
    found = {}
    doc = pymupdf.open(src / f"{name}.pdf")
    texts = [p.get_text() for p in doc]
    caption = r"Port\s+[A-L]\s+[Pp]ins?\s+[Aa]lternate\s+[Ff]unctions?|[Aa]lternat(e|ive)\s+[Ff]unctions?\s+[Oo]f\s+[Pp]ort"
    starts = [n for n, t in enumerate(texts) if re.search(caption, t) and ". . ." not in t and "....." not in t]
    pages = sorted({m for s in starts for m in (s, s + 1)})
    for n in pages:
        for table in doc[n].find_tables().tables:
            for row in table.extract():
                cells = [re.sub(r"\s+", " ", c or "").strip() for c in row]
                at = re.fullmatch(r"(?:Port )?(P[A-L])\[?(\d)\]?\s*(?:\(\d\))?", cells[0])
                if at and len(cells) == 2 and cells[1] and not re.match("Not present", cells[1]):
                    found.setdefault(at[1] + at[2], list(classic_names(cells[1])))
    if not found:  # the ATtiny441 and 828: a line for a pin, one for a function, and one for what it is
        pad = None
        lines = [line.strip() for n in pages for line in texts[n].split("\n") + ["PUOE"]]
        for line, text in zip(lines, [*lines[1:], ""]):
            if re.fullmatch(r"P[A-D]\d", line):
                pad = line
            elif re.match("PUOE|Signal", line):
                pad = None
            elif pad and re.fullmatch(r"[A-Z]+\d*[A-Z]?", line):
                found.setdefault(pad, []).extend(classic_names(f"{line} ({text})"))
    every = [f for fns in found.values() for f in fns]
    usi, lin = "USI_DO" in every, "LINUART_TXLIN" in every
    lines = []
    for pad, fns in sorted(found.items()):
        for f in fns:
            if f.startswith("?"):
                print(name, pad, "unknown:", f[1:])
        if usi:
            fns = [g for f in fns for g in ([f.replace("TWI", "USI")] + ([f] if slave else []) if f.startswith("TWI") else [f])]
        fns = [f for f in fns if f[0] != "?" and not (drop and re.match(drop, f)) and not (lin and f.startswith("USART"))]
        lines.append(" ".join([pad, *dict.fromkeys(fns)]))
    write(f"{name}.txt", what, lines, "* in its second place")


def filled_rows(page, heads):
    """A page's tables where WCH draws the lines as thin filled shapes: (number of columns, rows), a cell a list of words.
    A headless table goes on from the one before it, whose column edges are in heads."""
    lines = []
    for shape in page.get_drawings():
        r = shape["rect"]
        if shape["type"] == "f" and r.height < 2 and r.width > 3:
            lines.append(((r.x0, r.y0), (r.x1, r.y0)))
        elif shape["type"] == "f" and r.width < 2 and r.height > 3:
            lines.append(((r.x0, r.y0), (r.x0, r.y1)))
    words = page.get_text("words")

    def text(x0, y0, x1, y1):
        inside = [w for w in words if x0 <= (w[0] + w[2]) / 2 < x1 and y0 <= (w[1] + w[3]) / 2 < y1]
        return [w[4] for w in sorted(inside, key=lambda w: w[5:8])]

    for table in page.find_tables(add_lines=lines, strategy="lines").tables:
        edges = [None] * table.col_count
        for row in table.rows:
            for i, c in enumerate(row.cells):
                if c and all(row.cells[i + 1 : i + 2]) and (not edges[i] or c[2] - c[0] < edges[i][1] - edges[i][0]):
                    edges[i] = (c[0], c[2])
        plain = [[text(e[0], row.bbox[1], e[1], row.bbox[3]) if e else [] for e in edges] for row in table.rows]
        is_head = [bool(re.search(r"Pin|Main|function|QF[NP]|SOP|^\(", " ".join(w for c in cells for w in c))) for cells in plain]
        if any(is_head):
            heads[:] = edges
        elif not heads:
            continue
        elif len(edges) != len(heads):
            # (Its outer lines are missing.)
            edges = heads
            plain = [[text(e[0], row.bbox[1], e[1], row.bbox[3]) for e in edges] for row in table.rows]
        out = []
        for row, cells, head in zip(table.rows, plain, is_head):
            if head:
                continue
            if len(row.cells) == len(edges):
                for i, c in enumerate(row.cells):
                    if c:
                        cells[i] = text(*c)
                    elif out:  # one cell for several rows
                        cells[i] = out[-1][i]
            out.append(cells)
        yield len(edges), out


# What the datasheets call a function, and what the modules do.
CH32_NAMES = [
    (re.compile(p + "$"), to)
    for p, to in [
        (r"ADC_(.*)", r"ADC1_\1"),
        (r"(SPI|I2C)_(.*)", r"\g<1>1_\2"),
        (r"CAN_(.*)", r"CAN1_\1"),
        (r"(I2C\d_SMBA)I", r"\1"),
        (r"USBHD([MP])", r"USBFS_D\1"),
        (r"(?:USB|U)D([MP])", r"USB_D\1"),
        (r"OTG_FS_(.*)", r"USBFS_\1"),
        (r"OSC8M_(.*)", r"OSC_\1"),
        (r"XI|OSCI", "OSC_IN"),
        (r"X[O0]|OSCO", "OSC_OUT"),
        (r"N?RST", "SYS_NRST"),
        (r"MCO", "RCC_MCO"),
        (r"WKUP", "PWR_WKUP"),
        (r"SWDIO|SWIO|DIO", "SDI_SWDIO"),
        (r"SWCLK|DCK", "SDI_SWCLK"),
        (r"CC(\d)", r"USBPD_CC\1"),
        (r"LPT_OUT", "LPTIM_OUT"),
        (r"LED(\d)", r"ETH_LED\1"),
        (r"(MDI[TR][PN])", r"ETH_\1"),
        # The CH32V003's and the CH32X035's are short.
        (r"T(\d)CH1ETR", r"TIM\1_CH1_ETR"),
        (r"T(\d)CH?(\d)(N?)", r"TIM\1_CH\2\3"),
        (r"T(\d)ETR?", r"TIM\1_ETR"),
        (r"TIETR", "TIM1_ETR"),  # (a 1 that became an I)
        (r"T(\d)BK(?:IN)?", r"TIM\1_BKIN"),
        (r"U([TR]X|CK|CTS|RTS)", r"USART1_\1"),
        (r"([TR]X|CK|CTS|RTS)(\d)", r"USART\2_\1"),
        (r"A(\d+)", r"ADC1_IN\1"),
        (r"AETR2", "ADC1_IETR"),
        (r"AETR", "ADC1_RETR"),
        (r"(SDA|SCL)", r"I2C1_\1"),
        (r"(SCK|MISO|MOSI|NSS)", r"SPI1_\1"),
        (r"CS", "SPI1_NSS"),
        (r"OP([PN]\d)", r"OPA1_\1"),
        (r"OPO", "OPA1_OUT"),
        (r"O(\d)([PN]\d)", r"OPA\1_\2"),
        (r"O(\d)O(\d)", r"OPA\1_OUT\2"),
        (r"C(\d)([PN]\d)", r"CMP\1_\2"),
        (r"C(\d)O", r"CMP\1_OUT"),
    ]
]
# The start of a name. Anything else after a space is the rest of the one before: "USART6_T X".
CH32_START = re.compile(
    r"(LP)?TIM\d*_|LPT_|US?ART\d+_|(SPI|I2S|I[23]C|CAN|H?S?ADC|DAC|OPA|CMP)\d?_|USB|OTG_|ETH_|FSMC_|LTDC_|DVP_|SDIO_|QSPI_|PIOC_|ARGB_|OSC"
    r"|T[\dI][CEB]|U([TR]X|CK|CTS|RTS)|([TR]X|CK|CTS|RTS)\d|A\d|AETR|(SDA|SCL|SCK|MISO|MOSI|NSS|CS)(_|$)|OP[PNO]|O\d[PNO]|C\d[PNO]"
    r"|X[IO0]$|N?RST|MC|WKUP|TAMPER|RTC|SW|DIO|DCK|UD[MP]|CC\d|LED\d|MDI[TR]|BOOT|P[A-F]\d|Unused|ANT"
)


def no_notes(words):
    return re.sub(r"[（(]\s*\d+\s*[)）]", "", " ".join(words))


def ch32_names(words):
    """The functions in a cell: TIM1_CH1_2 in its position 2, USART2_TX:AF2 by alternate function."""
    tokens = []
    for token in re.split(r"[\s/]+", no_notes(words)):
        if CH32_START.match(token) or (token and not tokens):
            tokens.append(token)
        elif token != "-" and tokens:
            tokens[-1] += token
    # (Some have nothing between two: "SDIO_D1LTDC_B1".)
    for token in re.split(r" |(?<=\d)(?=USART|LTDC|LED|RTS\d|A\d)", " ".join(tokens)):
        if not token:
            continue
        name, position, af = re.fullmatch(r"(.*?)(_\d)?(?:\((AF\d+)\))?", token).groups()
        if re.match(r"(P[A-F]\d+|BOOT\d|Unused|TAMPER.*|RTC|-)$", name):
            continue
        for pattern, to in CH32_NAMES:
            if pattern.match(name):
                name = pattern.sub(to, name)
                break
        yield name + (position or "") + (f":{af}" if af else "")


def ch32(name, what, *groups):
    """Groups: the first and last page, the number of columns after the packages', and the parts those are for. The others
    are the pin's name, its type, its level perhaps, what it is after reset, the default functions, and the others."""
    doc = pymupdf.open(src / f"{name}.pdf")
    lines = []
    for first, last, rest, *parts in groups:
        heads, found = [], []
        for n in range(first, last + 1):
            for count, body in filled_rows(doc[n - 1], heads):
                if count != len(parts) + rest:
                    continue
                for cells in body:
                    pins, others = cells[: len(parts)], cells[len(parts) :]
                    if any(pins) or not found:
                        # (An empty one is the pin above it too, and "-" is none.)
                        found.append(([pin or found[-1][0][i] for i, pin in enumerate(pins)], others))
                    else:  # the end of a row of the page before
                        found[-1] = (found[-1][0], [have + more for have, more in zip(found[-1][1], others)])
        pads = {}
        for pins, (pad, _, *_, main, default, remap) in found:
            for pad in re.findall(r"P[A-F]\d+|OSC_IN|OSC_OUT|BOOT0|MDI[TR][PN]|LED\d", "".join(pad).replace("OSC8M", "OSC")):
                at, functions = pads.setdefault(pad, ([[] for _ in parts], []))
                for have, pin in zip(at, pins):
                    have += [p for p in re.findall(r"\d+", no_notes(pin)) if p not in have]
                for cell in (main, default, remap) if pad != "BOOT0" else ():
                    functions += [f for f in ch32_names(cell) if f not in functions]
        for i, part in enumerate(parts):
            for p in part.split():
                lines.append(" ".join(["PIN", p, *(f"{pad}:{n}" for pad, (at, _) in pads.items() for n in at[i])]))
        every = ",".join(p for part in parts for p in part.split())
        lines += [" ".join(["MUX", every, pad, *functions]) for pad, (_, functions) in pads.items() if functions]
    write(f"{name}.txt", what, lines, "names as in the modules, TIM1_CH1_2 for position 2")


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
    "nrf52840": lambda: nordic(
        "nrf52840",
        [("aQFN73", 577, 580), ("QFN48", 580, 582), ("WLCSP", 582, 586)],
        (23, 25),
        {"SPIM": (410, 424), "SPIS": (425, 441), "TWIM": (468, 484), "UARTE": (514, 531), "PWM": (254, 273), "PDM": (236, 246), "I2S": (166, 184), "QDEC": (274, 288), "QSPI": (289, 309)},
    ),
    "nrf52832": lambda: nordic(
        "nrf52832",
        [("QFN48", 13, 15)],
        (21, 23),
        {"SPIM": (277, 287), "SPIS": (288, 300), "TWIM": (301, 314), "UARTE": (329, 341), "PWM": (491, 508), "PDM": (432, 440), "I2S": (441, 456), "QDEC": (342, 351)},
        near_radio=(109, 110),
    ),
    "nrf52810": lambda: nordic(
        "nrf52810",
        [("QFN48", 387, 389), ("QFN32", 389, 391), ("WLCSP", 391, 393)],
        (19, 21),
        {"SPIM": (261, 273), "SPIS": (274, 290), "TWIM": (317, 333), "UARTE": (363, 380), "PWM": (146, 165), "PDM": (130, 139), "QDEC": (166, 180)},
        near_radio=(394,),
    ),
    "nrf54l15": lambda: nordic(
        "nrf54l15",
        [("QFN40", 861, 867), ("QFN48", 867, 873), ("QFN52", 874, 880), ("CSP47", 880, 885)],
        (14, 19),
        {"SPIM": (582, 609), "SPIS": (610, 633), "TWIM": (652, 682), "UARTE": (713, 748), "PWM": (414, 446), "PDM": (398, 413), "I2S": (322, 347), "QDEC": (447, 464)},
    ),
    "samd09": lambda: sam("samd09", "SAM D09: Atmel-42414G, table 6-1", (10,), [(0, ["ATSAMD09C13A-SS", "ATSAMD09D14A-M"], "SAMD09")]),
    "samd10": lambda: sam("samd10", "SAM D10: Atmel-42242H, table 6-1", (13, 14), [(0, ["ATSAMD10C14A-SS", "ATSAMD10D14A-SS/ATSAMD10D14A-UU", "ATSAMD10D14A-M"], "SAMD10")]),
    "samd11": lambda: sam("samd11", "SAM D11: Atmel-42363H, table 6-1", (13, 14), [(0, ["ATSAMD11C14A-SS", "ATSAMD11D14A-SS/ATSAMD11D14A-UU", "ATSAMD11D14A-M"], "SAMD11")]),
    "samd20": lambda: sam("samd20", "SAM D20: DS60001504K, table 6-1", (21, 22), [(0, ["ATSAMD20E16A-A/ATSAMD20E16B-U", "ATSAMD20G18A-A/ATSAMD20G18A-U", "ATSAMD20J18A-A/ATSAMD20J18A-C"], "SAMD20")]),
    "samd21": lambda: sam(
        "samd21",
        "SAM D21 and DA1: DS40001882L, tables 7-1 and 7-2",
        range(28, 32),
        [(0, ["ATSAMD21E18A-A", "ATSAMD21G18A-A", "ATSAMD21J18A-A"], "SAMD21"), (0, ["ATSAMD21E17L-A", "ATSAMD21G17L-M"], "SAMD21L")],
    ),
    "samd51": lambda: sam(
        "samd51",
        "SAM D5x and E5x: DS60001507N, tables 6-1 and 6-10 to 6-33",
        range(30, 43),
        [(0, ["ATSAMD51G19A-M", "ATSAMD51J19A-A/ATSAMD51J19A-U", "ATSAMD51N19A-A", "ATSAMD51P19A-C", "ATSAMD51P19A-A"], "SAMD51")],
    ),
    "samc21": lambda: sam(
        "samc21",
        "SAM C20 and C21: DS60001479N, tables 6-1 to 6-4",
        range(28, 34),
        [
            (0, ["ATSAMC21N18A-A"], "SAMC21N"),
            (0, ["ATSAMC21E18A-A", "ATSAMC21G18A-A", "ATSAMC21J18A-A"], "SAMC21"),
            (0, ["ATSAMC20N18A-A"], "SAMC20N"),
            (0, ["ATSAMC20E18A-A", "ATSAMC20G18A-A", "ATSAMC20J18A-A"], "SAMC20"),
        ],
    ),
    "saml11": lambda: sam(
        "saml11",
        "SAM L10 and L11: DS60001513J, table 4-1",
        (19, 20),
        [(0, ["ATSAML11D16A-Y", "ATSAML11D16A-M", "ATSAML11E16A-U", "ATSAML11E16A-A"], "SAML11")],
    ),
    "saml21": lambda: sam("saml21", "SAM L21: DS60001477E, table 7-1", range(28, 31), [(0, ["ATSAML21E18B-A", "ATSAML21G18B-A", "ATSAML21J18B-A"], "SAML21")]),
    "saml22": lambda: sam("saml22", "SAM L22: DS60001465D, table 6-1", range(27, 30), [(1, ["ATSAML22G18A-A", "ATSAML22J18A-A", "ATSAML22N18A-A"], "SAML22")]),
    "atmega4809": lambda: avr("atmega4809", "ATmega4808 and 4809: DS40002173C, PORT function multiplexing"),
    "attiny406": lambda: avr("attiny406", "ATtiny202 to 406: DS40002318A, PORT function multiplexing"),
    "attiny1604": lambda: avr("attiny1604", "ATtiny804 and 1604: DS40002028A, PORT function multiplexing"),
    "attiny1606": lambda: avr("attiny1606", "ATtiny806 and 1606: DS40002029A, PORT function multiplexing"),
    "attiny1607": lambda: avr("attiny1607", "ATtiny807 and 1607: DS40002030A, PORT function multiplexing"),
    "attiny416": lambda: avr("attiny416", "ATtiny212 to 416: DS40002287A, PORT function multiplexing"),
    "attiny817": lambda: avr("attiny817", "ATtiny417, 814, 816, and 817: DS40002288A, PORT function multiplexing"),
    "attiny1617": lambda: avr("attiny1617", "ATtiny1614, 1616, and 1617: DS40002204A, PORT function multiplexing"),
    "attiny3217": lambda: avr("attiny3217", "ATtiny3216 and 3217: DS40002205A, PORT function multiplexing"),
    "attiny827": lambda: avr("attiny827", "ATtiny424 to 827: DS40002311A, PORT function multiplexing", "4"),
    "attiny1627": lambda: avr("attiny1627", "ATtiny1624 to 1627: DS40002234A, PORT function multiplexing", "4"),
    "attiny3227": lambda: avr("attiny3227", "ATtiny3224 to 3227: DS40002345A, PORT function multiplexing", "4"),
    "avr128da": lambda: avr("avr128da", "AVR128DA: DS40002183B, PORT function multiplexing"),
    "avr64da": lambda: avr("avr64da", "AVR64DA: DS40002233B, PORT function multiplexing"),
    "avr32da": lambda: avr("avr32da", "AVR32DA: DS40002228B, PORT function multiplexing"),
    "avr128db": lambda: avr("avr128db", "AVR128DB: DS40002247A, PORT function multiplexing"),
    "avr64db": lambda: avr("avr64db", "AVR64DB: DS40002300A, PORT function multiplexing"),
    "avr32db": lambda: avr("avr32db", "AVR32DB: DS40002301A, PORT function multiplexing"),
    "avr32dd20": lambda: avr("avr32dd20", "AVR DD with 14 and 20 pins: DS40002413B, PORT function multiplexing"),
    "avr64dd32": lambda: avr("avr64dd32", "AVR DD with 28 and 32 pins: DS40002315C, PORT function multiplexing"),
    "avr64du": lambda: avr("avr64du", "AVR DU: DS40002576B, PORT function multiplexing"),
    "avr64ea": lambda: avr("avr64ea", "AVR64EA: DS40002443A, PORT function multiplexing", "2"),
    "avr32ea": lambda: avr("avr32ea", "AVR16EA and AVR32EA: DS40002497A, PORT function multiplexing", "2"),
    "avr32eb": lambda: avr("avr32eb", "AVR EB: DS40002522A, PORT function multiplexing"),
    "atmega328p": lambda: classic("atmega328p", "ATmega48A to 328P: DS40002061B, alternate functions of the ports"),
    "atmega328pb": lambda: classic("atmega328pb", "ATmega328PB: DS40001906C, alternate functions of the ports"),
    "atmega168pb": lambda: classic("atmega168pb", "ATmega48PB to 168PB: DS40001909A, alternate functions of the ports"),
    "atmega8": lambda: classic("atmega8", "ATmega8: Atmel-2486, alternate functions of the ports"),
    "atmega32": lambda: classic("atmega32", "ATmega32: Atmel-2503, alternate functions of the ports"),
    "atmega1284": lambda: classic("atmega1284", "ATmega164A to 1284P: Atmel-8272, alternate functions of the ports"),
    "atmega128": lambda: classic("atmega128", "ATmega128: Atmel-2467, alternate functions of the ports"),
    "atmega2560": lambda: classic("atmega2560", "ATmega640 to 2561: Atmel-2549, alternate functions of the ports"),
    "atmega16u4": lambda: classic("atmega16u4", "ATmega16U4 and 32U4: Atmel-7766, alternate functions of the ports"),
    "atmega16u2": lambda: classic("atmega16u2", "ATmega8U2 to 32U2: Atmel-7799, alternate functions of the ports"),
    "at90usb1286": lambda: classic("at90usb1286", "AT90USB64x and 128x: Atmel-7593, alternate functions of the ports"),
    "atmega169a": lambda: classic("atmega169a", "ATmega169A to 6490P: Atmel-8284, alternate functions of the ports"),
    "atmega16m1": lambda: classic("atmega16m1", "ATmega16M1 to 64M1: Atmel-8209, alternate functions of the ports"),
    "at90can128": lambda: classic("at90can128", "AT90CAN32 to 128: Atmel-7679, alternate functions of the ports"),
    "attiny10": lambda: classic("attiny10", "ATtiny4 to 10: Atmel-8127, alternate functions of the ports"),
    "attiny102": lambda: classic("attiny102", "ATtiny102 and 104: Atmel-42505, alternate functions of the ports"),
    "attiny13a": lambda: classic("attiny13a", "ATtiny13A: Atmel-8126, alternate functions of the ports", "SPI"),
    "attiny20": lambda: classic("attiny20", "ATtiny20: Atmel-8235, alternate functions of the ports"),
    "attiny24a": lambda: classic("attiny24a", "ATtiny24A to 84A: Atmel-8183, alternate functions of the ports", "SPI"),
    "attiny2313a": lambda: classic("attiny2313a", "ATtiny2313A and 4313: Atmel-8246, alternate functions of the ports", "SPI"),
    "attiny25": lambda: classic("attiny25", "ATtiny25 to 85: Atmel-2586, alternate functions of the ports", "SPI"),
    "attiny261a": lambda: classic("attiny261a", "ATtiny261A to 861A: Atmel-8197, alternate functions of the ports"),
    "attiny40": lambda: classic("attiny40", "ATtiny40: Atmel-8263, alternate functions of the ports"),
    "attiny441": lambda: classic("attiny441", "ATtiny441 and 841: Atmel-8495, alternate functions of the ports"),
    "attiny48": lambda: classic("attiny48", "ATtiny48 and 88: Atmel-8008, alternate functions of the ports"),
    "attiny167": lambda: classic("attiny167", "ATtiny87 and 167: Atmel-8265, alternate functions of the ports"),
    "attiny828": lambda: classic("attiny828", "ATtiny828: Atmel-8371, alternate functions of the ports"),
    "attiny1634": lambda: classic("attiny1634", "ATtiny1634: Atmel-8303, alternate functions of the ports", slave=True),
    "ch32v003": lambda: ch32("ch32v003", "CH32V003: CH32V003DS0 V1.8, table 2-1", (13, 14, 5, "CH32V003A4M6", "CH32V003F4P6", "CH32V003F4U6", "CH32V003J4M6")),
    "ch32v002": lambda: ch32("ch32v002", "CH32V002: CH32V002DS0 V1.7, table 2-1", (16, 19, 5, "CH32V002J4M6", "CH32V002D4U6", "CH32V002A4M6", "CH32V002F4U6", "CH32V002F4P6")),
    "ch32v004": lambda: ch32("ch32v004", "CH32V004: CH32V004DS0 V1.9, table 2-1", (15, 16, 5, "CH32V004F6U1", "CH32V004F6P1")),
    "ch32v006": lambda: ch32(
        "ch32v006",
        "CH32V005 and V006: CH32V006DS0 V2.0, pin definitions",
        (19, 24, 5, "CH32V006D8U7", "CH32V006F8P7", "CH32V006F8U7", "CH32V006E8R7", "CH32V006K8U7"),
        (24, 27, 5, "CH32V006F4U6"),
        (27, 31, 5, "CH32V005D6U6", "CH32V005F6P6", "CH32V005F6U6", "CH32V005E6R6"),
    ),
    "ch32v007": lambda: ch32("ch32v007", "CH32V007: CH32V007DS0 V1.8, pin definitions", (22, 27, 5, "CH32V007E8R6", "CH32V007K8U6")),
    "ch32v103": lambda: ch32(
        "ch32v103",
        "CH32V103: CH32V103DS0 V1.2, tables 2-1 and 2-2",
        (14, 16, 5, "CH32V103C8T6", "CH32V103C8U6", "CH32V103R8T6"),
        (16, 18, 5, "CH32V103C6T6", ""),
    ),
    "ch32v203": lambda: ch32(
        "ch32v203",
        "CH32V203: CH32V203DS0 V3.0, tables 3-1-1 to 3-1-4",
        (23, 26, 6, "CH32V203F8U6", "CH32V203K8T6", "CH32V203K8U7", "CH32V203C6T6 CH32V203C6U6 CH32V203C8T6 CH32V203C8U6"),
        (26, 28, 6, "CH32V203F8P6", "CH32V203G8R6"),
        (29, 31, 6, "CH32V203F6P6", "CH32V203G6U6"),
        (31, 34, 6, "CH32V203RBT6"),
    ),
    "ch32v205": lambda: ch32(
        "ch32v205",
        "CH32V205 and V203CC: CH32V205DS0 V1.3, pin definitions",
        (21, 29, 6, "CH32V205CCT6", "CH32V205RCT6", "CH32V205VCT6"),
        (30, 35, 6, "CH32V203CCT6"),
    ),
    "ch32v208": lambda: ch32("ch32v208", "CH32V208: CH32V208DS0 V2.7, table 3-1", (19, 22, 6, "CH32V208GBU6", "CH32V208CBU6", "CH32V208RBT6", "CH32V208WBU6")),
    "ch32v307": lambda: ch32(
        "ch32v307",
        "CH32V303 to V317: CH32V20x_30xDS0 V3.9, pin definitions",
        (
            *(29, 40, 6, "CH32V305FBP6", "CH32V305GBU6", "CH32V305CCT6", "CH32V303CBT6"),
            *("CH32V303RBT6 CH32V303RCT6 CH32V305RBT6 CH32V307RCT6", "CH32V307WCU6", "CH32V303VCT6 CH32V307VCT6"),
        ),
        (42, 49, 6, "CH32V317WCU6", "CH32V317VCT6"),
    ),
    "ch32v407": lambda: ch32(
        "ch32v407",
        "CH32V407 and V467: CH32V407DS0 V1.4, pin definitions",
        (25, 34, 6, "CH32V407KEU6", "CH32V407RET6", "CH32V407WEU6", "CH32V407VET6"),
        (36, 45, 6, "CH32V467RET6", "CH32V467WEU6", "CH32V467VET6"),
    ),
    "ch32l103": lambda: ch32("ch32l103", "CH32L103: CH32L103DS0 V2.1, pin definitions", (21, 26, 6, "CH32L103F8P6", "CH32L103F8U6", "CH32L103G8R6", "CH32L103K8U6", "CH32L103C8T6")),
    "ch32x035": lambda: ch32(
        "ch32x035",
        "CH32X033 and X035: CH32X035DS0 V2.3, tables 2-1 and 2-2",
        (17, 19, 5, "CH32X035R8T6", "CH32X035C8T6", "CH32X035G8U6", "CH32X035G8R6", "CH32X035F8U6", "CH32X035F7P6", "CH32X035D8U6"),
        (19, 20, 5, "", "CH32X033F8P6"),
    ),
}
for name in only or chips:
    chips[name]()
