# SPDX-License-Identifier: AGPL-3.0-or-later
#
# wxPython's windows and sizers: what is in what, and in which order. Where things are on the screen is the app's
# (_view.py), so what only places or decorates a window does nothing here.

import enum
import itertools
import sys

import _sharedcopper

from . import _values as v
from ._events import ActivateEvent, CloseEvent, CommandEvent, Event, EvtHandler, MouseEvent, NewId, Object, ShowEvent, SizeEvent, changed, kinds, loop
from ._values import Colour, Font, Point, Rect, Size

_keys = itertools.count(1)

# What there is to look at, or to place: the app does it its own way
_LOOKS = (
    "SetDoubleBuffered SetBackgroundStyle SetCursor SetExtraStyle SetWindowVariant SetThemeEnabled SetCanFocus DisableFocusFromKeyboard AlwaysShowScrollbars SetScrollbar SetScrollPos "
    "SetScrollRate SetScrollbars SetVirtualSize SetupScrolling EnableScrolling ShowScrollbars FitInside AdjustScrollbars ScrollWindow ScrollLines ScrollPages ScrollChildIntoView Scroll "
    "CentreOnParent CenterOnParent CentreOnScreen CenterOnScreen Centre Center Raise Lower Move SetPosition Update PostSizeEvent PostSizeEventToParent SendSizeEvent SendSizeEventToParent "
    "InvalidateBestSize CacheBestSize SetMargins SetMargins_ SetAutoLayout SetCaret DragAcceptFiles SetDropTarget RegisterHotKey UnregisterHotKey SetAcceleratorTable SetHelpText "
    "SetOwnFont_ MoveAfterInTabOrder MoveBeforeInTabOrder WarpPointer SetWindowStyle SetWindowStyleFlag ToggleWindowStyle ClearBackground SetTransparent "
    "SetInitialSize SetSizeHints SetIcon SetIcons RequestUserAttention EnableCloseButton EnableMaximizeButton EnableMinimizeButton Maximize Iconize Restore ShowFullScreen "
    "SetShape SetRepresentedFilename OSXSetModified SetLayoutAdaptationMode SetTmpDefaultItem InheritAttributes SetIndent SetDoubleClickTime EnableVisibleFocus SetLayoutDirection "
    "SetContainingSizer_ PushEventHandler RemoveEventHandler HideWithEffect_ SetClientObject_ UnsetToolTip_ SetBezelWidth SetUseFocusIndicator SetFocusIgnoringChildren LayoutAlgorithm"
).split()


