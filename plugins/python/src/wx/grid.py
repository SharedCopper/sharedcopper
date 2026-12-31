# SPDX-License-Identifier: AGPL-3.0-or-later
#
# wx.grid: a table whose cells can be typed in.

from . import _values as v
from ._controls import Control, cut, view
from ._events import NewEventType, NotifyEvent, Object, PyEventBinder, changed, kinds
from ._values import Colour, Point, Rect, Size

_NAMES = (
    "CELL_LEFT_CLICK CELL_RIGHT_CLICK CELL_LEFT_DCLICK CELL_RIGHT_DCLICK LABEL_LEFT_CLICK LABEL_RIGHT_CLICK LABEL_LEFT_DCLICK LABEL_RIGHT_DCLICK CELL_CHANGING CELL_CHANGED "
    "SELECT_CELL EDITOR_SHOWN EDITOR_HIDDEN EDITOR_CREATED CELL_BEGIN_DRAG ROW_SIZE COL_SIZE COL_MOVE COL_SORT RANGE_SELECTED RANGE_SELECTING TABBING COL_AUTO_SIZE ROW_AUTO_SIZE"
)
for _n in _NAMES.split():
    kinds[f"GRID_{_n}"] = globals()[f"wxEVT_GRID_{_n}"] = NewEventType()
    globals()[f"EVT_GRID_{_n}"] = PyEventBinder(kinds[f"GRID_{_n}"], 1)
EVT_GRID_CELL_CHANGE = globals()["EVT_GRID_CELL_CHANGED"]
EVT_GRID_RANGE_SELECT = globals()["EVT_GRID_RANGE_SELECTED"]
GRID_AUTOSIZE = -1
GRID_VALUE_STRING, GRID_VALUE_BOOL, GRID_VALUE_NUMBER, GRID_VALUE_FLOAT, GRID_VALUE_CHOICE = "string", "bool", "long", "double", "choice"


class GridEvent(NotifyEvent):
    _row = _col = -1

    def GetRow(self):
        return self._row

    def GetCol(self):
        return self._col

    def Selecting(self):
        return True

    def GetPosition(self):
        return Point(0, 0)

    def ControlDown(self):
        return False

    ShiftDown = AltDown = MetaDown = ControlDown


GridRangeSelectEvent = GridSizeEvent = GridEditorCreatedEvent = GridEvent


class _Worker(Object):
    kind = "text"

    def __init__(self, *_, **__):
        pass

    def _none(self, *_, **__):
        pass

    SetParameters = SetSize = Show = IncRef = DecRef = SetClientData = SetValidator = _none


class GridCellEditor(_Worker):
    pass


GridCellTextEditor = GridCellAutoWrapStringEditor = GridCellNumberEditor = GridCellFloatEditor = GridCellDateEditor = PyGridCellEditor = GridCellEditor


class GridCellBoolEditor(GridCellEditor):
    kind = "bool"

    @staticmethod
    def UseStringValues(valueTrue="1", valueFalse=""):
        Grid._true, Grid._false = valueTrue, valueFalse


class GridCellChoiceEditor(GridCellEditor):
    kind = "choice"

    def __init__(self, choices=(), allowOthers=False):
        self.choices, self.others = [str(c) for c in choices], allowOthers


GridCellComboEditor = GridCellEnumEditor = GridCellChoiceEditor


class GridCellRenderer(_Worker):
    pass


GridCellStringRenderer = GridCellAutoWrapStringRenderer = GridCellNumberRenderer = GridCellFloatRenderer = GridCellDateTimeRenderer = GridCellEnumRenderer = PyGridCellRenderer = GridCellRenderer


class GridCellBoolRenderer(GridCellRenderer):
    kind = "bool"


