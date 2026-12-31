# SPDX-License-Identifier: AGPL-3.0-or-later
#
# A window as the app shows it (plugins/api/src/views.ts). wxPython places a text beside a field and leaves it to the eye
# that one names the other; the app's fields have their name, their unit, and their explanation. So what is beside or
# under what in the sizers is read here as a person would read it.

import re

from . import _values as v
from ._controls import CollapsiblePane, InfoBar, Notebook, RadioButton, SplitterWindow, StaticText, ToolBar, cut, view
from ._paint import painted
from ._windows import BoxSizer, GridBagSizer, GridSizer, StaticBoxSizer, TopLevelWindow, clean

# (The app takes panels up to eight deep)
DEEP = 6


class Row(list):
    pass


class Col(list):
    pass


class Grid:
    """Cells in rows: of a sizer with columns."""

    def __init__(self, rows):
        self.rows = rows


class Box:
    """Something with a title."""

    def __init__(self, title, what):
        self.title, self.what = title, what


def tree(sizer):
    """What is in a sizer, without what is hidden and what is empty."""
    if isinstance(sizer, GridSizer):
        return grid(sizer)
    out = Row() if isinstance(sizer, BoxSizer) and sizer.orient == v.HORIZONTAL else Col()
    for item in sizer.items:
        if item.IsShown() and (part := of(item)) is not None:
            # (A row in a row, or a column in a column, is the same one)
            if type(part) is type(out):
                out.extend(part)
            else:
                out.append(part)
    if isinstance(sizer, StaticBoxSizer):
        return Box(clean(sizer.box._label).strip(), out)
    return out[0] if len(out) == 1 else out if out else None


def of(item):
    if item.window is not None:
        return window(item.window)
    return tree(item.sizer) if item.sizer is not None else None


def grid(sizer):
    if isinstance(sizer, GridBagSizer):
        at = {}
        for i in sizer.items:
            if i.IsShown():
                at.setdefault(i.pos[0], {})[i.pos[1]] = i
        rows = [[of(r[c]) if c in r else None for c in range(max(r) + 1)] for _, r in sorted(at.items())]
    else:
        n = max(1, sizer.GetEffectiveColsCount())
        cells = [of(i) if i.IsShown() else None for i in sizer.items]
        rows = [cells[i : i + n] for i in range(0, len(cells), n)]
    rows = [r for r in rows if any(c is not None for c in r)]
    return Grid(rows) if rows else None


def window(w):
    """A window as a part of its sizer: itself, or what is in it."""
    if not w._shown or w._gone or w._top:
        return None
    if w._kind is None:
        return w if painted(w) else None
    if w._kind != "box" or isinstance(w, (Notebook, SplitterWindow, CollapsiblePane, InfoBar)) or hasattr(w, "_views"):
        return w
    return inside(w)


def inside(w):
    if w._sizer is not None:
        return tree(w._sizer)
    if painted(w):
        return w
    # Without a sizer everything has a place: what is at about the same height is a row
    there = [(c, part) for c in w._children if (part := window(c)) is not None]
    if not there:
        return None
    if not any(c._pos.y > 0 or c._pos.x > 0 for c, _ in there):
        return Row(p for _, p in there) if isinstance(w, ToolBar) else Col(p for _, p in there) if len(there) != 1 else there[0][1]
    there.sort(key=lambda t: (t[0]._pos.y, t[0]._pos.x))
    rows, top = [], None
    for c, part in there:
        if top is None or c._pos.y - top > 12:
            rows.append([])
            top = c._pos.y
        rows[-1].append((c._pos.x, part))
    return Col(Row(p for _, p in sorted(r, key=lambda t: t[0])) if len(r) > 1 else r[0][1] for r in rows)


# ---- What names what


def is_text(x):
    return isinstance(x, StaticText)


def is_label(x):
    """A text that can be the name of what is beside it."""
    if not is_text(x):
        return False
    t = x._text()
    return 0 < len(t) <= 90 and "\n" not in t


def names(x):
    return x._text().rstrip().rstrip(":").rstrip() or x._text()