class Window(EvtHandler):
    # The arguments after the parent, in wxPython's order
    _args = ("id", "pos", "size", "style", "name")
    _label = ""
    _top = False
    # What it is among others (_view.py): field, button, text, box, or None (it isn't shown)
    _kind = "box"

    def __init__(self, parent=None, *a, **k):
        self._setup()
        # (Without a parent it is made later, with Create)
        if parent is not None or a or k or self._top:
            self.Create(parent, *a, **k)

    def _setup(self):
        super()._setup()
        if "_children" in self.__dict__:
            return
        self._parent, self._children, self._id, self._name, self._style = None, [], v.ID_ANY, "", 0
        self._shown, self._enabled, self._gone, self._sizer, self._in = not self._top, True, False, None, None
        self._tip = self._font = self._fg = self._bg = self._validator = None
        self._size, self._pos, self._min, self._max = Size(-1, -1), Point(-1, -1), Size(-1, -1), Size(-1, -1)
        self._key = f"w{next(_keys)}"
        self._data = {}
        self._dirty, self._drawn = True, None

    def Create(self, parent=None, *a, **k):
        self._setup()
        if len(a) > len(self._args):
            raise TypeError(f"{type(self).__name__}(): too many arguments")
        k = {**dict(zip(self._args, a)), **k}
        self._parent = k.pop("parent", parent)
        id_ = k.pop("id", v.ID_ANY)
        self._id = NewId() if id_ in (None, v.ID_ANY) else int(id_)
        self._style = k.pop("style", None) or self._usual()
        self._name = k.pop("name", "") or type(self).__name__
        size, pos = k.pop("size", None), k.pop("pos", None)
        self._size = Size(*size) if size is not None else self._size
        self._pos = Point(*pos) if pos is not None else self._pos
        self.SetValidator(k.pop("validator", None))
        if self._parent is not None and not self._top:
            if not isinstance(self._parent, Window):
                raise TypeError(f"{type(self).__name__}(): argument 'parent' has unexpected type '{type(self._parent).__name__}'")
            self._parent._children.append(self)
        self._made(**k)
        changed()
        return True

    def _usual(self):
        return 0

    def _made(self, **k):
        if k:
            raise TypeError(f"{type(self).__name__}(): '{next(iter(k))}' is not a valid keyword argument")

    def __bool__(self):
        return not self.__dict__.get("_gone", False)

    def __getattr__(self, name):
        # (Of a plugin's class, too)
        if name.startswith("_"):
            raise AttributeError(name)
        raise AttributeError(f"'{type(self).__name__}' object has no attribute '{name}' (or the stand-in for wxPython doesn't have it)")

    def _above(self):
        return self._parent

    def _command(self, kind, value=None, cls=CommandEvent, **more):
        """Tell the plugin about something that a person did; True: it was taken."""
        e = cls(kinds[kind], self._id, value)
        for n, x in more.items():
            setattr(e, n, x)
        e.SetEventObject(self)
        return self.ProcessEvent(e), e

    def _simple(self, event):
        event.SetEventObject(self)
        event.SetId(self._id)
        return self.ProcessEvent(event)

    def _input(self, part, kind, value):
        # (What a plugin paints itself: _paint.py)
        x, y, clicks = value
        name = {"move": "MOTION", "up": "LEFT_UP"}.get(kind) or ("LEFT_DCLICK" if clicks == 2 and self.binds("LEFT_DCLICK") else "LEFT_DOWN")
        e = MouseEvent(kinds[name], round(x), round(y))
        e.down = kind != "up"
        self._simple(e)

    # ---- What is where

    def GetParent(self):
        return self._parent

    def GetGrandParent(self):
        return self._parent and self._parent._parent

    def GetTopLevelParent(self):
        w = self
        while w is not None and not w._top:
            w = w._parent
        return w

    def GetChildren(self):
        return list(self._children)

    def Reparent(self, parent):
        if self._parent and self in self._parent._children:
            self._parent._children.remove(self)
        self._parent = parent
        parent._children.append(self)
        changed()
        return True

    def RemoveChild(self, child):
        self._children.remove(child)

    def DestroyChildren(self):
        for c in list(self._children):
            c.Destroy()
        return True

    def _all(self):
        yield self
        for c in self._children:
            yield from c._all()

    def FindWindowById(self, id_):
        return next((w for w in self._all() if w._id == id_), None)

    def FindWindowByName(self, name):
        return next((w for w in self._all() if w._name == name), None)

    def FindWindowByLabel(self, label):
        return next((w for w in self._all() if w._label == label), None)

    FindWindow = FindWindowById

    def IsDescendant(self, w):
        while w is not None and w is not self:
            w = w._parent
        return w is self

    def Destroy(self):
        if self._gone:
            return True
        for c in list(self._children):
            c.Destroy()
        e = Event(self._id, kinds["WINDOW_DESTROY"])
        e.SetEventObject(self)
        self._gone = True
        self._own(e)
        if self._in:
            self._in.Detach(self)
        if self._parent and self in self._parent._children:
            self._parent._children.remove(self)
        changed()
        return True

    DestroyLater = Destroy

    def IsBeingDeleted(self):
        return self._gone

    def Close(self, force=False):
        e = CloseEvent(self._id, kinds["CLOSE"])
        e.SetCanVeto(not force)
        self._simple(e)
        return not e.vetoed

    # ---- Its state

    def GetId(self):
        return self._id

    def SetId(self, i):
        self._id = int(i)

    def GetName(self):
        return self._name

    def SetName(self, n):
        self._name = n

    def GetLabel(self):
        return self._label

    def SetLabel(self, s):
        self._label = str(s)
        changed()

    def GetLabelText(self):
        return clean(self._label)

    def SetLabelText(self, s):
        self.SetLabel(str(s).replace("&", "&&"))

    def Show(self, show=True):
        was, self._shown = self._shown, bool(show)
        if was == self._shown:
            return False
        self._simple(ShowEvent(self._id, self._shown))
        changed()
        return True

    def Hide(self):
        return self.Show(False)

    ShowWithEffect = lambda self, *_: self.Show()
    HideWithEffect = lambda self, *_: self.Hide()

    def IsShown(self):
        return self._shown

    def IsShownOnScreen(self):
        return self._shown and (self._top or self._parent is None or self._parent.IsShownOnScreen())

    def Enable(self, enable=True):
        was, self._enabled = self._enabled, bool(enable)
        changed()
        return was != self._enabled

    def Disable(self):
        return self.Enable(False)

    def IsThisEnabled(self):
        return self._enabled

    def IsEnabled(self):
        return self._enabled and (self._top or self._parent is None or self._parent.IsEnabled())

    def SetFocus(self):
        loop.focus = self
        changed()

    SetFocusFromKbd = SetFocus

    def HasFocus(self):
        return getattr(loop, "focus", None) is self

    def AcceptsFocus(self):
        return True

    @staticmethod
    def FindFocus():
        return getattr(loop, "focus", None)

    _captures = False

    def HasCapture(self):
        return self._captures

    def CaptureMouse(self):
        self._captures = True

    def ReleaseMouse(self):
        self._captures = False

    def SetToolTip(self, tip):
        self._tip = tip if isinstance(tip, (str, type(None))) else tip.GetTip()

    SetToolTipString = SetToolTip

    def GetToolTipText(self):
        return self._tip or ""

    def GetToolTip(self):
        return ToolTip(self._tip) if self._tip else None

    def UnsetToolTip(self):
        self._tip = None

    def GetFont(self):
        return Font(self._font or Font())

    def SetFont(self, f):
        self._font = Font(f)
        return True

    SetOwnFont = SetFont

    def GetForegroundColour(self):
        return self._fg or Colour("black")

    def SetForegroundColour(self, c):
        self._fg = Colour(c) if c is not None else None
        return True

    SetOwnForegroundColour = SetForegroundColour

    def GetBackgroundColour(self):
        return self._bg or Colour("white")

    def SetBackgroundColour(self, c):
        self._bg = Colour(c) if c is not None else None
        return True

    SetOwnBackgroundColour = SetBackgroundColour

    def GetWindowStyleFlag(self):
        return self._style

    GetWindowStyle = GetWindowStyleFlag

    def HasFlag(self, f):
        return bool(self._style & f)

    def SetClientData(self, d):
        self._client = d

    def GetClientData(self):
        return getattr(self, "_client", None)

    def SetValidator(self, val):
        if val is not None and val is not DefaultValidator:
            val = val.Clone()
            val.SetWindow(self)
            self._validator = val

    def GetValidator(self):
        return self._validator

    def _validators(self):
        for c in self._children:
            if c._validator:
                yield c._validator
            if not c._top:
                yield from c._validators()

    def Validate(self):
        return all(x.GetWindow() is None or not x.GetWindow().IsEnabled() or x.Validate(self) for x in list(self._validators()))

    def TransferDataToWindow(self):
        return all(x.TransferToWindow() is not False for x in list(self._validators()))

    def TransferDataFromWindow(self):
        return all(x.TransferFromWindow() is not False for x in list(self._validators()))

    def InitDialog(self):
        e = Event(self._id, kinds["INIT_DIALOG"])
        if not self._simple(e):
            self.TransferDataToWindow()

    # ---- Its size, as far as anyone can say

    def _best(self):
        return Size(200, 24) if self._kind != "box" else Size(480, 320)

    def GetSize(self):
        best = self._best()
        return Size(*(a if a > 0 else m if m > 0 else b for a, m, b in zip(self._size, self._min, best)))

    def GetClientSize(self):
        return self.GetSize()

    def GetBestSize(self):
        return self._best()

    GetEffectiveMinSize = GetBestVirtualSize = GetVirtualSize = GetBestSize

    def GetRect(self):
        return Rect(self.GetPosition(), self.GetSize())

    def GetClientRect(self):
        return Rect(0, 0, *self.GetSize())

    GetScreenRect = GetUpdateClientRect = GetClientRect

    def GetPosition(self):
        return Point(max(0, self._pos.x), max(0, self._pos.y))

    def GetScreenPosition(self):
        return Point(0, 0)

    def SetSize(self, *a, **k):
        a = a[0] if len(a) == 1 or a and not isinstance(a[0], (int, float)) else a
        a = tuple(a) or (k.get("width", -1), k.get("height", -1))
        self._size = Size(*a[-2:])
        if self.binds("SIZE") and self.IsShownOnScreen():
            self._simple(SizeEvent(self.GetSize(), self._id))

    SetClientSize = SetSize

    def SetMinSize(self, s):
        self._min = Size(*s)

    SetMinClientSize = SetMinSize

    def SetMaxSize(self, s):
        self._max = Size(*s)

    SetMaxClientSize = SetMaxSize

    def GetMinSize(self):
        return Size(*self._min)

    def GetMaxSize(self):
        return Size(*self._max)

    def GetMinWidth(self):
        return self._min.width

    def GetMinHeight(self):
        return self._min.height

    def GetCharWidth(self):
        return round(self.GetFont().width("x"))

    def GetCharHeight(self):
        return self.GetFont().height()

    def GetTextExtent(self, s):
        return Size(round(self.GetFont().width(s)), self.GetFont().height())

    def GetFullTextExtent(self, s, font=None):
        f = font or self.GetFont()
        return round(f.width(s)), f.height(), 3, 0

    def FromDIP(self, x):
        return x

    ToDIP = FromPhys = ToPhys = FromDIP

    def GetContentScaleFactor(self):
        return 1.0

    GetDPIScaleFactor = GetContentScaleFactor

    def GetDPI(self):
        return Size(96, 96)

    def ClientToScreen(self, *a):
        return a if len(a) == 2 else a[0]

    ScreenToClient = ConvertDialogToPixels = ConvertPixelsToDialog = CalcScrolledPosition = CalcUnscrolledPosition = ClientToScreen
    ConvertDialogSizeToPixels = ConvertDialogPointToPixels = DLG_UNIT = ClientToScreen

    def GetViewStart(self):
        return 0, 0

    def GetScrollPixelsPerUnit(self):
        return 10, 10

    def GetScrollPos(self, _=0):
        return 0

    def PrepareDC(self, _):
        pass

    DoPrepareDC = PrepareDC

    def GetUpdateRegion(self):
        return self.GetClientRect()

    def GetHandle(self):
        return 0

    def Freeze(self):
        pass

    Thaw = Freeze

    def IsFrozen(self):
        return False

    def PopupMenu(self, menu, *_):
        from ._dialogs import popup

        return popup(self, menu)

    def GetPopupMenuSelectionFromUser(self, menu, *_):
        from ._dialogs import popup

        return popup(self, menu, send=False)

    # ---- Its sizer

    def SetSizer(self, sizer, deleteOld=True):
        self._sizer = sizer
        if sizer is not None:
            sizer._window = self
        changed()

    def SetSizerAndFit(self, sizer, deleteOld=True):
        self.SetSizer(sizer)

    def GetSizer(self):
        return self._sizer

    def GetContainingSizer(self):
        return self._in

    def SetContainingSizer(self, s):
        self._in = s

    def Layout(self):
        changed()
        return True

    def Fit(self):
        self._size = Size(-1, -1)

    def Refresh(self, eraseBackground=True, rect=None):
        self._dirty = True
        changed()

    def RefreshRect(self, rect=None, eraseBackground=True):
        self.Refresh()