class GridCellAttr(_Worker):
    def __init__(self, *_, **__):
        self.k = {}

    def _set(name):
        return lambda self, x=True, *_: self.k.__setitem__(name, x)

    SetEditor, SetRenderer, SetTextColour, SetReadOnly, SetBackgroundColour, SetAlignment, SetFont, SetOverflow = map(_set, ("editor", "renderer", "fg", "fixed", "bg", "align", "font", "over"))

    def Clone(self):
        a = GridCellAttr()
        a.k = dict(self.k)
        return a


class GridCellCoords(v._Tuple):
    _names = ("row", "col")

    def GetRow(self):
        return self.row

    def GetCol(self):
        return self.col


def _letters(c):
    s = ""
    c += 1
    while c:
        c, r = divmod(c - 1, 26)
        s = chr(65 + r) + s
    return s


class GridTableBase(Object):
    _view = None

    def GetView(self):
        return self._view

    def SetView(self, g):
        self._view = g

    def GetNumberRows(self):
        return 0

    GetNumberCols = GetNumberRows

    def GetValue(self, r, c):
        return ""

    def SetValue(self, r, c, x):
        pass

    def IsEmptyCell(self, r, c):
        return False

    def GetColLabelValue(self, c):
        return _letters(c)

    def GetRowLabelValue(self, r):
        return str(r + 1)


PyGridTableBase = GridTableBase


def _cell(a):
    """A cell, given as two numbers or as one pair, and what comes after it."""
    return (tuple(a[0]), a[1:]) if a and not isinstance(a[0], int) else (a[:2], a[2:])


