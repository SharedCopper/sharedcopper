# SPDX-License-Identifier: AGPL-3.0-or-later
#
# wxPython's own dialogs: messages, questions, files, progress. A file to open is one that the person chooses in the
# browser, and a file to save is in their downloads once the plugin wrote it.

import json
import os
import time

import _box as box
import _sharedcopper

from . import _values as v
from ._controls import Button, CheckBox, CheckListBox, Gauge, ListBox, StaticText, TextCtrl
from ._events import CommandEvent, Object, changed, kinds, loop
from ._windows import BoxSizer, Dialog

FILES = "/home/python"
# Files that the plugin asked a name for: they go to the person once they are written
saves = {}


class MessageDialog(Dialog):
    def __init__(self, parent=None, message="", caption="Message", style=v.OK | v.CENTRE, pos=None):
        super().__init__(parent, title=caption or "Message", size=(440, -1))
        self._message, self._more, self._flags, self._names, self._made_ = str(message), "", style, {}, False

    def SetMessage(self, m):
        self._message = str(m)

    def GetMessage(self):
        return self._message

    def SetExtendedMessage(self, m):
        self._more = str(m)

    def GetExtendedMessage(self):
        return self._more

    def SetOKLabel(self, s):
        return self._labels(OK=s)

    def SetOKCancelLabels(self, a, b):
        return self._labels(OK=a, CANCEL=b)

    def SetYesNoLabels(self, a, b):
        return self._labels(YES=a, NO=b)

    def SetYesNoCancelLabels(self, a, b, c):
        return self._labels(YES=a, NO=b, CANCEL=c)

    def SetHelpLabel(self, a):
        return self._labels(HELP=a)

    def _labels(self, **k):
        for n, s in k.items():
            self._names[getattr(v, f"ID_{n}")] = s if isinstance(s, str) else None
        return True

    def _body(self, sizer):
        t = StaticText(self, label=self._message.replace("&", "&&"))
        if self._flags & v.ICON_ERROR:
            t.SetForegroundColour("red")
        sizer.Add(t)
        if self._more:
            sizer.Add(StaticText(self, label=self._more.replace("&", "&&")))

    def ShowModal(self):
        if not self._made_:
            self._made_ = True
            s = BoxSizer(v.VERTICAL)
            self._body(s)
            style = self._flags
            if not style & (v.OK | v.YES_NO):
                style |= v.OK
            buttons = self.CreateStdDialogButtonSizer(style & (v.OK | v.CANCEL | v.YES_NO | v.HELP | v.NO_DEFAULT))
            for i in buttons.items:
                if self._names.get(i.window._id):
                    i.window._label = self._names[i.window._id]
            s.Add(buttons)
            self.SetSizer(s)
            # (Yes and No, without Cancel: closing it is No)
            for w in self._children:
                if w._kind == "button":
                    w._press = lambda i=w._id: self.EndModal(i)
        return super().ShowModal()

    def _closes(self):
        ids = [w._id for w in self._children if w._kind == "button"]
        self.EndModal(next((i for i in (v.ID_CANCEL, v.ID_NO) if i in ids), v.ID_CANCEL if self._flags & v.YES_NO else v.ID_OK))


GenericMessageDialog = MessageDialog


class RichMessageDialog(MessageDialog):
    _check = None
    _asks, _on, _detail = "", False, ""

    def ShowCheckBox(self, text, checked=False):
        self._asks, self._on = text, checked

    def IsCheckBoxChecked(self):
        return self._check.GetValue() if self._check else self._on

    def ShowDetailedText(self, t):
        self._detail = t

    def _body(self, sizer):
        super()._body(sizer)
        if self._detail:
            sizer.Add(StaticText(self, label=self._detail.replace("&", "&&")))
        if self._asks:
            self._check = CheckBox(self, label=self._asks)
            self._check.SetValue(self._on)
            sizer.Add(self._check)


def MessageBox(message, caption="Message", style=v.OK | v.CENTRE, parent=None, x=-1, y=-1):
    d = MessageDialog(parent, message, caption, style)
    try:
        return {v.ID_OK: v.OK, v.ID_YES: v.YES, v.ID_NO: v.NO, v.ID_HELP: v.HELP}.get(d.ShowModal(), v.CANCEL)
    finally:
        d.Destroy()


