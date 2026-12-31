# SPDX-License-Identifier: AGPL-3.0-or-later
#
# wxPython's controls. Each says what the app shows for it (_views), with the app's own controls (plugins/api/src/views.ts),
# and takes in what a person did there (_input), with the events that wxPython would send.

import os

from . import _values as v
from ._events import BookCtrlEvent, CommandEvent, ListEvent, NotifyEvent, TreeEvent, changed, loop
from ._values import Colour, Point, Rect, Size
from ._windows import Control, Object, Panel, Window, clean

STOCK = {
    v.ID_OK: "OK", v.ID_CANCEL: "Cancel", v.ID_APPLY: "Apply", v.ID_YES: "Yes", v.ID_NO: "No", v.ID_CLOSE: "Close", v.ID_SAVE: "Save", v.ID_SAVEAS: "Save As…", v.ID_OPEN: "Open…",
    v.ID_HELP: "Help", v.ID_ABOUT: "About", v.ID_ADD: "Add", v.ID_REMOVE: "Remove", v.ID_DELETE: "Delete", v.ID_REFRESH: "Refresh", v.ID_RESET: "Reset", v.ID_STOP: "Stop", v.ID_NEW: "New",
    v.ID_UP: "Up", v.ID_DOWN: "Down", v.ID_EXIT: "Quit", v.ID_COPY: "Copy", v.ID_CLEAR: "Clear", v.ID_FIND: "Find", v.ID_EDIT: "Edit", v.ID_PREFERENCES: "Preferences", v.ID_EXECUTE: "Execute",
    v.ID_RETRY: "Retry", v.ID_ABORT: "Abort", v.ID_IGNORE: "Ignore", v.ID_SELECTALL: "Select All", v.ID_PROPERTIES: "Properties", v.ID_UNDO: "Undo", v.ID_REDO: "Redo", v.ID_PASTE: "Paste", v.ID_CUT: "Cut",
    v.ID_PRINT: "Print…", v.ID_REPLACE: "Replace", v.ID_FORWARD: "Forward", v.ID_BACKWARD: "Back", v.ID_HOME: "Home", v.ID_INFO: "Info", v.ID_DEFAULT: "Defaults", v.ID_SETUP: "Setup",
}  # fmt: skip


def cut(s, n):
    return s if len(s) <= n else s[: n - 1] + "\u2026"


def view(type_, **k):
    return {"type": type_, **{n: x for n, x in k.items() if x is not None}}


class StaticText(Control):
    _args = ("id", "label", "pos", "size", "style", "name")
    _kind = "text"

    def _made(self, label="", **k):
        super()._made(**k)
        self._label = str(label)

    def Wrap(self, width):
        pass

    def IsEllipsized(self):
        return False

    def _text(self):
        return clean(self._label).strip()

    def _views(self, *_):
        t = self._text()
        f = self._font
        code = True if f is not None and f.IsFixedWidth() else None
        return [view("text", text=t[i : i + 4000], tone=v.tone(self._fg), code=code) for i in range(0, len(t), 4000)]


GenStaticText = StaticText


class HyperlinkCtrl(StaticText):
    _args = ("id", "label", "url", "pos", "size", "style", "name")

    def _made(self, url="", **k):
        super()._made(**k)
        self._url = url or self._label
        self._label = self._label or self._url

    def GetURL(self):
        return self._url

    def SetURL(self, u):
        self._url = u

    def _links(self, *_):
        pass

    SetNormalColour = SetHoverColour = SetVisitedColour = SetVisited = SetColours = SetUnderlines = AutoBrowse = OpenInSameWindow = DoPopup = EnableRollover = UpdateLink = SetBold = _links

    def _text(self):
        # (A plugin can't open pages; the address can be read and copied)
        t = clean(self._label).strip()
        return self._url if t == self._url or self._url.endswith("//" + t) else f"{t}: {self._url}"


class StaticLine(Control):
    _kind = "line"

    def IsVertical(self):
        return bool(self._style & v.LI_VERTICAL)

    def _views(self, *_):
        return []


class StaticBitmap(Control):
    _args = ("id", "bitmap", "pos", "size", "style", "name")
    _kind = None

    def _made(self, bitmap=None, **k):
        super()._made(**k)
        self._bitmap = bitmap or v.NullBitmap

    def _best(self):
        return v.Size(*self._bitmap.size) if self._bitmap.size.width else super()._best()

    def GetBitmap(self):
        return self._bitmap

    def SetBitmap(self, b):
        self._bitmap = b
        changed()

    SetIcon = SetBitmap

    def SetScaleMode(self, _):
        pass


GenStaticBitmap = StaticBitmap


class StaticBox(Control):
    _args = ("id", "label", "pos", "size", "style", "name")
    _kind = "box"

    def _made(self, label="", **k):
        super()._made(**k)
        self._label = str(label)


class Button(Control):
    _args = ("id", "label", "pos", "size", "style", "validator", "name")
    _kind = "button"
    _pressed = None

    def _made(self, label="", **k):
        super()._made(**k)
        self._label = str(label) or STOCK.get(self._id, "")
        self._bitmap = v.NullBitmap

    def SetDefault(self):
        top = self.GetTopLevelParent()
        was, top._default = top._default, self
        return was

    def SetBitmap(self, b, *_):
        self._bitmap = b

    SetBitmapLabel = SetBitmap

    def GetBitmap(self):
        return self._bitmap

    def _none(self, *_, **__):
        pass

    SetBitmapPosition = SetBitmapMargins = SetBitmapDisabled = SetBitmapHover = SetBitmapPressed = SetBitmapFocus = SetBitmapSelected = SetBitmapCurrent = SetAuthNeeded = SetBezelWidth = _none

    @staticmethod
    def GetDefaultSize(_=None):
        return Size(88, 26)

    def _name_(self):
        # (A button with only a picture is named by its tooltip)
        t = clean(self._label).strip()
        if not t or len(t) == 1 and self._tip:
            t = (self._tip or t or os.path.splitext(os.path.basename(self._bitmap.name))[0].replace("_", " ") or "Button").split("\n")[0]
        return cut(t, 200)

    def _views(self, *_):
        top = self.GetTopLevelParent()
        name = self._name_()
        picture = self._bitmap._href()
        return [view("button", id=self._part(), label=name, picture=picture, small=bool(picture and not clean(self._label).strip()) or None, primary=top._default is self or None, disabled=not self.IsEnabled() or None, pressed=self._pressed, tip=self._tip if self._tip != name else None)]

    def _part(self, part=None):
        """The id of what a person can use in it."""
        id_ = self._key if part is None else f"{self._key}:{part}"
        self.GetTopLevelParent()._parts[id_] = (self, part)
        return id_

    def _press(self):
        done, _ = self._command("BUTTON", 0)
        top = self.GetTopLevelParent()
        if not done and hasattr(top, "_result") and not top._gone:
            top._pressed(self._id)

    def _input(self, part, kind, value):
        if kind == "press" and self.IsEnabled():
            self._press()


Control._part = Button._part
Window._part = Button._part


class BitmapButton(Button):
    _args = ("id", "bitmap", "pos", "size", "style", "validator", "name")

    def _made(self, bitmap=None, label="", **k):
        super()._made(label=label, **k)
        self._bitmap = bitmap or v.NullBitmap


GenButton = GenBitmapButton = Button


class CommandLinkButton(Button):
    _args = ("id", "mainLabel", "note", "pos", "size", "style", "validator", "name")

    def _made(self, mainLabel="", note="", **k):
        super()._made(label=mainLabel, **k)


class ToggleButton(Button):
    _pressed = False

    def GetValue(self):
        return self._pressed

    def SetValue(self, on):
        self._pressed = bool(on)
        changed()

    def _press(self):
        self._pressed = not self._pressed
        self._command("TOGGLEBUTTON", self._pressed)


