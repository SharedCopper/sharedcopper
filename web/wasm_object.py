#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Relocatable WebAssembly objects (the tool-conventions linking format) and ar archives: reading,
and replacing function bodies. Used by wx-headless/gut.py and scripts/wasm/why_live.py."""
import bisect
import os

CUSTOM, IMPORT, CODE, DATA = 0, 2, 10, 11
UNDEFINED, EXPORTED, EXPLICIT_NAME, NO_STRIP, LOCAL, WEAK = 0x10, 0x20, 0x40, 0x80, 2, 1
R_FUNCTION_INDEX_LEB = 0
_ADDEND = {3, 4, 5, 8, 9, 11, 14, 15, 16, 17, 21, 22, 23, 25}
R_TYPE_INDEX = 6


def leb(data, pos):
    result = shift = 0
    while True:
        b = data[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        shift += 7
        if not b & 0x80:
            return result, pos


def uleb(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        out.append(b | (0x80 if n else 0))
        if not n:
            return bytes(out)


def name_at(data, pos):
    n, pos = leb(data, pos)
    return data[pos:pos + n].decode("utf-8", "replace"), pos + n


def limits(data, pos):
    flags, pos = leb(data, pos)
    _, pos = leb(data, pos)
    if flags & 1:
        _, pos = leb(data, pos)
    return pos


def sections(data):
    """(id, payload start, payload end, section start) of each section of a module."""
    pos = 8
    while pos < len(data):
        start = pos
        sid = data[pos]
        size, pos = leb(data, pos + 1)
        yield sid, pos, pos + size, start
        pos += size


class Obj:
    """One relocatable object: functions, data segments, symbols and relocations."""

    def __init__(self, label, data):
        self.label = label
        self.funcs = []      # (start, end) of each body (with its size field) in the code payload
        self.segs = []       # (start, end) of each segment's bytes in the data payload
        self.imports = 0     # imported functions
        self.symbols = []    # (kind, flags, name, index or segment)
        self.inits = []      # symbol indices of static initialisers
        self.comdat_functions = set()  # function indices in a COMDAT group
        self.relocs = {}     # target section index -> [(offset, type, symbol or type index, addend)]
        self.code_sec = self.data_sec = None
        import_names = []
        pending_custom = []
        for sec, (sid, pos, end, _) in enumerate(sections(data)):
            payload = data[pos:end]
            if sid == IMPORT:
                count, p = leb(payload, 0)
                for _ in range(count):
                    _, p = name_at(payload, p)
                    field, p = name_at(payload, p)
                    kind = payload[p]
                    p += 1
                    if kind == 0:
                        self.imports += 1
                        import_names.append(field)
                        _, p = leb(payload, p)
                    elif kind == 1:
                        p = limits(payload, p + 1)
                    elif kind == 2:
                        p = limits(payload, p)
                    elif kind == 3:
                        p += 2
                    elif kind == 4:
                        _, p = leb(payload, p + 1)
            elif sid == CODE:
                self.code_sec = sec
                count, p = leb(payload, 0)
                for _ in range(count):
                    n, q = leb(payload, p)
                    self.funcs.append((p, q + n))
                    p = q + n
            elif sid == DATA:
                self.data_sec = sec
                count, p = leb(payload, 0)
                for _ in range(count):
                    flags, p = leb(payload, p)
                    if flags == 2:
                        _, p = leb(payload, p)
                    if not flags & 1:
                        while payload[p] != 0x0B:  # the offset expression
                            _, p = leb(payload, p + 1)
                        p += 1
                    n, p = leb(payload, p)
                    self.segs.append((p, p + n))
                    p += n
            elif sid == CUSTOM:
                nm, p = name_at(payload, 0)
                pending_custom.append((nm, payload[p:]))
        for nm, body in pending_custom:
            if nm == "linking":
                self._linking(body, import_names)
            elif nm.startswith("reloc."):
                target, p = leb(body, 0)
                count, p = leb(body, p)
                out = []
                for _ in range(count):
                    typ = body[p]
                    offset, p = leb(body, p + 1)
                    index, p = leb(body, p)
                    addend = None
                    if typ in _ADDEND:
                        start = p
                        _, p = leb(body, p)
                        addend = body[start:p]
                    out.append((offset, typ, index, addend))
                out.sort(key=lambda r: r[0])
                self.relocs[target] = out

    def _linking(self, body, import_names):
        _, p = leb(body, 0)  # version
        while p < len(body):
            sub = body[p]
            n, p = leb(body, p + 1)
            s = body[p:p + n]
            p += n
            if sub == 6:  # init funcs
                count, q = leb(s, 0)
                for _ in range(count):
                    _, q = leb(s, q)
                    i, q = leb(s, q)
                    self.inits.append(i)
            elif sub == 7:  # COMDAT
                count, q = leb(s, 0)
                for _ in range(count):
                    _, q = name_at(s, q)
                    _, q = leb(s, q)
                    entries, q = leb(s, q)
                    for _ in range(entries):
                        kind, q = leb(s, q)
                        index, q = leb(s, q)
                        if kind == 1:
                            self.comdat_functions.add(index)
            elif sub == 8:  # symbol table
                count, q = leb(s, 0)
                for _ in range(count):
                    kind = s[q]
                    flags, q = leb(s, q + 1)
                    name, index = "", None
                    if kind in (0, 2, 4, 5):
                        index, q = leb(s, q)
                        if not flags & UNDEFINED or flags & EXPLICIT_NAME:
                            name, q = name_at(s, q)
                        elif kind == 0:
                            name = import_names[index]
                    elif kind == 1:
                        name, q = name_at(s, q)
                        if not flags & UNDEFINED:
                            index, q = leb(s, q)
                            _, q = leb(s, q)
                            _, q = leb(s, q)
                    elif kind == 3:
                        _, q = leb(s, q)
                    self.symbols.append((kind, flags, name, index))

    def code_relocs(self, function_index):
        """Relocations inside the body of the function with this index (imports first)."""
        relocs = self.relocs.get(self.code_sec, [])
        start, end = self.funcs[function_index - self.imports]
        i = bisect.bisect_left(relocs, (start,))
        while i < len(relocs) and relocs[i][0] < end:
            yield relocs[i]
            i += 1

    def replace_bodies(self, data, bodies, replacement):
        """The object's bytes with the bodies (defined function numbers) replaced by
        replacement(number), their relocations dropped and the others moved."""
        payload_range = [(pos, end) for sid, pos, end, _ in sections(data) if sid == CODE][0]
        code = data[payload_range[0]:payload_range[1]]
        count, first = leb(code, 0)
        new = bytearray(code[:first])
        moves = []  # (old start, old end, new start or None)
        for i, (start, end) in enumerate(self.funcs):
            if i in bodies:
                moves.append((start, end, None))
                body = replacement(i)
                new += uleb(len(body)) + body
            else:
                moves.append((start, end, len(new)))
                new += code[start:end]
        starts = [m[0] for m in moves]

        out = bytearray(data[:8])
        for sec, (sid, pos, end, section_start) in enumerate(sections(data)):
            if sid == CODE:
                out += bytes([CODE]) + uleb(len(new)) + new
                continue
            if sid == CUSTOM:
                name, p = name_at(data, pos)
                if name.startswith("reloc."):
                    target, _ = leb(data, p)
                    if target == self.code_sec:
                        entries = []
                        for offset, typ, index, addend in self.relocs[target]:
                            start, stop, moved = moves[bisect.bisect_right(starts, offset) - 1]
                            if moved is None:
                                continue
                            entry = bytes([typ]) + uleb(offset - start + moved) + uleb(index)
                            entries.append(entry + (addend or b""))
                        body = uleb(len(name)) + name.encode() + uleb(target) + uleb(len(entries)) + b"".join(entries)
                        out += bytes([CUSTOM]) + uleb(len(body)) + body
                        continue
                    if name.startswith("reloc..debug"):
                        raise ValueError(f"{self.label}: has debug info, which points into the code")
            out += data[section_start:end]
        return bytes(out)


def archive_members(path, all_members=False):
    """(member name, bytes) of an ar archive (thin ones too), or of a single object. Only wasm
    objects unless all_members."""
    data = open(path, "rb").read()
    if data[:4] == b"\0asm":
        yield os.path.basename(path), data
        return
    thin = data[:8] == b"!<thin>\n"
    if not thin and data[:8] != b"!<arch>\n":
        return
    pos, longnames = 8, b""
    while pos + 60 <= len(data):
        header = data[pos:pos + 60]
        name = header[:16].decode().rstrip()
        size = int(header[48:58].decode().strip())
        pos += 60
        inline = name in ("/", "//", "/SYM64/") or not thin
        body = data[pos:pos + size] if inline else b""
        if inline:
            pos += size + (size & 1)
        if name == "//":
            longnames = body
            continue
        if name in ("/", "/SYM64/"):
            continue
        if name.startswith("/"):
            start = int(name[1:])
            name = longnames[start:longnames.index(b"\n", start)].decode().rstrip("/")
        else:
            name = name.rstrip("/")
        if thin:
            body = open(os.path.join(os.path.dirname(path), name), "rb").read()
        if all_members or body[:4] == b"\0asm":
            yield os.path.basename(name), body