class TextEntryDialog(Dialog):
    def __init__(self, parent=None, message="", caption="Enter Text", value="", style=v.TextEntryDialogStyle, pos=None):
        super().__init__(parent, title=caption or "Enter Text", size=(440, -1))
        self._text = TextCtrl(self, value=value, style=style & (v.TE_MULTILINE | v.TE_PASSWORD))
        s = BoxSizer(v.VERTICAL)
        s.Add(StaticText(self, label=message))
        s.Add(self._text)
        s.Add(self.CreateStdDialogButtonSizer(v.OK | v.CANCEL))
        self.SetSizer(s)
        self._text.SetFocus()

    def GetValue(self):
        return self._text.GetValue()

    def SetValue(self, s):
        self._text.ChangeValue(s)

    def SetMaxLength(self, _):
        pass


PasswordEntryDialog = TextEntryDialog


class NumberEntryDialog(TextEntryDialog):
    def __init__(self, parent, message, prompt, caption, value, min, max, pos=None):
        super().__init__(parent, f"{message}\n{prompt}".strip(), caption, str(value))

    def GetValue(self):
        try:
            return int(super().GetValue())
        except ValueError:
            return -1


def GetTextFromUser(message, caption="Enter Text", default_value="", parent=None, *_):
    d = TextEntryDialog(parent, message, caption, default_value)
    try:
        return d.GetValue() if d.ShowModal() == v.ID_OK else ""
    finally:
        d.Destroy()


def GetNumberFromUser(message, prompt, caption, value, min=0, max=100, parent=None, *_):
    d = NumberEntryDialog(parent, message, prompt, caption, value, min, max)
    try:
        n = d.GetValue() if d.ShowModal() == v.ID_OK else -1
        return n if min <= n <= max else -1
    finally:
        d.Destroy()


class SingleChoiceDialog(Dialog):
    _list = ListBox

    def __init__(self, parent=None, message="", caption="", choices=(), style=v.CHOICEDLG_STYLE, pos=None):
        super().__init__(parent, title=caption or "Choose", size=(440, 420))
        self._box = self._list(self, choices=list(choices))
        s = BoxSizer(v.VERTICAL)
        s.Add(StaticText(self, label=message))
        s.Add(self._box)
        s.Add(self.CreateStdDialogButtonSizer(v.OK | v.CANCEL))
        self.SetSizer(s)
        if self._list is ListBox and choices:
            self._box.SetSelection(0)
        self._box.Bind(_dclick, lambda _: self.EndModal(v.ID_OK))

    def GetSelection(self):
        return self._box.GetSelection()

    def GetStringSelection(self):
        return self._box.GetStringSelection()

    def SetSelection(self, i):
        self._box.SetSelection(i)


class MultiChoiceDialog(SingleChoiceDialog):
    _list = CheckListBox

    def GetSelections(self):
        return list(self._box.GetCheckedItems())

    def SetSelections(self, items):
        self._box.SetCheckedItems(items)


class _DClick:
    evtType = [kinds["LISTBOX_DCLICK"]]


_dclick = _DClick()


def GetSingleChoice(message, caption, choices, *_, **__):
    d = SingleChoiceDialog(None, message, caption, choices)
    try:
        return d.GetStringSelection() if d.ShowModal() == v.ID_OK else ""
    finally:
        d.Destroy()


# ---- Files


def endings(wildcard):
    """What a wildcard ("Boards (*.kicad_pcb;*.brd)|*.kicad_pcb;*.brd|All|*.*") lets one choose; empty: anything."""
    parts = wildcard.split("|")
    out = []
    for p in (parts[1::2] if len(parts) > 1 else parts):
        for one in p.split(";"):
            end = one.strip().lstrip("*")
            if not end.startswith(".") or "*" in end or "?" in end:
                return []
            out.append(end)
    return out