class Grid(Control):
    _args = ("id", "pos", "size", "style", "name")
    _kind = "list"
    _true, _false = "1", ""
    SelectCells = GridSelectCells = 0
    SelectRows = GridSelectRows = 1
    SelectColumns = GridSelectColumns = 2
    SelectNone = GridSelectNone = 4

    def _made(self, **k):
        super()._made(**k)
        self._cells, self._cols, self._beside, self._heads, self._how = [], 0, {}, {}, {}
        self._edits, self._sizes, self._aligns, self._at, self._lines, self._rowlabels, self._collabels = True, {}, {}, (-1, -1), [], True, True
        self._table, self._mode, self._all_ = None, 0, {}

    def CreateGrid(self, rows, cols, selmode=0):
        self._cells, self._cols, self._mode = [[""] * cols for _ in range(rows)], cols, selmode
        return True

    def SetTable(self, table, takeOwnership=False, selmode=0):
        self._table, self._mode = table, selmode
        table.SetView(self)
        return True

    def GetTable(self):
        return self._table

    def ProcessTableMessage(self, _):
        changed()

    def GetNumberRows(self):
        return self._table.GetNumberRows() if self._table else len(self._cells)

    def GetNumberCols(self):
        return self._table.GetNumberCols() if self._table else self._cols

    def AppendRows(self, numRows=1, updateLabels=True):
        return self.InsertRows(len(self._cells), numRows)

    def InsertRows(self, pos=0, numRows=1, updateLabels=True):
        n = numRows
        self._cells[pos:pos] = [[""] * self._cols for _ in range(n)]
        self._how = {(r + n if r is not None and r >= pos else r, c): h for (r, c), h in self._how.items()}
        changed()
        return True

    def DeleteRows(self, pos=0, numRows=1, updateLabels=True):
        n = numRows
        del self._cells[pos : pos + n]
        self._how = {(r - n if r is not None and r >= pos + n else r, c): h for (r, c), h in self._how.items() if r is None or not pos <= r < pos + n}
        self._lines = []
        self._at = (min(self._at[0], len(self._cells) - 1), self._at[1])
        changed()
        return True

    def AppendCols(self, numCols=1, updateLabels=True):
        return self.InsertCols(self._cols, numCols)

    def InsertCols(self, pos=0, numCols=1, updateLabels=True):
        self._cols += numCols
        for r in self._cells:
            r[pos:pos] = [""] * numCols
        changed()
        return True

    def DeleteCols(self, pos=0, numCols=1, updateLabels=True):
        self._cols -= numCols
        for r in self._cells:
            del r[pos : pos + numCols]
        changed()
        return True

    def ClearGrid(self):
        self._cells = [[""] * self._cols for _ in self._cells]
        changed()

    # Its cells

    def GetCellValue(self, *a):
        (r, c), _ = _cell(a)
        return str(self._table.GetValue(r, c)) if self._table else self._cells[r][c]

    def SetCellValue(self, *a):
        (r, c), (x,) = _cell(a)
        if self._table:
            self._table.SetValue(r, c, x)
        else:
            self._cells[r][c] = str(x)
        changed()

    def _says(self, r, c, name):
        for at in ((r, c), (r, None), (None, c)):
            if name in self._how.get(at, {}):
                return self._how[at][name]
        return self._all_.get(name)

    def _say(self, r, c, **k):
        self._how.setdefault((r, c), {}).update(k)
        changed()

    def SetReadOnly(self, row, col, isReadOnly=True):
        self._say(row, col, fixed=isReadOnly)

    def IsReadOnly(self, r, c):
        return bool(self._says(r, c, "fixed"))

    IsCellReadOnly = IsReadOnly

    def EnableEditing(self, on=True):
        self._edits = on
        changed()

    def IsEditable(self):
        return self._edits

    def SetCellEditor(self, r, c, e):
        self._say(r, c, editor=e)

    def GetCellEditor(self, r, c):
        return self._says(r, c, "editor") or GridCellTextEditor()

    def SetCellRenderer(self, r, c, e):
        self._say(r, c, renderer=e)

    def SetCellTextColour(self, *a):
        (r, c), (x,) = _cell(a)
        self._say(r, c, fg=Colour(x))

    def GetCellTextColour(self, r, c):
        return self._says(r, c, "fg") or v.BLACK

    def SetCellBackgroundColour(self, *a):
        (r, c), (x,) = _cell(a)
        self._say(r, c, bg=Colour(x))

    def GetCellBackgroundColour(self, r, c):
        return self._says(r, c, "bg") or v.WHITE

    def SetCellAlignment(self, *a):
        (_, c), (h, *_) = _cell(a)
        self._aligns[c] = h

    def SetColFormatBool(self, c):
        self._say(None, c, editor=GridCellBoolEditor())

    def SetColAttr(self, c, attr):
        self._say(None, c, **attr.k)

    def SetRowAttr(self, r, attr):
        self._say(r, None, **attr.k)

    def SetAttr(self, r, c, attr):
        self._say(r, c, **attr.k)

    def SetDefaultEditor(self, e):
        self._all_["editor"] = e

    def SetDefaultRenderer(self, e):
        self._all_["renderer"] = e

    # Labels

    def SetColLabelValue(self, c, s):
        self._heads[c] = str(s)
        changed()

    def GetColLabelValue(self, c):
        return self._heads[c] if c in self._heads else self._table.GetColLabelValue(c) if self._table else _letters(c)

    def SetRowLabelValue(self, r, s):
        self._beside[r] = str(s)
        changed()

    def GetRowLabelValue(self, r):
        return self._beside[r] if r in self._beside else self._table.GetRowLabelValue(r) if self._table else str(r + 1)

    def SetRowLabelSize(self, w):
        self._rowlabels = w != 0

    def SetColLabelSize(self, h):
        self._collabels = h != 0

    def HideRowLabels(self):
        self._rowlabels = False

    def HideColLabels(self):
        self._collabels = False

    # What is picked

    def GetGridCursorRow(self):
        return self._at[0]

    def GetGridCursorCol(self):
        return self._at[1]

    def GetGridCursorCoords(self):
        return GridCellCoords(*self._at)

    def SetGridCursor(self, *a):
        self._at = tuple(_cell(a)[0])
        changed()

    GoToCell = SetGridCursor

    def SelectRow(self, r, addToSelected=False):
        self._lines = sorted({*(self._lines if addToSelected else []), r})
        changed()

    def DeselectRow(self, r):
        self._lines = [x for x in self._lines if x != r]
        changed()

    def ClearSelection(self):
        self._lines = []
        changed()

    def GetSelectedRows(self):
        return list(self._lines)

    def GetSelectedCols(self):
        return []

    GetSelectedCells = GetSelectionBlockTopLeft = GetSelectionBlockBottomRight = GetSelectedCols

    def IsSelection(self):
        return bool(self._lines)

    def IsInSelection(self, r, c=0):
        return r in self._lines

    def SetSelectionMode(self, m):
        self._mode = m

    # What it looks like

    def _none(self, *_, **__):
        return True

    AutoSize = AutoSizeColumns = AutoSizeRows = AutoSizeColumn = AutoSizeRow = AutoSizeRowLabelSize = AutoSizeColLabelSize = ForceRefresh = MakeCellVisible = _none
    EnableGridLines = EnableDragRowSize = EnableDragColSize = EnableDragGridSize = EnableDragColMove = EnableDragCell = DisableDragRowSize = DisableDragColSize = DisableDragGridSize = DisableDragColMove = _none
    SetDefaultRowSize = SetDefaultColSize = SetRowSize = SetRowMinimalHeight = SetColMinimalWidth = SetColMinimalAcceptableWidth = SetRowMinimalAcceptableHeight = _none
    SetLabelFont = SetLabelTextColour = SetLabelBackgroundColour = SetGridLineColour = SetCellHighlightColour = SetCellHighlightPenWidth = SetCellHighlightROPenWidth = _none
    SetSelectionForeground = SetSelectionBackground = SetDefaultCellAlignment = SetDefaultCellFont = SetDefaultCellTextColour = SetDefaultCellBackgroundColour = SetDefaultCellOverflow = _none
    SetColLabelAlignment = SetRowLabelAlignment = SetCellFont = SetCellOverflow = SetCellSize = SetTabBehaviour = SetCornerLabelValue = SetUseNativeColLabels = UseNativeColHeader = ShowCol = ShowRow = _none
    BeginBatch = EndBatch = EnableCellEditControl = DisableCellEditControl = SaveEditControlValue = HideCellEditControl = ShowCellEditControl = SetColLabelRenderer = RegisterDataType = _none
    SetColFormatNumber = SetColFormatFloat = SetColFormatCustom = SetColFormatDate = SetSortingColumn = UnsetSortingColumn = RefreshAttr = FreezeTo = _none

    def HideCol(self, c):
        self._sizes[c] = 0
        changed()

    def IsColShown(self, c):
        return self._sizes.get(c) != 0

    def SetColSize(self, c, w):
        self._sizes[c] = w

    def GetColSize(self, c):
        return self._sizes.get(c, 80)

    def GetRowSize(self, _=0):
        return 24

    GetDefaultRowSize = GetRowSize

    def GetDefaultColSize(self):
        return 80

    def GetRowLabelSize(self):
        return 60 if self._rowlabels else 0

    def GetColLabelSize(self):
        return 24 if self._collabels else 0

    def GetGridWindow(self):
        return self

    GetGridColLabelWindow = GetGridRowLabelWindow = GetGridCornerLabelWindow = GetGridWindow

    def GetLabelFont(self):
        return v.Font()

    GetDefaultCellFont = GetLabelFont

    def GetDefaultCellTextColour(self):
        return v.BLACK

    def GetDefaultCellBackgroundColour(self):
        return v.WHITE

    GetLabelBackgroundColour = GetDefaultCellBackgroundColour

    def IsCellEditControlEnabled(self):
        return False

    CanEnableCellControl = IsCellEditControlShown = IsCellEditControlEnabled

    def XYToCell(self, *_):
        return GridCellCoords(-1, -1)

    def CellToRect(self, *_):
        return Rect(0, 0, 80, 24)

    def _best(self):
        return Size(480, 240)

    # ---- In the app

    def _views(self, label=None, unit=None):
        rows, cols = self.GetNumberRows(), [c for c in range(self.GetNumberCols()) if self._sizes.get(c) != 0]
        # (The app shows at most so many controls in one window)
        most = min(rows, 1000, 1500 // max(1, len(cols)))
        heads = [{"label": cut(self.GetColLabelValue(c), 200) if self._collabels else ""} for c in cols]
        for h, c in zip(heads, cols):
            a = self._aligns.get(c, 0)
            if a:
                h["align"] = "end" if a & v.ALIGN_RIGHT else "center"
        if self._rowlabels:
            heads.insert(0, {"label": ""})
        out, writes = [], self._edits and self.IsEnabled()
        for r in range(most):
            cells = [self._cell_view(r, c, writes) for c in cols]
            if self._rowlabels:
                cells.insert(0, cut(self.GetRowLabelValue(r), 1000))
            out.append({"cells": cells, **({"head": True} if self._rowlabels else {}), **({"picked": True} if r in self._lines else {})})
        made = [view("table", id=self._part(), label=label or "Table", columns=heads, rows=out)]
        if rows > most:
            made.append(view("text", text=f"The first {most:,} of {rows:,} rows are shown.", tone="note"))
        return [view("group", title=label, items=made)] if label else made

    def _cell_view(self, r, c, writes):
        x = self.GetCellValue(r, c)
        e, look = self._says(r, c, "editor"), self._says(r, c, "renderer")
        name = cut(f"{self.GetColLabelValue(c)} {r + 1}", 200)
        fixed = not writes or bool(self._says(r, c, "fixed"))
        if getattr(e, "kind", "") == "bool" or getattr(look, "kind", "") == "bool":
            return {"view": view("switch", id=self._part(f"{r},{c}"), label=name, value=x == self._true or x.lower() in ("1", "true", "yes"), disabled=fixed or None)}
        if fixed:
            t = v.tone(self._says(r, c, "fg"))
            return {"value": cut(x, 1000), "tone": t} if t else cut(x, 1000)
        if isinstance(e, GridCellChoiceEditor) and not e.others:
            options = [{"value": o, "label": cut(o, 200) or "\u2013"} for o in dict.fromkeys(e.choices if x in e.choices else [x, *e.choices])]
            return {"view": view("choice", id=self._part(f"{r},{c}"), label=name, value=x, options=options, menu=True)}
        presets = [cut(o, 200) for o in e.choices] if isinstance(e, GridCellChoiceEditor) else None
        return {"view": view("entry", id=self._part(f"{r},{c}"), label=name, value=x[:4000], presets=presets)}

    def _tell(self, name, r, c, value=None):
        return self._command(f"GRID_{name}", value, GridEvent, _row=r, _col=c)[1]

    def _input(self, part, kind, value):
        if part is None:
            if isinstance(value, int) and value < self.GetNumberRows():
                if kind == "done":
                    self._tell("CELL_LEFT_DCLICK", value, 0)
                    return
                self._at, self._lines = (value, max(0, self._at[1])), [value]
                self._tell("CELL_LEFT_CLICK", value, self._at[1])
                self._tell("SELECT_CELL", *self._at)
                self._tell("RANGE_SELECTED", *self._at)
            return
        r, c = map(int, part.split(","))
        if kind not in ("change", "pick"):
            return
        if kind == "pick":
            value = self._says(r, c, "editor").choices[value]
        if isinstance(value, bool):
            value = self._true if value else self._false
        if self._at != (r, c):
            self._at = (r, c)
            self._tell("SELECT_CELL", r, c)
        old = self.GetCellValue(r, c)
        if not self._tell("CELL_CHANGING", r, c, value).IsAllowed():
            return
        self.SetCellValue(r, c, value)
        self._tell("CELL_CHANGED", r, c, old)