class BitmapToggleButton(ToggleButton):
    _args = BitmapButton._args
    _made = BitmapButton._made


# ---- Fields


class _Field(Control):
    """One with a value: its label is the text beside it (_view.py)."""

    _kind = "field"
    # It can say its unit
    _units = False

    def _field(self, type_, label, **k):
        if type_ in ("choice", "entry", "number", "slider"):
            k["quiet"] = True if not label else None
        name = label or clean(self._label) or self._tip or (self._name if self._name != type(self).__name__ else "") or "Value"
        return view(type_, id=self._part(), label=cut(name.split("\n")[0], 200), disabled=not self.IsEnabled() or None, tip=self._tip if self._tip and self._tip != name else None, **k)

    def _views(self, label=None, unit=None):
        return []


class CheckBox(_Field):
    _args = ("id", "label", "pos", "size", "style", "validator", "name")
    _kind = "switch"

    def _made(self, label="", **k):
        super()._made(**k)
        self._label, self._on = str(label), 0

    def GetValue(self):
        return bool(self._on)

    IsChecked = GetValue

    def SetValue(self, on):
        self._on = 1 if on else 0
        changed()

    def Get3StateValue(self):
        return self._on

    def Set3StateValue(self, s):
        self._on = int(s)
        changed()

    def Is3State(self):
        return bool(self._style & v.CHK_3STATE)

    def Is3rdStateAllowedForUser(self):
        return bool(self._style & v.CHK_ALLOW_3RD_STATE_FOR_USER)

    def _views(self, label=None, unit=None):
        # (One without a text of its own has one beside it)
        return [self._field("switch", clean(self._label).strip() or label, value=self._on == 1)]

    def _input(self, part, kind, value):
        self._on = 1 if value else 0
        self._command("CHECKBOX", bool(value))


class RadioButton(CheckBox):
    _kind = "radio"

    def _made(self, **k):
        super()._made(**k)
        # (The first of a group is on)
        self._on = 1 if self._style & v.RB_GROUP or len(self._group()) == 1 else 0

    def _group(self):
        """The ones of which one is on: from one with RB_GROUP to the next, among what is in the same window."""
        groups, mine = [[]], [self]
        for w in self._parent._children:
            if isinstance(w, RadioButton):
                if w._style & v.RB_GROUP and groups[-1]:
                    groups.append([])
                groups[-1].append(w)
                if w is self:
                    mine = groups[-1]
        return mine

    def SetValue(self, on):
        if on:
            for w in self._group():
                w._on = 0
        self._on = 1 if on else 0
        changed()

    def GetFirstInGroup(self):
        return self._group()[0]

    def GetLastInGroup(self):
        return self._group()[-1]

    def _chosen(self, label, those):
        """@a those of a group as one choice."""
        on = next((w._key for w in those if w._on), "")
        options = [{"value": w._key, "label": cut(clean(w._label).strip() or "–", 200)} for w in those]
        c = self._field("choice", label, value=on, options=options)
        c["label"] = label or "Choice"
        if not any(w.IsEnabled() for w in those):
            c["disabled"] = True
        return [c]

    def _input(self, part, kind, value):
        w = next(w for w in self._group() if w._key == value)
        w.SetValue(True)
        w._command("RADIOBUTTON", 1)