class FileDialog(Dialog):
    def __init__(self, parent=None, message="Choose a file", defaultDir="", defaultFile="", wildcard="*.*", style=v.FD_OPEN, pos=None, size=None, name=""):
        super().__init__(parent, title=message or "Choose a File", size=(440, -1))
        self._wild, self._dir, self._file, self._flags, self._paths = wildcard, defaultDir, defaultFile, style, []

    def ShowModal(self):
        if self._flags & v.FD_SAVE:
            return self._ask_name()
        # (The browser lets a page open files only right after a press; else there's a button to press)
        answer = self._open()
        if answer == "press":
            s = BoxSizer(v.VERTICAL)
            s.Add(StaticText(self, label=self._label))
            row = BoxSizer(v.HORIZONTAL)
            cancel, choose = Button(self, v.ID_CANCEL), Button(self, label="Choose File…")
            choose.SetDefault()

            def chosen():
                if self._open() == "ok":
                    self.EndModal(v.ID_OK)

            choose._press = chosen
            row.Add(cancel)
            row.Add(choose)
            s.Add(row)
            self.SetSizer(s)
            return super().ShowModal()
        return v.ID_OK if answer == "ok" else v.ID_CANCEL

    def _open(self):
        got = box.wait(_sharedcopper.open(json.dumps(endings(self._wild))))
        said = got.said
        if said:
            return said
        os.makedirs(FILES, exist_ok=True)
        path = os.path.join(FILES, os.path.basename(got.name))
        with open(path, "wb") as f:
            f.write(got.data.to_bytes())
        self._paths = [path]
        box.brought(path)
        return "ok"

    def _ask_name(self):
        self.SetTitle(self._label)
        name = TextCtrl(self, value=os.path.basename(self._file) or "untitled" + next(iter(endings(self._wild)), ""))
        s = BoxSizer(v.VERTICAL)
        row = BoxSizer(v.HORIZONTAL)
        row.Add(StaticText(self, label="File name"))
        row.Add(name)
        s.Add(row)
        note = StaticText(self, label="It goes to your downloads.")
        note.SetForegroundColour("grey")
        s.Add(note)
        s.Add(self._save_row())
        self.SetSizer(s)
        name.SetFocus()
        if super().ShowModal() != v.ID_OK:
            return v.ID_CANCEL
        said = os.path.basename(name.GetValue().strip()) or "untitled"
        ends = endings(self._wild)
        if ends and not os.path.splitext(said)[1]:
            said += ends[0]
        folder = self._dir if os.path.isdir(self._dir) else FILES
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, said)
        self._paths = [path]
        saves[path] = os.stat(path).st_mtime_ns if os.path.exists(path) else None
        return v.ID_OK

    def _save_row(self):
        s = self.CreateStdDialogButtonSizer(v.OK | v.CANCEL)
        s.items[-1].window._label = "Save"
        return s

    def GetPath(self):
        return self._paths[0] if self._paths else ""

    def GetPaths(self):
        return list(self._paths)

    def GetFilename(self):
        return os.path.basename(self.GetPath())

    def GetFilenames(self):
        return [os.path.basename(p) for p in self._paths]

    def GetDirectory(self):
        return os.path.dirname(self.GetPath()) or FILES

    def SetPath(self, p):
        self._dir, self._file = os.path.split(p)

    def SetDirectory(self, d):
        self._dir = d

    def SetFilename(self, f):
        self._file = f

    def SetWildcard(self, w):
        self._wild = w

    def GetWildcard(self):
        return self._wild

    def SetMessage(self, m):
        self._label = m

    def GetFilterIndex(self):
        return 0

    def SetFilterIndex(self, _):
        pass


def FileSelector(message="", default_path="", default_filename="", default_extension="", wildcard="*.*", flags=0, parent=None, *_):
    d = FileDialog(parent, message, default_path, default_filename, wildcard, flags or v.FD_OPEN)
    return d.GetPath() if d.ShowModal() == v.ID_OK else ""


LoadFileSelector = SaveFileSelector = FileSelector


class DirDialog(Dialog):
    """A folder: there is one for the plugin's files, and what is written there is offered to the person."""

    def __init__(self, parent=None, message="", defaultPath="", style=v.DD_DEFAULT_STYLE, pos=None, size=None, name=""):
        super().__init__(parent, title=message or "Choose a Folder", size=(440, -1))
        self._path = defaultPath

    def ShowModal(self):
        if not self._path or not os.path.isdir(self._path):
            self._path = os.path.join(FILES, "output")
            os.makedirs(self._path, exist_ok=True)
        return v.ID_OK

    def GetPath(self):
        return self._path

    def SetPath(self, p):
        self._path = p


def DirSelector(message="", default_path="", *_, **__):
    d = DirDialog(None, message, default_path)
    d.ShowModal()
    return d.GetPath()


def written():
    """Give the person the files that the plugin asked a name for, once they are there."""
    for path, was in list(saves.items()):
        if os.path.exists(path) and os.stat(path).st_mtime_ns != was:
            del saves[path]
            _sharedcopper.save(path)
            box.brought(path)


loop.after.append(written)


# ---- Progress