def _look(self, *_, **__):
    return True


for _n in _LOOKS:
    if not _n.endswith("_"):
        setattr(Window, _n, _look)


def clean(s):
    """A label without the marks of its access key: "&Save" and "S&ave"."""
    return s.split("\t")[0].replace("&&", "\0").replace("&", "").replace("\0", "&")


class Control(Window):
    _args = ("id", "pos", "size", "style", "validator", "name")

    @staticmethod
    def Ellipsize(label, dc, mode, maxWidth, flags=0):
        fits = lambda s: dc.GetTextExtent(s)[0] <= maxWidth
        if mode == v.ELLIPSIZE_NONE or fits(label):
            return label
        for n in range(len(label) - 1, 0, -1):
            s = "…" + label[-n:] if mode == v.ELLIPSIZE_START else label[: (n + 1) // 2] + "…" + label[len(label) - n // 2 :] if mode == v.ELLIPSIZE_MIDDLE else label[:n] + "…"
            if fits(s):
                return s
        return "…"

    @staticmethod
    def EscapeMnemonics(text):
        return text.replace("&", "&&")

    @staticmethod
    def RemoveMnemonics(text):
        return text.replace("&&", "\0").replace("&", "").replace("\0", "&")

    # (One of a plugin's own is what it paints)
    _kind = None

    def GetAlignment(self):
        return 0

    def SetLabelMarkup(self, s):
        import re

        self.SetLabel(re.sub(r"<[^>]*>", "", s))
        return True

    def Command(self, event):
        self.ProcessEvent(event)


class Panel(Window):
    pass


class ScrolledWindow(Panel):
    pass


ScrolledCanvas = PyScrolledWindow = PyPanel = PyWindow = PyControl_ = ScrolledWindow


class ToolTip(Object):
    def __init__(self, tip=""):
        self.tip = tip

    def GetTip(self):
        return self.tip

    def SetTip(self, t):
        self.tip = t

    def GetWindow(self):
        return None

    @staticmethod
    def Enable(_):
        pass

    SetDelay = SetAutoPop = SetReshow = SetMaxWidth = Enable


class Validator(EvtHandler):
    def __init__(self, *_):
        super().__init__()
        self._window = None

    def SetWindow(self, w):
        self._window = w

    def GetWindow(self):
        return getattr(self, "_window", None)

    def Clone(self):
        return self

    def Validate(self, parent):
        return True

    def TransferToWindow(self):
        return True

    TransferFromWindow = TransferToWindow

    @staticmethod
    def SuppressBellOnError(_=True):
        pass


PyValidator = Validator
DefaultValidator = Validator()


# ---- Sizers


class SizerFlags:
    def __init__(self, proportion=0):
        self.proportion, self.flag, self.border = proportion, 0, 0

    def Proportion(self, p):
        self.proportion = p
        return self

    def _with(bits):
        def add(self):
            self.flag |= bits
            return self

        return add

    Expand, Center, Centre, Left, Right, Top, Bottom = map(_with, (v.EXPAND, v.ALIGN_CENTER, v.ALIGN_CENTER, 0, v.ALIGN_RIGHT, 0, v.ALIGN_BOTTOM))
    CenterVertical, CentreVertical, CenterHorizontal, CentreHorizontal = map(_with, (v.ALIGN_CENTER_VERTICAL, v.ALIGN_CENTER_VERTICAL, v.ALIGN_CENTER_HORIZONTAL, v.ALIGN_CENTER_HORIZONTAL))
    Shaped, FixedMinSize = _with(v.SHAPED), _with(v.FIXED_MINSIZE)

    def Align(self, a):
        self.flag |= a
        return self

    def Border(self, direction=v.ALL, border=5):
        self.flag |= direction
        self.border = border
        return self

    def DoubleBorder(self, direction=v.ALL):
        return self.Border(direction, 10)

    TripleBorder = HorzBorder = DoubleHorzBorder = lambda self, direction=v.ALL: self.Border(direction)

    @staticmethod
    def GetDefaultBorder():
        return 5


class SizerItem(Object):
    def __init__(self, what=None, proportion=0, flag=0, border=0, userData=None):
        self.window = what if isinstance(what, Window) else None
        self.sizer = what if isinstance(what, Sizer) else None
        self.spacer = Size(*what) if self.window is None and self.sizer is None and what is not None else None
        self.proportion, self.flag, self.border, self.data, self.shown = proportion, flag, border, userData, True
        self.pos = self.span = None

    def IsWindow(self):
        return self.window is not None

    def IsSizer(self):
        return self.sizer is not None

    def IsSpacer(self):
        return self.spacer is not None

    def GetWindow(self):
        return self.window

    def GetSizer(self):
        return self.sizer

    def GetSpacer(self):
        return self.spacer

    def GetProportion(self):
        return self.proportion

    def SetProportion(self, p):
        self.proportion = p

    def GetFlag(self):
        return self.flag

    def SetFlag(self, f):
        self.flag = f

    def GetBorder(self):
        return self.border

    def SetBorder(self, b):
        self.border = b

    def GetUserData(self):
        return self.data

    def IsShown(self):
        w = self.window
        return self.shown and (w._shown if w is not None else self.sizer is None or any(i.IsShown() for i in self.sizer.items) or not self.sizer.items)

    def Show(self, show=True):
        self.shown = bool(show)
        if self.window is not None:
            self.window.Show(show)
        elif self.sizer is not None:
            self.sizer.ShowItems(show)

    def SetMinSize(self, *_):
        pass

    SetInitSize = SetRatio = SetSpacer = SetMinSize

    def GetMinSize(self):
        return Size(0, 0)

    GetSize = CalcMin = GetMinSizeWithBorder = GetMinSize

    def GetPosition(self):
        return Point(0, 0)

    def GetPos(self):
        return v.GBPosition(*self.pos)

    def SetPos(self, p):
        self.pos = tuple(p)

    def GetSpan(self):
        return v.GBSpan(*self.span)

    def SetSpan(self, s):
        self.span = tuple(s)


GBSizerItem = SizerItem


class Sizer(Object):
    _window = None

    def __init__(self):
        self.items = []

    def _item(self, *a, **k):
        if len(a) == 1 and isinstance(a[0], SizerItem):
            return a[0]
        what = k.pop("window", None) or k.pop("sizer", None) or k.pop("item", None) or k.pop("size", None)
        if what is None:
            what, *a = a
        # (Add(width, height, …) is a spacer)
        if isinstance(what, (int, float)):
            what, a = (what, a[0]), a[1:]
        if a and isinstance(a[0], SizerFlags) or "flags" in k:
            f = k.pop("flags", None) or a[0]
            a = (f.proportion, f.flag, f.border)
        item = SizerItem(what, *a, **k)
        if item.window is not None:
            item.window._in = self
        elif item.sizer is not None:
            item.sizer._in = self
        return item

    def Insert(self, index, *a, **k):
        item = self._item(*a, **k)
        self.items.insert(index, item)
        changed()
        return item

    def Add(self, *a, **k):
        return self.Insert(len(self.items), *a, **k)

    def Prepend(self, *a, **k):
        return self.Insert(0, *a, **k)

    def AddMany(self, items):
        for i in items:
            self.Add(*i) if isinstance(i, (tuple, list)) else self.Add(i)

    def AddSpacer(self, size):
        return self.Add((size, size))

    def AddStretchSpacer(self, prop=1):
        return self.Add((0, 0), prop)

    def InsertSpacer(self, index, size):
        return self.Insert(index, (size, size))

    def InsertStretchSpacer(self, index, prop=1):
        return self.Insert(index, (0, 0), prop)

    def PrependSpacer(self, size):
        return self.InsertSpacer(0, size)

    def PrependStretchSpacer(self, prop=1):
        return self.InsertStretchSpacer(0, prop)

    def _find(self, what, recursive=False):
        for i, item in enumerate(self.items):
            if what is item or what is item.window is not None or what is item.sizer is not None or type(what) is int and what == i:
                return item
            if recursive and item.sizer is not None and (found := item.sizer._find(what, True)):
                return found
        return None

    def GetItem(self, what, recursive=False):
        item = self._find(what, recursive)
        if item is None and type(what) is int:
            raise IndexError("sizer index out of range")
        return item

    def Detach(self, what):
        item = self._find(what)
        if item is None:
            return False
        self.items.remove(item)
        if item.window is not None:
            item.window._in = None
        changed()
        return True

    Remove = Detach

    def Replace(self, old, new, recursive=False):
        item = self._find(old, recursive)
        if item is None:
            return False
        item.window, item.sizer = (new, None) if isinstance(new, Window) else (None, new)
        return True

    def Clear(self, delete_windows=False):
        items, self.items = self.items, []
        for item in items:
            if item.window is not None:
                item.window._in = None
                if delete_windows:
                    item.window.Destroy()
            elif item.sizer is not None:
                item.sizer.Clear(delete_windows)
        changed()

    def DeleteWindows(self):
        self.Clear(True)

    def Destroy(self):
        pass

    def GetChildren(self):
        return list(self.items)

    def GetItemCount(self):
        return len(self.items)

    def IsEmpty(self):
        return not self.items

    def Show(self, what, show=True, recursive=False):
        item = self._find(what, recursive)
        if item is None:
            return False
        item.Show(show)
        changed()
        return True

    def Hide(self, what, recursive=False):
        return self.Show(what, False, recursive)

    def IsShown(self, what):
        item = self._find(what)
        return item is not None and item.IsShown()

    def ShowItems(self, show):
        for i in self.items:
            i.Show(show)

    def GetContainingWindow(self):
        return self._window

    def SetContainingWindow(self, w):
        self._window = w

    def Layout(self):
        changed()

    RecalcSizes = RepositionChildren = lambda self, *_: None

    def _size(self, *_, **__):
        return Size(400, 300)

    GetMinSize = CalcMin = GetSize = ComputeFittingWindowSize = ComputeFittingClientSize = Fit = FitInside = _size

    def _place(self, *_, **__):
        pass

    SetSizeHints = SetMinSize = SetItemMinSize = SetVirtualSizeHints = SetDimension = _place

    def GetPosition(self):
        return Point(0, 0)


PySizer = Sizer


class BoxSizer(Sizer):
    def __init__(self, orient=v.HORIZONTAL):
        super().__init__()
        self.orient = orient

    def GetOrientation(self):
        return self.orient

    def SetOrientation(self, o):
        self.orient = o

    def IsVertical(self):
        return self.orient == v.VERTICAL


class WrapSizer(BoxSizer):
    def __init__(self, orient=v.HORIZONTAL, flags=0):
        super().__init__(orient)


class StaticBoxSizer(BoxSizer):
    def __init__(self, *a, **k):
        from ._controls import StaticBox

        box = k.pop("box", None)
        orient = k.pop("orient", None)
        parent, label = k.pop("parent", None), k.pop("label", "")
        for x in a:
            if isinstance(x, StaticBox):
                box = x
            elif isinstance(x, Window):
                parent = x
            elif isinstance(x, str):
                label = x
            else:
                orient = x
        super().__init__(orient if orient is not None else v.HORIZONTAL)
        self.box = box if box is not None else StaticBox(parent, label=label)

    def GetStaticBox(self):
        return self.box


class GridSizer(Sizer):
    def __init__(self, *a, **k):
        super().__init__()
        self.rows, self.cols, self.vgap, self.hgap = 0, 0, 0, 0
        # (cols) (cols, vgap, hgap) (cols, gap) (rows, cols, gap) (rows, cols, vgap, hgap)
        if len(a) == 4 or len(a) == 3 and not isinstance(a[2], (int, float)):
            self.rows, self.cols = a[:2]
        elif a:
            self.cols = a[0]
        self.rows, self.cols = k.get("rows", self.rows), k.get("cols", self.cols)

    def GetCols(self):
        return self.cols

    def GetRows(self):
        return self.rows

    def SetCols(self, n):
        self.cols = n

    def SetRows(self, n):
        self.rows = n

    def GetEffectiveColsCount(self):
        return self.cols or -(-len(self.items) // max(1, self.rows))

    def GetEffectiveRowsCount(self):
        return self.rows or -(-len(self.items) // max(1, self.cols))

    def _gap(self, *_, **__):
        return 0

    SetVGap = SetHGap = GetVGap = GetHGap = SetEmptyCellSize = _gap


class FlexGridSizer(GridSizer):
    def _grow(self, *_, **__):
        pass

    AddGrowableCol = AddGrowableRow = RemoveGrowableCol = RemoveGrowableRow = SetFlexibleDirection = SetNonFlexibleGrowMode = _grow

    def IsColGrowable(self, _):
        return False

    IsRowGrowable = IsColGrowable


class GridBagSizer(FlexGridSizer):
    def __init__(self, vgap=0, hgap=0):
        super().__init__(0, 1)

    def Add(self, what, pos=None, span=(1, 1), flag=0, border=0, userData=None, **_):
        if isinstance(what, SizerItem):
            item = what
        else:
            item = SizerItem(what, 0, flag, border, userData)
            item.pos, item.span = tuple(pos), tuple(span)
            if item.window is not None:
                item.window._in = self
        self.items.append(item)
        changed()
        return item

    def SetItemPosition(self, what, pos):
        self._find(what).pos = tuple(pos)
        return True

    def SetItemSpan(self, what, span):
        self._find(what).span = tuple(span)
        return True

    def GetItemPosition(self, what):
        return self._find(what).GetPos()

    def FindItemAtPosition(self, pos):
        return next((i for i in self.items if i.pos == tuple(pos)), None)


class StdDialogButtonSizer(BoxSizer):
    def __init__(self):
        super().__init__(v.HORIZONTAL)
        self.first = self.last = None

    def AddButton(self, b):
        self.Add(b)

    def Realize(self):
        # (The one that agrees comes last, as elsewhere in the app)
        order = {v.ID_HELP: 0, v.ID_CANCEL: 1, v.ID_CLOSE: 1, v.ID_NO: 1, v.ID_APPLY: 2, v.ID_YES: 3, v.ID_OK: 4, v.ID_SAVE: 4}
        self.items.sort(key=lambda i: order.get(i.window._id, 1) if i.window is not None else 1)

    def SetAffirmativeButton(self, b):
        self.first = b
        self.Add(b) if self._find(b) is None else None

    def SetCancelButton(self, b):
        self.last = b
        self.Add(b) if self._find(b) is None else None

    SetNegativeButton = SetCancelButton

    def GetAffirmativeButton(self):
        return self.first

    def GetCancelButton(self):
        return self.last


# ---- Windows of their own


class TopLevelWindow(Window):
    _args = ("id", "title", "pos", "size", "style", "name")
    _top = True
    # (What happens in it isn't its parent's business)
    _ends = True
    # The last input that it has taken in, and when it was opened
    _seen = _since = 0

    def _setup(self):
        super()._setup()
        if "_parts" not in self.__dict__:
            self._parts, self._met, self._status, self._bar, self._default = {}, False, None, None, None

    def _made(self, title="", **k):
        super()._made(**k)
        self._label = str(title)
        # (The app remembers by this where a person put the window)
        name = self._key = type(self).__name__
        for i in itertools.count(2):
            if all(t._key != self._key for t in loop.tops):
                break
            self._key = f"{name}{i}"
        if self._parent is not None:
            self._parent._children.append(self)
        loop.tops.append(self)

    def _best(self):
        return Size(500, 400)

    def GetTitle(self):
        return self._label

    def SetTitle(self, t):
        self.SetLabel(t)

    def Show(self, show=True):
        if show and self in loop.tops:
            # (Shown again, it is in front)
            loop.tops.remove(self)
            loop.tops.append(self)
        if show and not self._shown:
            self._since = next(loop.n)
        done = super().Show(show)
        if show and not self._met:
            self._met = True
            self._first()
        return done

    def _first(self):
        """The first time that it's there: what windows hear of then."""
        for w in list(self._all()):
            if w.binds("SIZE"):
                w._simple(SizeEvent(w.GetSize(), w._id))
        self._simple(ActivateEvent(kinds["ACTIVATE"], True, self._id))

    def Destroy(self):
        self._shown = False
        if self in loop.tops:
            loop.tops.remove(self)
        return super().Destroy()

    def _asked_to_close(self):
        e = CloseEvent(self._id, kinds["CLOSE"])
        if not self._simple(e) and not e.vetoed:
            self._closes()

    def _closes(self):
        self.Destroy()

    def Close(self, force=False):
        e = CloseEvent(self._id, kinds["CLOSE"])
        e.SetCanVeto(not force)
        if not self._simple(e):
            self._closes()
        return force or not e.vetoed

    def IsActive(self):
        return self._shown

    def IsMaximized(self):
        return False

    IsIconized = IsFullScreen = IsMaximized

    def GetIcon(self):
        return v.NullIcon

    def SetDefaultItem(self, b):
        self._default = b

    def GetDefaultItem(self):
        return self._default


class Frame(TopLevelWindow):
    def _usual(self):
        return v.DEFAULT_FRAME_STYLE

    def CreateStatusBar(self, number=1, *_, **__):
        self._status = StatusBar(self, number)
        return self._status

    def SetStatusBar(self, s):
        self._status = s

    def GetStatusBar(self):
        return self._status

    def SetStatusText(self, text, number=0):
        (self._status or self.CreateStatusBar()).SetStatusText(text, number)

    def SetStatusWidths(self, *_):
        pass

    def SetMenuBar(self, bar):
        self._bar = bar

    def GetMenuBar(self):
        return self._bar

    def CreateToolBar(self, *_, **__):
        from ._controls import ToolBar

        self._tools = ToolBar(self)
        return self._tools

    def GetToolBar(self):
        return getattr(self, "_tools", None)

    SetToolBar = lambda self, t: setattr(self, "_tools", t)

    def ProcessCommand(self, id_):
        e = CommandEvent(kinds["MENU"], id_)
        e.SetEventObject(self)
        return self.ProcessEvent(e)


MiniFrame = PopupWindow = PopupTransientWindow = PyFrame = Frame


class StatusBar(Window):
    _kind = None

    def __init__(self, parent=None, number=1, *_, **__):
        super().__init__(parent, name="statusBar")
        self.texts = [""] * (number if isinstance(number, int) and number > 0 else 1)

    def SetStatusText(self, text, number=0):
        while len(self.texts) <= number:
            self.texts.append("")
        self.texts[number] = str(text)
        changed()

    def GetStatusText(self, number=0):
        return self.texts[number]

    def SetFieldsCount(self, n=1, *_):
        self.texts = (self.texts + [""] * n)[:n]

    def GetFieldsCount(self):
        return len(self.texts)

    PushStatusText = SetStatusText

    def PopStatusText(self, number=0):
        self.SetStatusText("", number)

    def SetStatusWidths(self, *_):
        pass

    SetStatusStyles = SetMinHeight = SetStatusWidths


class Dialog(TopLevelWindow):
    def _setup(self):
        super()._setup()
        if "_result" not in self.__dict__:
            self._result, self._modal, self._code, self._yes, self._escape = None, False, 0, v.ID_OK, v.ID_ANY

    def _usual(self):
        return v.DEFAULT_DIALOG_STYLE

    def ShowModal(self):
        if self._modal:
            raise RuntimeError("The dialog is open already")
        self._result, self._modal = None, True
        loop.modal.append(self)
        self._since = next(loop.n)
        try:
            self.InitDialog()
            self.Show()
            loop.until(lambda: self._result is not None or self._gone)
        finally:
            loop.modal.remove(self)
            self._modal = False
        self._code = v.ID_CANCEL if self._result is None else self._result
        self.Hide()
        # (The plugin may work for a while now)
        loop.show()
        return self._code

    def ShowWindowModal(self):
        def later():
            self.ShowModal()

        loop.later(later)

    def EndModal(self, code):
        self._code = self._result = code

    def IsModal(self):
        return self._modal

    def GetReturnCode(self):
        return self._code

    def SetReturnCode(self, c):
        self._code = c

    def SetAffirmativeId(self, i):
        self._yes = i

    def GetAffirmativeId(self):
        return self._yes

    def SetEscapeId(self, i):
        self._escape = i

    def GetEscapeId(self):
        return self._escape

    def _closes(self):
        cancel = next((w for w in self._all() if w._kind == "button" and w._id == (self._escape if self._escape != v.ID_ANY else v.ID_CANCEL)), None)
        if cancel is not None and cancel.binds("BUTTON") or cancel is not None and self.binds("BUTTON"):
            cancel._press()
        else:
            self._end(v.ID_CANCEL)

    def _end(self, code):
        if self._modal:
            self.EndModal(code)
        else:
            self._code = code
            self.Hide()
            # (Nothing else would ever end it)
            if not loop.modal and all(not t._shown for t in loop.tops):
                self.Destroy()

    def _pressed(self, id_):
        """A button that the plugin has no answer for: the usual ones have one."""
        if id_ == self._yes or id_ == v.ID_APPLY:
            if self.Validate() and self.TransferDataFromWindow() and id_ == self._yes:
                self._end(id_)
        elif id_ in (v.ID_CANCEL, self._escape) and id_ != v.ID_ANY:
            self._end(id_)

    def CreateButtonSizer(self, flags):
        return self.CreateStdDialogButtonSizer(flags)

    def CreateStdDialogButtonSizer(self, flags):
        from ._controls import Button

        s = StdDialogButtonSizer()
        s._window = self
        for flag, id_ in ((v.HELP, v.ID_HELP), (v.CANCEL, v.ID_CANCEL), (v.CLOSE, v.ID_CLOSE), (v.NO, v.ID_NO), (v.APPLY, v.ID_APPLY), (v.YES, v.ID_YES), (v.OK, v.ID_OK)):
            if flags & flag:
                b = Button(self, id_)
                s.AddButton(b)
                if flag in (v.YES, v.OK) and not flags & v.NO_DEFAULT:
                    b.SetDefault()
                if flag == v.YES:
                    self._yes = v.ID_YES
                if flag == v.NO and not flags & v.CANCEL:
                    self._escape = v.ID_NO
                if flag == v.CLOSE:
                    self._escape = v.ID_CLOSE
        s.Realize()
        return s

    def CreateSeparatedButtonSizer(self, flags):
        return self.CreateButtonSizer(flags)

    def CreateSeparatedSizer(self, sizer):
        return sizer

    def CreateTextSizer(self, message, *_):
        from ._controls import StaticText

        s = BoxSizer(v.VERTICAL)
        for line in message.split("\n"):
            s.Add(StaticText(self, label=line))
        return s

    def GetContentWindow(self):
        return None

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.Destroy()


PyDialog = Dialog


def GetTopLevelWindows():
    return list(loop.tops)


def GetActiveWindow():
    return next((t for t in reversed(loop.tops) if t._shown), None)


def GetTopLevelParent(w):
    return w.GetTopLevelParent()


def FindWindowByName(name, parent=None):
    return next((w for t in ([parent] if parent else loop.tops) if (w := t.FindWindowByName(name))), None)


def FindWindowById(id_, parent=None):
    return next((w for t in ([parent] if parent else loop.tops) if (w := t.FindWindowById(id_))), None)


def FindWindowByLabel(label, parent=None):
    return next((w for t in ([parent] if parent else loop.tops) if (w := t.FindWindowByLabel(label))), None)


# ---- The program


class AppConsole(EvtHandler):
    class Appearance(enum.IntEnum):
        System, Light, Dark = 0, 1, 2

    def __init__(self, redirect=False, filename=None, useBestVisual=False, clearSigInt=True):
        super().__init__()
        self._name, self._vendor, self._exit, self._over, self._main = "", "", True, False, None
        loop.app = self
        _sharedcopper.opens()
        self._going = self.OnInit() is not False

    def OnInit(self):
        return True

    def OnPreInit(self):
        pass

    def OnExit(self):
        return 0

    def MainLoop(self):
        if not self._going:
            return 0
        self._over = False
        loop.until(self._done)
        loop.show()
        self.OnExit()
        return 0

    def _done(self):
        if self._over:
            return True
        import threading

        import _box as box

        # (One that is hidden may come back while there is something that could show it)
        if not self._exit or any(t._shown for t in loop.tops) or loop.pending:
            return False
        return not loop.tops or not loop.timers and all(t._ident == box.MAIN for t in threading._active.values())

    def ExitMainLoop(self):
        self._over = True

    Exit = ExitMainLoop

    def IsMainLoopRunning(self):
        return loop.depth > 0

    def SetTopWindow(self, w):
        self._main = w

    def GetTopWindow(self):
        return self._main or next(iter(loop.tops), None)

    def SetExitOnFrameDelete(self, on):
        self._exit = on

    def GetExitOnFrameDelete(self):
        return self._exit

    def SetAppName(self, n):
        self._name = n

    def GetAppName(self):
        return self._name

    SetAppDisplayName, GetAppDisplayName = SetAppName, GetAppName

    def SetVendorName(self, n):
        self._vendor = n

    def GetVendorName(self):
        return self._vendor

    SetVendorDisplayName, GetVendorDisplayName = SetVendorName, GetVendorName

    def SetClassName(self, _):
        pass

    SetAssertMode = SetUseBestVisual = SetOutputWindowAttributes = SetCallFilterEvent = SetAppearance = MacHideApp = SetClassName

    def GetClassName(self):
        return self._name

    def GetTraits(self):
        return None

    def IsActive(self):
        return True

    def ProcessPendingEvents(self):
        while loop.pending:
            loop.once(wait=False)

    def HasPendingEvents(self):
        return bool(loop.pending)

    def Yield(self, _=False):
        from ._events import Yield

        return Yield()

    SafeYield = lambda self, *_: self.Yield()

    def Destroy(self):
        loop.app = None

    def RestoreStdio(self):
        pass

    def GetMainLoop(self):
        return self

    def InitLocale(self):
        pass

    def IsDisplayAvailable(self):
        return True

    @staticmethod
    def GetInstance():
        return loop.app

    @staticmethod
    def IsRunning():
        return loop.depth > 0


App = PySimpleApp = PyApp = AppConsole


def GetApp():
    return loop.app


def Exit():
    if loop.app:
        loop.app.ExitMainLoop()


class EventLoopBase:
    """For a program with a loop of its own."""

    def __init__(self):
        self.code = None

    def Run(self):
        self.code = None
        loop.until(lambda: self.code is not None)
        return self.code

    def Exit(self, code=0):
        self.code = code

    ScheduleExit = Exit

    def IsRunning(self):
        return self.code is None and loop.depth > 0

    def Pending(self):
        return bool(loop.pending)

    def Dispatch(self):
        return loop.once()

    def YieldFor(self, _=0):
        from ._events import Yield

        return Yield()

    Yield = YieldFor

    def ProcessIdle(self):
        return False

    @staticmethod
    def GetActive():
        return EventLoopBase() if loop.depth else None

    @staticmethod
    def SetActive(_):
        pass


GUIEventLoop = EventLoopBase


class EventLoopActivator:
    def __init__(self, _loop):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass


def start_over():
    """A new program: with none of the last one's windows."""
    for key in list(loop.shown):
        _sharedcopper.close(key)
    loop.__init__()
    loop.focus = None
    sys.modules["wx"].Log.reset()