class TextCtrl(_Field):
    _args = ("id", "value", "pos", "size", "style", "validator", "name")
    _units = True

    def _made(self, value="", **k):
        super()._made(**k)
        self._value, self._hint, self._edited, self._at = str(value), "", False, len(str(value))

    def GetValue(self):
        return self._value

    def ChangeValue(self, s):
        self._value, self._edited = "" if s is None else str(s), False
        self._at = len(self._value)
        changed()

    def SetValue(self, s):
        was = self._value
        self.ChangeValue(s)
        if was != self._value:
            self._command("TEXT", self._value)

    def SetLabel(self, s):
        self._label = str(s)

    def AppendText(self, s):
        self._value += str(s)
        self._at = len(self._value)
        changed()

    def WriteText(self, s):
        self._value = self._value[: self._at] + str(s) + self._value[self._at :]
        self._at += len(str(s))
        changed()

    write = AppendText

    def flush(self):
        pass

    def Clear(self):
        self.ChangeValue("")

    def IsEmpty(self):
        return not self._value

    def SetHint(self, s):
        self._hint = str(s)
        return True

    def GetHint(self):
        return self._hint

    def IsModified(self):
        return self._edited

    def SetModified(self, m):
        self._edited = m

    MarkDirty = lambda self: self.SetModified(True)
    DiscardEdits = lambda self: self.SetModified(False)

    def SetEditable(self, on):
        self._style = self._style & ~v.TE_READONLY | (0 if on else v.TE_READONLY)

    def IsEditable(self):
        return not self._style & v.TE_READONLY

    def IsMultiLine(self):
        return bool(self._style & v.TE_MULTILINE)

    def IsSingleLine(self):
        return not self.IsMultiLine()

    def GetInsertionPoint(self):
        return self._at

    def SetInsertionPoint(self, i):
        self._at = i

    def SetInsertionPointEnd(self):
        self._at = len(self._value)

    def GetLastPosition(self):
        return len(self._value)

    def GetNumberOfLines(self):
        return self._value.count("\n") + 1

    def GetLineText(self, i):
        lines = self._value.split("\n")
        return lines[i] if i < len(lines) else ""

    def GetLineLength(self, i):
        return len(self.GetLineText(i))

    def GetRange(self, a, b):
        return self._value[a:b]

    def Remove(self, a, b):
        self.ChangeValue(self._value[:a] + self._value[b:])

    def Replace(self, a, b, s):
        self.ChangeValue(self._value[:a] + s + self._value[b:])

    def GetSelection(self):
        return self._at, self._at

    def GetStringSelection(self):
        return ""

    def XYToPosition(self, x, y):
        return sum(len(line) + 1 for line in self._value.split("\n")[:y]) + x

    def _none(self, *_, **__):
        return True

    SetSelection = SelectAll = SelectNone = ShowPosition = SetStyle = SetDefaultStyle = GetStyle = SetMaxLength = AutoComplete = AutoCompleteFileNames = AutoCompleteDirectories = ForceUpper = SetMargins = _none
    Copy = Cut = Paste = Undo = Redo = EmptyUndoBuffer = EnableProofCheck = _none

    def CanUndo(self):
        return False

    CanRedo = CanCopy = CanCut = CanPaste = CanUndo

    def LoadFile(self, name, *_):
        with open(name, encoding="utf-8") as f:
            self.ChangeValue(f.read())
        return True

    def SaveFile(self, name="", *_):
        with open(name, "w", encoding="utf-8") as f:
            f.write(self._value)
        return True

    # (A text to read is one, and not a field that can't be used; the end of a long one is what is new)
    READ = 100_000

    def _views(self, label=None, unit=None):
        lines = self._style & v.TE_MULTILINE
        if self._style & v.TE_READONLY:
            t = self._value[-self.READ :].rstrip("\n")
            if not lines:
                return [view("results", rows=[{"label": label or clean(self._label) or self._tip or "Value", "value": cut(t, 1000), **({"unit": unit} if unit else {}), **({"tone": tone} if (tone := v.tone(self._fg)) else {})}])]
            # (A log, where every line is as it was written)
            code = True if self._style & (v.HSCROLL | v.TE_RICH) or self._font is not None and self._font.IsFixedWidth() or t.count("\n") > 3 else None
            said = [view("text", text=t[i : i + 4000], code=code) for i in range(0, len(t), 4000)][-25:]
            return [view("group", title=label, items=said)] if label and said else said
        k = {"value": self._value[:4000], "placeholder": cut(self._hint, 200) or None, "unit": unit, "focus": getattr(loop, "focus", None) is self or None, "leaves": self.binds("KILL_FOCUS") or None}
        if lines:
            k["lines"] = max(3, min(16, (self._size.height if self._size.height > 0 else self._min.height if self._min.height > 0 else 110) // 18))
        return [self._field("entry", label, **k)]

    def _input(self, part, kind, value):
        if kind == "change":
            self._value, self._edited, self._at = value, True, len(value)
            self._command("TEXT", value)
        elif kind == "done":
            self._value = value
            # (Without an answer of its own, Enter is the default button)
            if not (self._style & v.TE_PROCESS_ENTER and self._command("TEXT_ENTER", value)[0]):
                default = self.GetTopLevelParent()._default
                if default is not None and default.IsEnabled():
                    default._press()
        elif kind == "leave":
            from ._events import FocusEvent, kinds

            e = FocusEvent()
            e.SetEventType(kinds["KILL_FOCUS"])
            self._simple(e)


class SearchCtrl(TextCtrl):
    def _none(self, *_):
        pass

    ShowSearchButton = ShowCancelButton = SetMenu = SetSearchBitmap = SetCancelBitmap = _none

    def SetDescriptiveText(self, t):
        self.SetHint(t)

    def _input(self, part, kind, value):
        super()._input(part, kind, value)
        if kind == "done":
            self._command("SEARCH", value)


class _Items(_Field):
    """One with items to choose from: a choice, a list."""

    _args = ("id", "pos", "size", "choices", "style", "validator", "name")

    def _made(self, choices=(), **k):
        super()._made(**k)
        self._items, self._datas, self._at = [], [], -1
        for c in choices or ():
            self._put(c)

    def _put(self, s, data=None, at=None):
        at = len(self._items) if at is None else at
        self._items.insert(at, str(s))
        self._datas.insert(at, data)
        changed()
        return at

    def Append(self, item, clientData=None):
        if isinstance(item, (list, tuple)):
            for i, s in enumerate(item):
                at = self._put(s, clientData[i] if isinstance(clientData, (list, tuple)) else None)
            return at if item else -1
        return self._put(item, clientData)

    AppendItems = Append

    def Insert(self, item, pos, clientData=None):
        if isinstance(item, (list, tuple)):
            for i, s in enumerate(item):
                self._put(s, None, pos + i)
            return pos + len(item) - 1
        return self._put(item, clientData, pos)

    InsertItems = lambda self, items, pos: self.Insert(items, pos)

    def Set(self, items):
        self._items, self._datas, self._at = [str(i) for i in items], [None] * len(items), -1
        changed()

    def SetItems(self, items):
        self.Set(items)

    def Clear(self):
        self.Set([])

    def Delete(self, i):
        del self._items[i], self._datas[i]
        self._at = -1 if self._at == i else self._at - (self._at > i)
        changed()

    def GetCount(self):
        return len(self._items)

    def IsEmpty(self):
        return not self._items

    def GetItems(self):
        return list(self._items)

    GetStrings = GetItems

    def GetString(self, i):
        return self._items[i] if 0 <= i < len(self._items) else ""

    def SetString(self, i, s):
        self._items[i] = str(s)
        changed()

    def FindString(self, s, caseSensitive=False):
        return next((i for i, x in enumerate(self._items) if x == s or not caseSensitive and x.lower() == str(s).lower()), v.NOT_FOUND)

    def GetSelection(self):
        return self._at

    GetCurrentSelection = GetSelection

    def SetSelection(self, i):
        self._at = i if 0 <= i < len(self._items) else -1
        changed()

    Select = SetSelection

    def GetStringSelection(self):
        return self.GetString(self._at)

    def SetStringSelection(self, s):
        i = self.FindString(s, True)
        if i < 0:
            i = self.FindString(s)
        if i < 0:
            return False
        self.SetSelection(i)
        return True

    def GetClientData(self, i=None):
        if i is None:
            return super().GetClientData()
        return self._datas[i] if 0 <= i < len(self._datas) else None

    def SetClientData(self, i, d=None):
        if d is None and not isinstance(i, int):
            return super().SetClientData(i)
        self._datas[i] = d

    GetClientObject, SetClientObject = GetClientData, SetClientData

    def HasClientData(self):
        return any(d is not None for d in self._datas)

    def _options(self):
        return [{"value": str(i), "label": cut(s, 200)} for i, s in enumerate(self._items[:1000])]


class Choice(_Items):
    def _views(self, label=None, unit=None):
        return [self._field("choice", label, value="" if self._at < 0 else str(self._at), options=self._options())]

    def _input(self, part, kind, value):
        self._at = int(value)
        self._command("CHOICE", self._at)

    def SetColumns(self, _=1):
        pass


class ComboBox(_Items):
    _args = ("id", "value", "pos", "size", "choices", "style", "validator", "name")

    def _made(self, value="", **k):
        super()._made(**k)
        self._value, self._hint, self._units = str(value), "", not self._style & v.CB_READONLY
        self._at = self.FindString(self._value) if self._value else -1

    def GetValue(self):
        return self.GetStringSelection() if self._reads() and self._at >= 0 else self._value

    def SetValue(self, s):
        self._value, self._at = str(s), self.FindString(s, True)
        changed()

    ChangeValue = SetValue

    def SetSelection(self, i, _to=None):
        if _to is None:
            super().SetSelection(i)
            self._value = self.GetString(self._at)

    Select = SetSelection

    def GetStringSelection(self):
        return self.GetString(self._at)

    def SetHint(self, s):
        self._hint = str(s)

    def _reads(self):
        return bool(self._style & v.CB_READONLY)

    def _none(self, *_):
        pass

    SetInsertionPoint = SetInsertionPointEnd = SelectAll = Popup = Dismiss = SetMark = AutoComplete = SetEditable = _none

    def _views(self, label=None, unit=None):
        if self._reads():
            return Choice._views(self, label)
        return [self._field("entry", label, value=self._value[:4000], unit=unit, placeholder=cut(self._hint, 200) or None, presets=[cut(s, 200) for s in self._items[:1000]] or None)]

    def _input(self, part, kind, value):
        if self._reads():
            self.SetSelection(int(value))
            self._command("COMBOBOX", self._at)
        elif kind == "pick":
            self.SetSelection(value)
            self._command("COMBOBOX", self._at)
            self._command("TEXT", self._value)
        elif kind == "change":
            self._value, self._at = value, self.FindString(value, True)
            self._command("TEXT", value)
        elif kind == "done":
            self._command("TEXT_ENTER", self._value)


OwnerDrawnComboBox = BitmapComboBox = ComboBox


class RadioBox(_Items):
    _args = ("id", "label", "pos", "size", "choices", "majorDimension", "style", "validator", "name")

    def _made(self, label="", majorDimension=0, **k):
        super()._made(**k)
        self._label, self._at = str(label), 0 if self._items else -1

    def _views(self, label=None, unit=None):
        return [self._field("choice", clean(self._label).strip() or label, value="" if self._at < 0 else str(self._at), options=self._options())]

    def _input(self, part, kind, value):
        self._at = int(value)
        self._command("RADIOBOX", self._at)

    def _none(self, *_):
        return True

    EnableItem = ShowItem = SetItemToolTip = SetItemHelpText = IsItemEnabled = IsItemShown = _none

    def GetColumnCount(self):
        return 1


class ListBox(_Items):
    _kind = "list"

    def _made(self, **k):
        super()._made(**k)
        self._picked = set()

    def _many(self):
        return bool(self._style & (v.LB_MULTIPLE | v.LB_EXTENDED))

    def Set(self, items):
        self._picked = set()
        super().Set(items)

    def Delete(self, i):
        self._picked = {p - (p > i) for p in self._picked if p != i}
        super().Delete(i)

    def SetSelection(self, i, select=True):
        if not self._many():
            return super().SetSelection(i if select else -1)
        if i < 0:
            self._picked = set()
        else:
            (self._picked.add if select else self._picked.discard)(i)
        changed()

    Select = SetSelection

    def Deselect(self, i):
        self.SetSelection(i, False)

    def DeselectAll(self, _=-1):
        self._picked = set()
        super().SetSelection(-1)

    def GetSelection(self):
        return min(self._picked, default=-1) if self._many() else self._at

    def GetSelections(self):
        return sorted(self._picked) if self._many() else [self._at] if self._at >= 0 else []

    def IsSelected(self, i):
        return i in self.GetSelections()

    def GetStringSelection(self):
        return self.GetString(self.GetSelection())

    def _none(self, *_):
        return True

    EnsureVisible = SetFirstItem = SetItemForegroundColour = SetItemBackgroundColour = SetItemFont = _none

    def GetTopItem(self):
        return 0

    def _views(self, label=None, unit=None):
        on = set(self._marked())
        items = [{"value": str(i), "label": cut(s, 200) or "\u00a0", **({"picked": True} if i in on else {})} for i, s in enumerate(self._items[:9000])]
        k = self._field("list", label, one=None if self._multiple() else True, groups=[{"items": items}], empty="Nothing here.")
        # (Its name is seen, as any other list's title is)
        return [view("group", title=label, items=[k])] if label else [k]

    def _marked(self):
        return self.GetSelections()

    def _multiple(self):
        return self._many()

    def _input(self, part, kind, value):
        i = int(value)
        if kind == "done":
            self._command("LISTBOX_DCLICK", i)
            return
        if self._many():
            self._picked ^= {i}
        else:
            self._at = i
        self._command("LISTBOX", i)


class CheckListBox(ListBox):
    def _made(self, **k):
        super()._made(**k)
        self._checked = set()

    def Set(self, items):
        self._checked = set()
        super().Set(items)

    def Delete(self, i):
        self._checked = {p - (p > i) for p in self._checked if p != i}
        super().Delete(i)

    def Check(self, i, check=True):
        (self._checked.add if check else self._checked.discard)(i)
        changed()

    def IsChecked(self, i):
        return i in self._checked

    def GetCheckedItems(self):
        return tuple(sorted(self._checked))

    GetChecked = GetCheckedItems

    def GetCheckedStrings(self):
        return tuple(self._items[i] for i in sorted(self._checked))

    def SetCheckedItems(self, items):
        self._checked = set(items)
        changed()

    SetChecked = SetCheckedItems

    def SetCheckedStrings(self, strings):
        self.SetCheckedItems(i for i, s in enumerate(self._items) if s in strings)

    def _marked(self):
        return self._checked

    def _multiple(self):
        return True

    def _input(self, part, kind, value):
        i = int(value)
        if kind == "pick":
            self._checked ^= {i}
            self._at = i
            self._command("CHECKLISTBOX", i)
            self._command("LISTBOX", i)
        else:
            self._command("LISTBOX_DCLICK", i)


RearrangeList = CheckListBox


class SpinCtrl(_Field):
    _args = ("id", "value", "pos", "size", "style", "min", "max", "initial", "name")
    _whole = _units = True
    _event, _inc = "SPINCTRL", 1

    def _made(self, value="", min=0, max=100, initial=0, inc=None, **k):
        super()._made(**k)
        self._min_, self._max_, self._digits = min, max, None
        if inc is not None:
            self._inc = inc
        try:
            self._value = self._fit(float(value) if value not in ("", None) else initial)
        except ValueError:
            self._value = self._fit(initial)

    def _fit(self, x):
        x = max(self._min_, min(self._max_, x))
        return round(x) if self._whole else round(x, self._digits) if self._digits is not None else x

    def GetValue(self):
        return self._value

    def SetValue(self, x):
        try:
            self._value = self._fit(float(x))
        except ValueError:
            return
        changed()

    def GetTextValue(self):
        return str(self._value)

    def SetRange(self, a, b):
        self._min_, self._max_ = a, b
        self._value = self._fit(self._value)

    def GetRange(self):
        return self._min_, self._max_

    def GetMin(self):
        return self._min_

    def GetMax(self):
        return self._max_

    def SetMin(self, a):
        self.SetRange(a, self._max_)

    def SetMax(self, b):
        self.SetRange(self._min_, b)

    def SetIncrement(self, i):
        self._inc = i

    def GetIncrement(self):
        return self._inc

    def SetDigits(self, n):
        self._digits = n

    def GetDigits(self):
        return self._digits or 0

    def _none(self, *_):
        return True

    SetSelection = SetBase = SetSnapToTicks = _none

    def _views(self, label=None, unit=None):
        k = self._field("number", label, value=self._value, problem=getattr(self, "_wrong", None))
        if unit:
            k["units"] = [{"label": cut(unit, 20), "scale": 1}]
        return [k]

    def _input(self, part, kind, value):
        if value is None:
            return
        self._wrong = None if self._min_ <= value <= self._max_ else f"From {self._min_:g} to {self._max_:g}"
        self._value = self._fit(value)
        self._command(self._event, self._value, NotifyEvent)
        self._command("TEXT", str(self._value))


class SpinCtrlDouble(SpinCtrl):
    _args = ("id", "value", "pos", "size", "style", "min", "max", "initial", "inc", "name")
    _whole = False
    _event = "SPINCTRLDOUBLE"


class SpinButton(SpinCtrl):
    _args = ("id", "pos", "size", "style", "name")
    _event = "SPIN"


class Slider(_Field):
    _args = ("id", "value", "minValue", "maxValue", "pos", "size", "style", "validator", "name")
    _units = True

    def _made(self, value=0, minValue=0, maxValue=100, **k):
        super()._made(**k)
        self._value, self._min_, self._max_ = value, minValue, maxValue

    def GetValue(self):
        return self._value

    def SetValue(self, x):
        self._value = max(self._min_, min(self._max_, int(x)))
        changed()

    def GetMin(self):
        return self._min_

    def GetMax(self):
        return self._max_

    def SetMin(self, a):
        self._min_ = a

    def SetMax(self, b):
        self._max_ = b

    def SetRange(self, a, b):
        self._min_, self._max_ = a, b
        changed()

    def GetRange(self):
        return self._min_, self._max_

    def _none(self, *_):
        return 1

    SetTickFreq = SetPageSize = SetLineSize = GetPageSize = GetLineSize = SetThumbLength = SetTick = ClearTicks = _none

    def _views(self, label=None, unit=None):
        return [self._field("slider", label, value=self._value, **{"from": self._min_, "to": max(self._max_, self._min_ + 1)}, unit=unit)]

    def _input(self, part, kind, value):
        self.SetValue(round(value))
        self._command("SCROLL_THUMBTRACK" if kind == "change" else "SCROLL_CHANGED", self._value)
        self._command("SCROLL", self._value)
        self._command("SLIDER", self._value)


class Gauge(Control):
    _args = ("id", "range", "pos", "size", "style", "validator", "name")
    _kind = "gauge"

    def _made(self, range=100, **k):
        super()._made(**k)
        self._range, self._value = range, 0

    def GetValue(self):
        return self._value

    def SetValue(self, x):
        self._value = x
        changed()

    def GetRange(self):
        return self._range

    def SetRange(self, r):
        self._range = r
        changed()

    def Pulse(self):
        self._value = None
        changed()

    def _views(self, label=None, unit=None):
        return [view("progress", label=label or "Progress") | {"value": None if self._value is None else self._value / max(1, self._range)}]


# ---- Pickers


class _Picker(_Field):
    _event, _button = "", "Browse…"

    def _made(self, path="", message="", wildcard="*.*", **k):
        super()._made(**k)
        self._path, self._message, self._wild = path, message, wildcard

    def GetPath(self):
        return self._path

    def SetPath(self, p):
        self._path = p
        changed()

    def GetTextCtrl(self):
        return None

    def SetInitialDirectory(self, _):
        pass

    def _views(self, label=None, unit=None):
        field = self._field("entry", label, value=self._path[:4000])
        return [view("bar", items=[field, view("button", id=self._part("browse"), label=self._button, disabled=not self.IsEnabled() or None)])]

    def _input(self, part, kind, value):
        if part == "browse":
            from ._dialogs import DirDialog, FileDialog

            d = FileDialog(self, self._message, wildcard=self._wild, style=v.FD_SAVE if self._style & v.FLP_SAVE else v.FD_OPEN) if self._event.startswith("FILE") else DirDialog(self, self._message)
            if d.ShowModal() != v.ID_OK:
                return
            self._path = d.GetPath()
        elif kind == "change":
            self._path = value
        else:
            return
        self._command(self._event, self._path)


class FilePickerCtrl(_Picker):
    _args = ("id", "path", "message", "wildcard", "pos", "size", "style", "validator", "name")
    _event = "FILEPICKER_CHANGED"


class DirPickerCtrl(_Picker):
    _args = ("id", "path", "message", "pos", "size", "style", "validator", "name")
    _event = "DIRPICKER_CHANGED"


class ColourPickerCtrl(_Field):
    _args = ("id", "colour", "pos", "size", "style", "validator", "name")

    def _made(self, colour="black", **k):
        super()._made(**k)
        self._colour = Colour(colour)

    def GetColour(self):
        return self._colour

    def SetColour(self, c):
        self._colour = Colour(c)
        changed()

    def _views(self, label=None, unit=None):
        return [self._field("entry", label, value=self._typed if getattr(self, "_typed", None) else self._colour.GetAsString().lower())]

    def _input(self, part, kind, value):
        c = Colour(value)
        self._typed = None if c.IsOk() else value
        if c.IsOk() and len(value) in (4, 7) and kind == "change":
            self._colour = c
            self._command("COLOURPICKER_CHANGED", value)


ColourSelect = ColourPickerCtrl


# ---- Lists with columns


class ListItem(Object):
    def __init__(self, item=None):
        self.id, self.col, self.text, self.data, self.state, self.width, self.align, self.mask = 0, 0, "", 0, 0, 80, 0, 0
        self.fg = self.bg = self.font = None
        self.image = -1

    def _get_set(name):
        return (lambda self: getattr(self, name)), (lambda self, x: setattr(self, name, x))

    GetId, SetId = _get_set("id")
    GetColumn, SetColumn = _get_set("col")
    GetText, SetText = _get_set("text")
    GetData, SetData = _get_set("data")
    GetState, SetState = _get_set("state")
    GetWidth, SetWidth = _get_set("width")
    GetAlign, SetAlign = _get_set("align")
    GetMask, SetMask = _get_set("mask")
    GetImage, SetImage = _get_set("image")
    GetFont, SetFont = _get_set("font")
    GetTextColour, SetTextColour = _get_set("fg")
    GetBackgroundColour, SetBackgroundColour = _get_set("bg")

    def Clear(self):
        self.__init__()


class _Row:
    __slots__ = ("cells", "data", "picked", "checked", "fg", "bg")

    def __init__(self, n):
        self.cells, self.data, self.picked, self.checked, self.fg, self.bg = [""] * n, 0, False, False, None, None


class ListCtrl(Control):
    _args = ("id", "pos", "size", "style", "validator", "name")
    _kind = "list"

    def _usual(self):
        return v.LC_ICON

    def _made(self, **k):
        super()._made(**k)
        self._cols, self._rows, self._checks, self._count = [], [], False, 0

    # Columns

    def InsertColumn(self, col, heading, format=0, width=-1):
        if isinstance(heading, ListItem):
            heading, format, width = heading.text, heading.align, heading.width
        col = min(col, len(self._cols))
        self._cols.insert(col, [str(heading), format, width])
        for r in self._rows:
            r.cells.insert(col, "")
        changed()
        return col

    def AppendColumn(self, heading, format=0, width=-1):
        return self.InsertColumn(len(self._cols), heading, format, width)

    def SetColumns(self, _):
        pass

    def GetColumnCount(self):
        return len(self._cols)

    def GetColumn(self, col):
        i = ListItem()
        i.text, i.align, i.width = self._cols[col]
        i.col = col
        return i

    def SetColumn(self, col, item):
        self._cols[col][0] = item.text
        changed()
        return True

    def DeleteColumn(self, col):
        del self._cols[col]
        for r in self._rows:
            del r.cells[col : col + 1]
        return True

    def DeleteAllColumns(self):
        self._cols = []
        for r in self._rows:
            r.cells = []
        return True

    def GetColumnWidth(self, col):
        w = self._cols[col][2]
        return w if w > 0 else 80

    def SetColumnWidth(self, col, width):
        if 0 <= col < len(self._cols):
            self._cols[col][2] = width
        return True

    # Rows

    def InsertItem(self, index, label="", imageIndex=-1):
        if isinstance(index, ListItem):
            index, label = index.id, index.text
        index = max(0, min(index, len(self._rows)))
        r = _Row(max(1, len(self._cols)))
        r.cells[0] = "" if isinstance(label, int) and not isinstance(label, bool) else str(label)
        self._rows.insert(index, r)
        changed()
        return index

    InsertStringItem = InsertItem

    def Append(self, entry):
        i = self.InsertItem(len(self._rows), str(entry[0]) if len(entry) else "")
        for c, x in enumerate(entry[1:], 1):
            self.SetItem(i, c, str(x))
        return i

    def SetItem(self, index, col=0, label="", imageId=-1):
        if isinstance(index, ListItem):
            index, col, label = index.id, index.col, index.text
        r = self._rows[index]
        while len(r.cells) <= col:
            r.cells.append("")
        r.cells[col] = str(label)
        changed()
        return True

    SetStringItem = SetItem

    def SetItemText(self, index, text):
        self.SetItem(index, 0, text)

    def GetItemText(self, index, col=0):
        if self._style & v.LC_VIRTUAL:
            return str(self.OnGetItemText(index, col))
        c = self._rows[index].cells
        return c[col] if col < len(c) else ""

    def GetItem(self, index, col=0):
        i = ListItem()
        i.id, i.col, i.text, i.data = index, col, self.GetItemText(index, col), self.GetItemData(index)
        i.state = v.LIST_STATE_SELECTED if self.IsSelected(index) else 0
        return i

    def GetItemCount(self):
        return self._count if self._style & v.LC_VIRTUAL else len(self._rows)

    def SetItemCount(self, n):
        self._count = n
        self._rows = [_Row(0) for _ in range(n)]
        changed()

    def OnGetItemText(self, item, col):
        return ""

    def DeleteItem(self, index):
        del self._rows[index]
        changed()
        return True

    def DeleteAllItems(self):
        self._rows, self._count = [], 0
        changed()
        return True

    def ClearAll(self):
        self.DeleteAllItems()
        self._cols = []

    def GetItemData(self, index):
        return self._rows[index].data

    def SetItemData(self, index, d):
        self._rows[index].data = d
        return True

    def FindItem(self, start, what, partial=False):
        for i in range(max(0, start), len(self._rows)):
            r = self._rows[i]
            if (r.data == what) if isinstance(what, int) else (r.cells[0].startswith(what) if partial else r.cells[0] == what):
                return i
        return -1

    def SortItems(self, compare):
        from functools import cmp_to_key

        self._rows.sort(key=cmp_to_key(lambda a, b: compare(a.data, b.data)))
        changed()
        return True

    # What is picked, and what is checked

    def Select(self, index, on=1):
        rows = self._rows if index == -1 else self._rows[index : index + 1]
        if on and self._style & v.LC_SINGLE_SEL:
            for r in self._rows:
                r.picked = False
        for r in rows:
            r.picked = bool(on)
        changed()

    def SetItemState(self, index, state, mask):
        if mask & v.LIST_STATE_SELECTED:
            self.Select(index, bool(state & v.LIST_STATE_SELECTED))
        return True

    def GetItemState(self, index, mask):
        return v.LIST_STATE_SELECTED & mask if self.IsSelected(index) else 0

    def IsSelected(self, index):
        return self._rows[index].picked

    def GetFirstSelected(self, *_):
        return self.GetNextSelected(-1)

    def GetNextSelected(self, after):
        return next((i for i in range(after + 1, len(self._rows)) if self._rows[i].picked), -1)

    def GetNextItem(self, item, geometry=1, state=0):
        if state & v.LIST_STATE_SELECTED:
            return self.GetNextSelected(item)
        return item + 1 if item + 1 < len(self._rows) else -1

    def GetSelectedItemCount(self):
        return sum(r.picked for r in self._rows)

    def GetFocusedItem(self):
        return self.GetNextSelected(-1)

    def EnableCheckBoxes(self, on=True):
        self._checks = on
        return True

    def HasCheckBoxes(self):
        return self._checks

    def IsItemChecked(self, index):
        return self._rows[index].checked

    IsChecked = IsItemChecked

    def CheckItem(self, index, on=True):
        self._rows[index].checked = bool(on)
        self._command("LIST_ITEM_CHECKED" if on else "LIST_ITEM_UNCHECKED", index, ListEvent)
        changed()

    def ToggleItem(self, index):
        self.CheckItem(index, not self._rows[index].checked)

    # What it looks like

    def SetItemTextColour(self, index, c):
        self._rows[index].fg = Colour(c)

    def GetItemTextColour(self, index):
        return self._rows[index].fg or v.BLACK

    def SetItemBackgroundColour(self, index, c):
        self._rows[index].bg = Colour(c)

    def GetItemBackgroundColour(self, index):
        return self._rows[index].bg or v.WHITE

    def _none(self, *_, **__):
        return True

    EnsureVisible = Focus = SetItemFont = SetItemImage = SetItemColumnImage = SetImageList = AssignImageList = SetTextColour = SetSingleStyle = SetColumnImage = ClearColumnImage = Arrange = _none
    RefreshItem = RefreshItems = SetColumnsOrder = SetAlternateRowColour = EnableAlternateRowColours = SetItemPtrData = SetItemPosition = ShowSortIndicator = RemoveSortIndicator = setResizeColumn = resizeColumn = _none

    def GetItemRect(self, *_):
        return Rect(0, 0, 100, 20)

    def GetTopItem(self):
        return 0

    def GetCountPerPage(self):
        return len(self._rows)

    def HitTest(self, _):
        return -1, 0

    ROWS = 2000

    def _views(self, label=None, unit=None):
        n = self.GetItemCount()
        cols = len(self._cols) or 1
        most = min(n, self.ROWS, 19_000 // cols)
        heads = [{"label": "" if self._style & v.LC_NO_HEADER else cut(c[0], 200), **({"align": ("start", "end", "center")[c[1]]} if c[1] else {})} for c in self._cols] or [{"label": ""}]
        if self._checks:
            heads.insert(0, {"label": ""})
        rows = []
        for i in range(most):
            r = self._rows[i]
            t = v.tone(r.fg)
            cells = [cut(self.GetItemText(i, c), 1000) for c in range(cols)]
            if t:
                cells = [{"value": c, "tone": t} for c in cells]
            if self._checks:
                cells.insert(0, {"view": view("switch", id=self._part(f"check{i}"), label=cut(self.GetItemText(i, 0), 200) or "Row", value=r.checked)})
            rows.append({"cells": cells, **({"picked": True} if r.picked else {})})
        out = [view("table", id=self._part(), label=label or self._tip or "List", columns=heads, rows=rows)]
        if n > most:
            out.append(view("text", text=f"The first {most:,} of {n:,} rows are shown.", tone="note"))
        return [view("group", title=label, items=out)] if label else out

    def _input(self, part, kind, value):
        if part:
            i = int(part[5:])
            self._rows[i].checked = bool(value)
            self._command("LIST_ITEM_CHECKED" if value else "LIST_ITEM_UNCHECKED", i, ListEvent)
            return
        i = value
        if not isinstance(i, int) or not 0 <= i < len(self._rows):
            return
        if kind == "done":
            self._command("LIST_ITEM_ACTIVATED", i, ListEvent)
            return
        # (A press on another one lets the last one go; where several can be picked, each press adds or takes one)
        r = self._rows[i]
        if self._style & v.LC_SINGLE_SEL:
            if r.picked:
                return
            for j, x in enumerate(self._rows):
                if x.picked:
                    x.picked = False
                    self._command("LIST_ITEM_DESELECTED", j, ListEvent)
        if i < len(self._rows):
            r = self._rows[i]
            r.picked = not r.picked
            self._command("LIST_ITEM_SELECTED" if r.picked else "LIST_ITEM_DESELECTED", i, ListEvent)
        if self._gone:
            return
        self._command("LIST_ITEM_FOCUSED", i, ListEvent)


ListView = ListCtrl
UltimateListCtrl = ListCtrl


class ImageList(Object):
    def __init__(self, *_, **__):
        self.n = 0

    def Add(self, *_):
        self.n += 1
        return self.n - 1

    AddIcon = AddWithColourMask = Add

    def GetImageCount(self):
        return self.n

    def RemoveAll(self):
        self.n = 0


# ---- A tree


class TreeItemId:
    def __init__(self, text="", up=None):
        self.text, self.up, self.items, self.open, self.data, self.bold, self.fg, self.checked = text, up, [], False, None, False, None, False

    def IsOk(self):
        return self is not _NO_ITEM

    __bool__ = IsOk


_NO_ITEM = TreeItemId()


class TreeCtrl(Control):
    _args = ("id", "pos", "size", "style", "validator", "name")
    _kind = "list"

    def _usual(self):
        return v.TR_DEFAULT_STYLE

    def _made(self, **k):
        super()._made(**k)
        self._root, self._picked = _NO_ITEM, []

    def AddRoot(self, text, *_, **k):
        self._root = TreeItemId(str(text))
        self._root.open = True
        changed()
        return self._root

    def AppendItem(self, up, text, *a, **k):
        return self.InsertItem(up, len(up.items), text, *a, **k)

    def PrependItem(self, up, text, *a, **k):
        return self.InsertItem(up, 0, text)

    def InsertItem(self, up, before, text, image=-1, selImage=-1, data=None):
        i = TreeItemId(str(text), up)
        i.data = data
        up.items.insert(before if isinstance(before, int) else up.items.index(before) + 1, i)
        changed()
        return i

    def GetRootItem(self):
        return self._root

    def GetItemParent(self, i):
        return i.up or _NO_ITEM

    def GetItemText(self, i, _=0):
        return i.text

    def SetItemText(self, i, t, _=0):
        i.text = str(t)
        changed()

    def GetItemData(self, i):
        return i.data

    def SetItemData(self, i, d):
        i.data = d

    GetPyData, SetPyData = GetItemData, SetItemData

    def SetItemTextColour(self, i, c):
        i.fg = Colour(c)

    def SetItemBold(self, i, b=True):
        i.bold = b

    def GetFirstChild(self, i):
        return (i.items[0] if i.items else _NO_ITEM), 0

    def GetNextChild(self, i, cookie):
        return (i.items[cookie + 1] if cookie + 1 < len(i.items) else _NO_ITEM), cookie + 1

    def GetLastChild(self, i):
        return i.items[-1] if i.items else _NO_ITEM

    def GetNextSibling(self, i):
        s = i.up.items if i.up else [i]
        at = s.index(i) + 1
        return s[at] if at < len(s) else _NO_ITEM

    def GetPrevSibling(self, i):
        s = i.up.items if i.up else [i]
        at = s.index(i) - 1
        return s[at] if at >= 0 else _NO_ITEM

    def ItemHasChildren(self, i):
        return bool(i.items)

    def SetItemHasChildren(self, *_):
        pass

    def GetChildrenCount(self, i, recursively=True):
        return len(i.items) + (sum(self.GetChildrenCount(c) for c in i.items) if recursively else 0)

    def GetCount(self):
        return self.GetChildrenCount(self._root) + 1 if self._root else 0

    def Delete(self, i):
        if i.up:
            i.up.items.remove(i)
        elif i is self._root:
            self._root = _NO_ITEM
        self._picked = [p for p in self._picked if p is not i]
        changed()

    def DeleteChildren(self, i):
        i.items = []
        changed()

    def DeleteAllItems(self):
        self._root, self._picked = _NO_ITEM, []
        changed()

    def Expand(self, i):
        i.open = True
        changed()

    def Collapse(self, i):
        i.open = False
        changed()

    def Toggle(self, i):
        i.open = not i.open
        changed()

    def _every(self, i=None):
        i = i or self._root
        if i:
            yield i
            for c in i.items:
                yield from self._every(c)

    def ExpandAll(self):
        for i in self._every():
            i.open = True
        changed()

    def ExpandAllChildren(self, i):
        for c in self._every(i):
            c.open = True
        changed()

    def CollapseAll(self):
        for i in self._every():
            i.open = False
        changed()

    def IsExpanded(self, i):
        return i.open

    def GetSelection(self):
        return self._picked[0] if self._picked else _NO_ITEM

    GetFocusedItem = GetSelection

    def GetSelections(self):
        return list(self._picked)

    def IsSelected(self, i):
        return i in self._picked

    def SelectItem(self, i, select=True):
        old = self.GetSelection()
        self._picked = [i] if select else [p for p in self._picked if p is not i]
        self._command("TREE_SEL_CHANGED", i, TreeEvent, _old=old)
        changed()

    def UnselectAll(self):
        self._picked = []

    Unselect = UnselectAll

    def _none(self, *_, **__):
        return True

    EnsureVisible = ScrollTo = SetImageList = AssignImageList = SetItemImage = SetItemFont = SetItemBackgroundColour = SortChildren = EditLabel = SetFocusedItem = _none

    def HitTest(self, _):
        return _NO_ITEM, 0

    def _views(self, label=None, unit=None):
        self._seen = []
        rows = []

        def walk(i, depth):
            if len(rows) >= 2000:
                return
            at = len(self._seen)
            self._seen.append(i)
            sign = ("▾ " if i.open else "▸ ") if i.items else "   "
            t = v.tone(i.fg)
            text = cut("\u2003" * depth + sign + i.text, 1000)
            rows.append({"cells": [{"value": text, "tone": t} if t else text], **({"picked": True} if i in self._picked else {})})
            assert at == len(rows) - 1
            if i.open:
                for c in i.items:
                    walk(c, depth + 1)

        if self._root:
            for i in self._root.items if self._style & v.TR_HIDE_ROOT else [self._root]:
                walk(i, 0)
        out = [view("table", id=self._part(), label=label or "Tree", columns=[{"label": ""}], rows=rows)]
        return [view("group", title=label, items=out)] if label else out

    def _input(self, part, kind, value):
        if not isinstance(value, int) or value >= len(self._seen):
            return
        i = self._seen[value]
        if kind == "done":
            self._command("TREE_ITEM_ACTIVATED", i, TreeEvent)
            return
        # (A press on one that has others in it opens it, and once it's picked, closes it)
        if i.items and (not i.open or i in self._picked):
            i.open = not i.open
            self._command("TREE_ITEM_EXPANDED" if i.open else "TREE_ITEM_COLLAPSED", i, TreeEvent)
        if i not in self._picked:
            self.SelectItem(i)


GenericTreeCtrl = CustomTreeCtrl = TreeCtrl


# ---- Windows with others in them


class Notebook(Panel):
    _event = "NOTEBOOK"
    _kind = "box"

    def _made(self, **k):
        super()._made(**k)
        self._pages, self._names, self._at = [], [], -1

    def AddPage(self, page, text="", select=False, imageId=-1):
        return self.InsertPage(len(self._pages), page, text, select)

    def InsertPage(self, index, page, text="", select=False, imageId=-1):
        self._pages.insert(index, page)
        self._names.insert(index, str(text))
        if self._at < 0:
            self._at = 0
        elif index <= self._at and not select:
            self._at += 1
        if select:
            self.SetSelection(index)
        changed()
        return True

    def RemovePage(self, i):
        page = self._pages.pop(i)
        self._names.pop(i)
        self._at = min(self._at, len(self._pages) - 1) if self._at <= i else self._at - 1
        changed()
        return page

    def DeletePage(self, i):
        self.RemovePage(i).Destroy()
        return True

    def DeleteAllPages(self):
        while self._pages:
            self.DeletePage(0)
        return True

    def GetPageCount(self):
        return len(self._pages)

    def GetPage(self, i):
        return self._pages[i]

    def GetCurrentPage(self):
        return self._pages[self._at] if self._at >= 0 else None

    def FindPage(self, page):
        return self._pages.index(page) if page in self._pages else -1

    def GetPageText(self, i):
        return self._names[i]

    def SetPageText(self, i, t):
        self._names[i] = str(t)
        changed()
        return True

    def GetSelection(self):
        return self._at

    def ChangeSelection(self, i):
        was, self._at = self._at, i
        changed()
        return was

    def SetSelection(self, i):
        was = self._at
        if i == was or not 0 <= i < len(self._pages):
            return was
        done, e = self._command(self._event + "_PAGE_CHANGING", i, BookCtrlEvent, _old=was)
        if not e.IsAllowed():
            return was
        self._at = i
        self._command(self._event + "_PAGE_CHANGED", i, BookCtrlEvent, _old=was)
        changed()
        return was

    def AdvanceSelection(self, forward=True):
        if self._pages:
            self.SetSelection((self._at + (1 if forward else -1)) % len(self._pages))

    def _none(self, *_, **__):
        return True

    SetPageImage = SetImageList = AssignImageList = SetPageSize = SetPadding = SetTabSize = SetEffect = SetEffects = GetPageImage = SetInternalBorder = SetControlMargin = SetFitToCurrentPage = _none

    def _tabs(self):
        return True

    def _input(self, part, kind, value):
        self.SetSelection(int(value))


class Simplebook(Notebook):
    """Its pages are the plugin's to change."""

    def _tabs(self):
        return False

    def ShowNewPage(self, page):
        self.AddPage(page, "", True)


class Listbook(Notebook):
    _event = "LISTBOOK"


class Choicebook(Notebook):
    _event = "CHOICEBOOK"


class Treebook(Notebook):
    _event = "TREEBOOK"

    def AddSubPage(self, page, text, select=False, imageId=-1):
        return self.AddPage(page, text, select)


class Toolbook(Notebook):
    pass


class SplitterWindow(Panel):
    _args = ("id", "pos", "size", "style", "name")

    def _made(self, **k):
        super()._made(**k)
        self._two, self._beside, self._sash = [], False, 0

    def SplitVertically(self, a, b, sash=0):
        self._two, self._beside, self._sash = [a, b], True, sash
        changed()
        return True

    def SplitHorizontally(self, a, b, sash=0):
        self._two, self._beside, self._sash = [a, b], False, sash
        changed()
        return True

    def Initialize(self, a):
        self._two = [a]

    def Unsplit(self, w=None):
        self._two = [x for x in self._two if x is not (w or self._two[-1])]
        changed()
        return True

    def ReplaceWindow(self, a, b):
        self._two = [b if x is a else x for x in self._two]
        return True

    def IsSplit(self):
        return len(self._two) == 2

    def GetWindow1(self):
        return self._two[0] if self._two else None

    def GetWindow2(self):
        return self._two[1] if len(self._two) > 1 else None

    def GetSplitMode(self):
        return v.VERTICAL if self._beside else v.HORIZONTAL

    def GetSashPosition(self):
        return self._sash

    def SetSashPosition(self, p, redraw=True):
        self._sash = p

    def _none(self, *_):
        return True

    SetMinimumPaneSize = SetSashGravity = SetSashSize = SetSplitMode = UpdateSize = SetSashInvisible = SetBorderSize = _none


class CollapsiblePane(Panel):
    _args = ("id", "label", "pos", "size", "style", "validator", "name")

    def _made(self, label="", **k):
        super()._made(**k)
        self._label, self._open = str(label), False
        self._pane = Panel(self)

    def GetPane(self):
        return self._pane

    def Collapse(self, collapse=True):
        self._open = not collapse
        changed()

    def Expand(self):
        self.Collapse(False)

    def IsCollapsed(self):
        return not self._open

    def IsExpanded(self):
        return self._open

    def _input(self, part, kind, value):
        self._open = not self._open
        self._command("COLLAPSIBLEPANE_CHANGED", self._open, CollapsiblePaneEvent)


class CollapsiblePaneEvent(CommandEvent):
    def GetCollapsed(self):
        return not self._value


GenericCollapsiblePane = PyCollapsiblePane = CollapsiblePane


# ---- Menus and toolbars


class MenuItem(Object):
    def __init__(self, parentMenu=None, id=v.ID_ANY, text="", helpString="", kind=0, subMenu=None):
        from ._events import NewId

        self.menu, self.id, self.text, self.help, self.kind, self.sub = parentMenu, NewId() if id == v.ID_ANY else int(id), str(text) or STOCK.get(int(id), ""), helpString, kind, subMenu
        self.on, self.enabled = False, True

    def GetId(self):
        return self.id

    def GetItemLabel(self):
        return self.text

    def GetItemLabelText(self):
        return clean(self.text)

    def SetItemLabel(self, t):
        self.text = t

    GetText, SetText = GetItemLabel, SetItemLabel

    def GetHelp(self):
        return self.help

    def IsChecked(self):
        return self.on

    def Check(self, on=True):
        self.on = on

    def Enable(self, on=True):
        self.enabled = on

    def IsEnabled(self):
        return self.enabled

    def IsCheckable(self):
        return self.kind in (1, 2)

    def IsSeparator(self):
        return self.kind == -1

    def GetSubMenu(self):
        return self.sub

    def GetMenu(self):
        return self.menu

    def GetKind(self):
        return self.kind

    def SetBitmap(self, *_):
        pass

    SetFont = SetTextColour = SetBackgroundColour = SetHelp = SetBitmap


class Menu(Window):
    _kind = None

    def __init__(self, title="", style=0):
        super().__init__()
        self.title, self.items = title if isinstance(title, str) else "", []

    def Append(self, id=v.ID_ANY, item="", helpString="", kind=0, subMenu=None):
        i = id if isinstance(id, MenuItem) else MenuItem(self, id, item, helpString, kind if isinstance(kind, int) else 0, subMenu if subMenu is not None else kind if isinstance(kind, Menu) else None)
        i.menu = self
        self.items.append(i)
        return i

    AppendItem = Append

    def Insert(self, pos, *a, **k):
        i = self.Append(*a, **k)
        self.items.insert(pos, self.items.pop())
        return i

    def AppendCheckItem(self, id, item, help=""):
        return self.Append(id, item, help, 1)

    def AppendRadioItem(self, id, item, help=""):
        return self.Append(id, item, help, 2)

    def AppendSeparator(self):
        return self.Append(v.ID_ANY, "", "", -1)

    def AppendSubMenu(self, menu, text, help=""):
        return self.Append(v.ID_ANY, text, help, 0, menu)

    def FindItemById(self, id_):
        return next((i for i in self._every() if i.id == id_), None)

    def FindItem(self, what):
        return next((i.id for i in self._every() if clean(i.text) == clean(what)), v.NOT_FOUND) if isinstance(what, str) else (self.FindItemById(what), self)

    def _every(self):
        for i in self.items:
            yield i
            if i.sub:
                yield from i.sub._every()

    def GetMenuItems(self):
        return list(self.items)

    def GetMenuItemCount(self):
        return len(self.items)

    def Enable(self, id_, on=True):
        self.FindItemById(id_).enabled = on

    def Check(self, id_, on=True):
        self.FindItemById(id_).on = on

    def IsChecked(self, id_):
        return self.FindItemById(id_).on

    def IsEnabled(self, id_=None):
        return self.FindItemById(id_).enabled if id_ is not None else True

    def SetLabel(self, id_, t):
        self.FindItemById(id_).text = t

    def Remove(self, i):
        i = i if isinstance(i, MenuItem) else self.FindItemById(i)
        self.items.remove(i)
        return i

    Delete = DestroyItem = Remove

    def GetTitle(self):
        return self.title

    def SetTitle(self, t):
        self.title = t


class MenuBar(Window):
    _kind = None

    def __init__(self, *_, **__):
        super().__init__()
        self.menus = []

    def Append(self, menu, title):
        self.menus.append([menu, title])
        return True

    def GetMenus(self):
        return [tuple(m) for m in self.menus]

    def GetMenuCount(self):
        return len(self.menus)

    def GetMenu(self, i):
        return self.menus[i][0]

    def FindItemById(self, id_):
        return next((i for m, _ in self.menus if (i := m.FindItemById(id_))), None)

    def Enable(self, id_=True, on=True):
        i = self.FindItemById(id_)
        if i:
            i.enabled = on

    def Check(self, id_, on=True):
        self.FindItemById(id_).on = on

    def EnableTop(self, *_):
        pass


class ToolBar(Panel):
    """Its tools are buttons."""

    def _made(self, **k):
        super()._made(**k)
        self._tools = []

    def AddTool(self, toolId, label="", bitmap=None, shortHelp="", kind=0, *_, **k):
        b = (ToggleButton if kind == 1 else Button)(self, toolId, label or shortHelp)
        b.SetToolTip(shortHelp or None)
        b._press = lambda: (setattr(b, "_pressed", not b._pressed) if b._pressed is not None else None, b._command("MENU", bool(b._pressed)))
        self._tools.append(b)
        return b

    def AddCheckTool(self, toolId, label, *_, shortHelp="", **__):
        return self.AddTool(toolId, label, None, shortHelp, 1)

    AddSimpleTool = AddLabelTool = AddTool

    def AddControl(self, c, label=""):
        self._tools.append(c)
        return c

    def EnableTool(self, id_, on):
        for t in self._tools:
            if t._id == id_:
                t.Enable(on)

    def ToggleTool(self, id_, on):
        for t in self._tools:
            if t._id == id_:
                t.SetValue(on)

    def GetToolState(self, id_):
        return any(t._id == id_ and t._pressed for t in self._tools)

    def _none(self, *_, **__):
        return True

    AddSeparator = AddStretchableSpace = Realize = SetToolBitmapSize = SetToolPacking = SetToolSeparation = SetToolShortHelp = SetToolNormalBitmap = _none


class InfoBar(Panel):
    """A line of news in a window."""

    def _made(self, **k):
        super()._made(**k)
        self._said, self._how, self._shown = "", 0, False

    def ShowMessage(self, msg, flags=v.ICON_INFORMATION):
        self._said, self._how = msg, flags
        self.Show()

    def Dismiss(self):
        self.Hide()

    def AddButton(self, *_):
        pass


def point(p):
    return Point(*p)