def named(x, field):
    """What the text @a x calls the @a field: its name, and its unit ("Width (mm):")."""
    name = names(x)
    m = re.fullmatch(r"(.*\S)\s*[(\[]([^()\[\]]+)[)\]]", name)
    if m and getattr(field, "_units", False) and m[2].strip().lower() in UNITS:
        return m[1].rstrip(":"), m[2].strip()
    return name, None


UNITS = {"mm", "mil", "mils", "um", "µm", "μm", "nm", "cm", "in", "inch", "°", "deg", "%", "ohm", "ohms", "ω", "kω", "v", "mv", "a", "ma", "w", "mw", "hz", "khz", "mhz", "ghz", "pf", "nf", "uf", "µf", "ph", "nh", "uh", "s", "ms", "us", "ns", "ps", "px", "dpi", "oz", "°c", "k", "x", "db", "mm²", "pcs"}


def is_unit(x):
    return is_text(x) and x._text().strip("()[] ").lower() in UNITS


def takes_name(x):
    return getattr(x, "_kind", None) in ("field", "radio", "list") or getattr(x, "_kind", None) == "switch" and not clean(x._label).strip()


def is_button(x):
    return getattr(x, "_kind", None) == "button"


class Maker:
    """Makes the views of one window."""

    def __init__(self, top):
        self.top = top

    def column(self, parts, depth):
        out = []
        # (A text in bold over others is their title)
        section = None

        def put(views):
            (section["items"] if section is not None else out).extend(views)

        i = 0
        while i < len(parts):
            x, after = parts[i], parts[i + 1] if i + 1 < len(parts) else None
            i += 1
            if getattr(x, "_kind", None) == "line":
                section = None
            elif is_label(x) and self.heading(x) and after is not None and depth < DEEP - 1:
                section = view("group", title=cut(names(x), 200), items=[])
                out.append(section)
            elif is_label(x) and after is not None and takes_name(after) and getattr(after, "_kind", "") != "switch" and v.tone(x._fg) in (None, "note"):
                i += 1
                group = self.radios(after, parts, i)
                i += len(group) - 1 if group else 0
                put(after._chosen(names(x), group) if group else after._views(*named(x, after)))
            elif isinstance(x, RadioButton):
                group = self.radios(x, parts, i)
                i += len(group) - 1
                put(x._chosen(None, group) if len(group) > 1 else x._views())
            elif isinstance(x, Row) and all(is_button(b) or is_text(b) for b in x) and any(is_button(b) for b in x):
                # (The buttons that end a window are its own, not a section's)
                if i == len(parts):
                    section = None
                put(self.row(x, depth))
            else:
                put(self.any(x, depth))
        return [g for g in out if g["type"] != "group" or g["items"]]

    def heading(self, x):
        f = x._font
        return f is not None and (f.weight >= 600 or f.size >= 12) and len(x._text()) <= 60 and v.tone(x._fg) in (None, "note")

    def radios(self, x, parts, i):
        """@a x and the ones of its group that come after it."""
        if not isinstance(x, RadioButton):
            return []
        mine = x._group()
        out = [x]
        while i < len(parts) and parts[i] in mine:
            out.append(parts[i])
            i += 1
        return out

    def pairs(self, parts):
        """A row's parts, with the fields named by what is before them: (views, what it was) for each."""
        out = []
        i = 0
        while i < len(parts):
            x = parts[i]
            i += 1
            after = parts[i] if i < len(parts) else None
            label = unit = None
            if is_label(x) and after is not None and not is_unit(x) and takes_name(after):
                (label, unit), x = named(x, after), after
                i += 1
            if isinstance(x, RadioButton):
                group = self.radios(x, parts, i)
                i += len(group) - 1
                out.append((x._chosen(label, group) if len(group) > 1 or label else x._views(), "field"))
            elif getattr(x, "_kind", None) in ("field", "switch", "list") and hasattr(x, "_views"):
                if getattr(x, "_units", False) and i < len(parts) and is_unit(parts[i]):
                    unit = parts[i]._text().strip("()[] ")
                    i += 1
                out.append((x._views(label, unit), x._kind))
            else:
                out.append((x, None))
        return out

    def row(self, parts, depth):
        parts = [p for p in parts if getattr(p, "_kind", None) != "line"]
        # Name and value, both as texts
        if len(parts) == 2 and is_label(parts[0]) and is_text(parts[1]) and parts[0]._text().rstrip().endswith(":") and not self.heading(parts[1]):
            return [view("results", rows=[self.result(*parts)])]
        # What names a column of others, or a row, is their title
        if len(parts) == 2 and is_label(parts[0]) and not takes_name(parts[1]) and not is_text(parts[1]) and not is_button(parts[1]):
            inner = self.any(parts[1], depth + 1)
            if len(inner) == 1 and inner[0]["type"] in ("entry", "number", "choice", "slider") and inner[0].get("quiet"):
                return [{**{k: x for k, x in inner[0].items() if k != "quiet"}, "label": cut(names(parts[0]), 200)}]
            if len(inner) == 1 and inner[0]["type"] in ("bar", "columns"):
                return [{**inner[0], "items": [view("text", text=parts[0]._text()), *inner[0]["items"]]}] if inner[0]["type"] == "bar" else [view("group", title=cut(names(parts[0]), 200), items=inner)]
            return [view("group", title=cut(names(parts[0]), 200), items=inner)] if inner else []
        made = [(p if k is not None else self.any(p, depth + 1), k or ("button" if is_button(p) else "text" if is_text(p) else "more")) for p, k in self.pairs(parts)]
        # (A button that the plugin paints itself, or a small picture)
        made = [(p, "button" if k == "more" and len(p) == 1 and p[0]["type"] == "drawing" and p[0]["height"] <= 64 else k) for p, k in made if p]
        if len(made) == 1:
            return made[0][0]
        kinds = [k for _, k in made]
        flat = [x for p, _ in made for x in p]
        if depth >= DEEP:
            return flat
        if not {"more", "list"} & set(kinds):
            fields = [p for p, k in made if k in ("field", "switch")]
            # (Fields beside each other line up; one with its buttons, or its switch, is together)
            if len(fields) > 1 and "button" not in kinds and all(len(p) == 1 for p in fields) and not any(p[0].get("quiet") for p in fields):
                return [view("columns", items=flat)]
            return [view("bar", items=[y for x in flat for y in (x["items"] if x["type"] == "bar" else [x])])]
        # Columns of several things each
        return [view("columns", items=[p[0] if len(p) == 1 else view("group", items=p) for p, _ in made])]

    def result(self, name, value):
        t = v.tone(value._fg)
        return {"label": cut(names(name), 200), "value": cut(value._text(), 1000), **({"tone": t} if t and t != "note" else {})}

    def grid(self, g, depth):
        rows = [[c for c in r if c is not None] for r in g.rows]
        wide = max(len(r) for r in rows)
        # Texts over columns of controls: a table with fields in it
        if wide > 2 and len(rows) > 2 and all(is_text(c) for c in rows[0]) and all(len(r) == len(g.rows[0]) for r in g.rows) and self.uniform(rows[1:]):
            cells = [[self.cell(c, depth) for c in r] for r in g.rows[1:]]
            if all(c is not None for r in cells for c in r):
                heads = [{"label": cut(c._text(), 200) if c is not None else ""} for c in g.rows[0]]
                return [view("table", label="Settings", columns=heads, rows=[{"cells": r} for r in cells])]
        # Names and values
        if all(len(r) == 2 and is_label(r[0]) and is_text(r[1]) for r in rows):
            return [view("results", rows=[self.result(*r) for r in rows[i : i + 200]]) for i in range(0, len(rows), 200)]
        out = []
        for r in rows:
            made = self.row(r, depth)
            # Several fields in a row, in every row: all of them line up
            if out and len(made) == 1 and made[0]["type"] == "columns" == out[-1]["type"]:
                out[-1]["items"].extend(made[0]["items"])
            elif out and len(made) == 1 and made[0]["type"] == "results" == out[-1]["type"]:
                out[-1]["rows"].extend(made[0]["rows"])
            else:
                out.extend(made)
        return out

    def uniform(self, rows):
        return sum(1 for r in rows for c in r if not is_text(c)) >= len(rows)

    def cell(self, c, depth):
        if c is None:
            return ""
        if is_text(c):
            return cut(c._text(), 1000)
        if getattr(c, "_kind", None) not in ("field", "switch", "button"):
            return None
        made = c._views(None)
        return {"view": made[0]} if len(made) == 1 and made[0]["type"] in ("entry", "number", "choice", "switch", "button") else None

    def any(self, x, depth):
        if x is None:
            return []
        if depth > DEEP and not hasattr(x, "_views"):
            x = Col(self.flat(x))
        if isinstance(x, Row):
            return self.row(x, depth)
        if isinstance(x, Col):
            return self.column(x, depth)
        if isinstance(x, Grid):
            return self.grid(x, depth)
        if isinstance(x, Box):
            made = self.any(x.what, depth + 1)
            return [view("group", title=cut(x.title, 200) or None, items=made)] if made else []
        if isinstance(x, Notebook):
            return self.book(x, depth)
        if isinstance(x, SplitterWindow):
            parts = [self.any(window(w), depth + 1) for w in x._two]
            parts = [p for p in parts if p]
            if len(parts) < 2 or not x._beside:
                return [y for p in parts for y in p]
            return [view("columns", items=[p[0] if len(p) == 1 else view("group", items=p) for p in parts])]
        if isinstance(x, CollapsiblePane):
            name = clean(x._label).strip() or "More"
            more = view("button", id=x._part(), label=("▾ " if x._open else "▸ ") + cut(name, 190))
            return [view("bar", items=[more]), *(self.any(inside(x._pane), depth) if x._open else [])]
        if isinstance(x, InfoBar):
            tone = "error" if x._how & v.ICON_ERROR else "warning" if x._how & v.ICON_WARNING else None
            return [view("text", text=x._said[:4000], tone=tone)] if x._said else []
        if hasattr(x, "_views"):
            return x._views()
        return [p] if (p := painted(x)) else []

    def flat(self, x):
        if isinstance(x, (Row, Col)):
            return [y for p in x for y in self.flat(p)]
        if isinstance(x, Grid):
            return [y for r in x.rows for p in r if p is not None for y in self.flat(p)]
        return self.flat(x.what) if isinstance(x, Box) else [x]

    def book(self, b, depth):
        page = b.GetCurrentPage()
        made = self.any(inside(page), depth) if page is not None else []
        if not b._tabs() or len(b._pages) < 2:
            return made
        options = [{"value": str(i), "label": cut(clean(n).strip(), 200) or f"Page {i + 1}"} for i, n in enumerate(b._names)]
        if len(options) > 5 and depth == 0:
            return [view("pages", id=b._part(), label="Pages", value=str(b._at), groups=[{"pages": options}], items=made)]
        return [view("choice", id=b._part(), label="Page", value=str(b._at), options=options, quiet=True), *made]