class ProgressDialog(Dialog):
    def __init__(self, title="", message="", maximum=100, parent=None, style=v.PD_APP_MODAL | v.PD_AUTO_HIDE):
        super().__init__(parent, title=title, size=(440, -1))
        self._max, self._flags, self._cancelled, self._skipped, self._at = maximum, style, False, False, 0
        self._message = StaticText(self, label=message)
        self._gauge = Gauge(self, range=maximum)
        s = BoxSizer(v.VERTICAL)
        s.Add(self._message)
        s.Add(self._gauge)
        if style & v.PD_CAN_ABORT:
            b = self._button = Button(self, v.ID_CANCEL)
            b._press = self._cancel
            row = BoxSizer(v.HORIZONTAL)
            row.Add(b)
            s.Add(row)
        self.SetSizer(s)
        self.Show()
        self._turn(0)

    def Show(self, show=True):
        if self in loop.modal:
            loop.modal.remove(self)
        if show and self._flags & v.PD_APP_MODAL:
            loop.modal.append(self)
        return super().Show(show)

    def Destroy(self):
        if self in loop.modal:
            loop.modal.remove(self)
        return super().Destroy()

    def _cancel(self):
        self._cancelled = True
        self._button.Disable()

    def _closes(self):
        if self._flags & v.PD_CAN_ABORT:
            self._cancel()

    def _turn(self, least=0.05):
        # (The plugin computes between two of these, so this is when its window can answer)
        if time.monotonic() - loop.at < least:
            return
        loop.show()
        while (said := box.wait(_sharedcopper.next(0))) is not None:
            m = json.loads(said)
            if m["window"] == self._key:
                loop.take(m)

    def Update(self, value=0, newmsg=""):
        self._at = value
        self._gauge.SetValue(min(value, self._max))
        if newmsg:
            self._message.SetLabel(newmsg)
        self._turn(0.05 if value < self._max else 0)
        if value >= self._max and self._flags & v.PD_AUTO_HIDE:
            self.Hide()
        return not self._cancelled, False

    def Pulse(self, newmsg=""):
        self._gauge.Pulse()
        if newmsg:
            self._message.SetLabel(newmsg)
        self._turn()
        return not self._cancelled, False

    def Resume(self):
        self._cancelled = False

    def WasCancelled(self):
        return self._cancelled

    def WasSkipped(self):
        return False

    def GetValue(self):
        return self._at

    def GetRange(self):
        return self._max

    def SetRange(self, m):
        self._max = m
        self._gauge.SetRange(m)

    def GetMessage(self):
        return self._message._label


GenericProgressDialog = ProgressDialog


class BusyInfo(Dialog):
    def __init__(self, msg="", parent=None, *_, **__):
        super().__init__(parent, title=str(msg)[:200], size=(360, -1))
        s = BoxSizer(v.VERTICAL)
        g = Gauge(self)
        g._value = None
        s.Add(StaticText(self, label=str(msg)))
        s.Add(g)
        self.SetSizer(s)
        self.Show()
        loop.show()

    def __del__(self):
        if not self._gone:
            self.Destroy()


class ColourData(Object):
    def __init__(self, *_):
        self.colour = v.BLACK

    def GetColour(self):
        return self.colour

    def SetColour(self, c):
        self.colour = v.Colour(c)

    def _none(self, *_):
        pass

    SetChooseFull = SetCustomColour = SetChooseAlpha = _none


class ColourDialog(TextEntryDialog):
    def __init__(self, parent=None, data=None):
        self._colours = data or ColourData()
        super().__init__(parent, "Color, such as #2060c0", "Choose a Color", self._colours.colour.GetAsString().lower())

    def GetColourData(self):
        c = v.Colour(self.GetValue())
        if c.IsOk():
            self._colours.colour = c
        return self._colours


def GetColourFromUser(parent=None, colInit=v.BLACK, *_):
    data = ColourData()
    data.SetColour(colInit)
    d = ColourDialog(parent, data)
    return d.GetColourData().GetColour() if d.ShowModal() == v.ID_OK else v.NullColour


# ---- Menus: a small window with what can be chosen


def popup(window, menu, send=True):
    d = Dialog(window.GetTopLevelParent(), title=menu.title or "Menu", size=(300, -1))
    s = BoxSizer(v.VERTICAL)
    picked = []

    def fill(m, under=""):
        for i in m.items:
            if i.IsSeparator():
                continue
            name = under + i.GetItemLabelText()
            if i.sub:
                fill(i.sub, name + " > ")
                continue
            b = Button(d, i.id, ("✓ " if i.on else "") + name)
            b.Enable(i.enabled)
            b._press = lambda i=i, m=m: (picked.append((i, m)), d.EndModal(i.id))
            s.Add(b)

    fill(menu)
    d.SetSizer(s)
    d.ShowModal()
    d.Destroy()
    if not picked:
        return False if send else v.ID_NONE
    i, m = picked[0]
    if not send:
        return i.id
    choose(window, i, m)
    return True


def choose(window, item, menu):
    """What a menu's item does."""
    if item.IsCheckable():
        item.on = not item.on
    e = CommandEvent(kinds["MENU"], item.id, item.on)
    e.SetEventObject(menu)
    if not menu.ProcessEvent(e):
        window.ProcessEvent(e)
    changed()