def panel(top):
    """What the app shows of the window @a top."""
    top._parts = {}
    m = Maker(top)
    items = []
    if isinstance(top, TopLevelWindow) and top._bar is not None:
        items += menus(top)
    if (tools := getattr(top, "_tools", None)) is not None and tools not in [i.window for i in (top._sizer.items if top._sizer else [])]:
        items += m.any(window(tools), 0)
    items += m.any(inside(top), 0)
    if top._status is not None and any(top._status.texts):
        items += [view("text", text=" · ".join(t for t in top._status.texts if t)[:4000], tone="note")]
    w, h = top._size if top._size.width > 0 else top._min
    size = {"width": max(300, min(1400, w if w > 0 else 520))}
    # (The app's controls are taller than wxPython's, so a window that says how high it is gets a bit more. Any other is as high as what it holds)
    if h > 0 and w > 0:
        size["height"] = max(200, min(1000, round(h * 1.1)))
    return {"title": cut(top._label, 200) or "Plugin", "items": items, "size": size}


def menus(top):
    """A menu bar as buttons that open what is in it."""
    from ._dialogs import popup

    out = []
    for i, (menu, title) in enumerate(top._bar.menus):
        if menu.items:

            class Opens:
                def _input(self, part, kind, value, menu=menu, title=title):
                    menu.title = menu.title or clean(title)
                    popup(top, menu)

            top._parts[f"menu{i}"] = (Opens(), None)
            out.append(view("button", id=f"menu{i}", label=cut(clean(title), 200)))
    return [view("bar", items=out)] if out else []
